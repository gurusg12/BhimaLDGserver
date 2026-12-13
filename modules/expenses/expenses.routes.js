import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middleware/authenticate.js';
import { resolveTenant } from '../../middleware/tenant.js';
import { requirePermission } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { PERMISSIONS } from '../../utils/permissions.js';
import { parsePagination, sendSuccess } from '../../utils/response.js';
import { badRequest, notFound } from '../../utils/errors.js';
import { todayIsoDate } from '../../utils/money.js';
import { logTenantAudit } from '../../services/auditService.js';

const router = Router();
router.use(authenticate, resolveTenant);

const createExpenseSchema = z.object({
  category: z.string().trim().min(2).max(80),
  title: z.string().trim().min(2).max(180),
  vendorName: z.string().trim().max(120).optional().default(''),
  amountPaise: z.coerce.number().int().positive('Expense amount must be greater than zero'),
  expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  paymentMode: z.string().trim().min(2).max(40).default('upi'),
  receiptRef: z.string().trim().max(80).optional().default(''),
  notes: z.string().trim().max(500).optional().default(''),
});

const reverseSchema = z.object({
  reason: z.string().trim().min(3, 'Reversal reason is required').max(300),
});

function nextExpenseRef(db) {
  const row = db.prepare('SELECT MAX(id) AS maxId FROM expenses').get();
  return `EXP-${String((row?.maxId || 0) + 1).padStart(5, '0')}`;
}

router.get('/', requirePermission(PERMISSIONS.EXPENSES_READ), (req, res, next) => {
  try {
    const db = req.tenant.db;
    const { page, limit, offset } = parsePagination(req.query);
    const conds = [];
    const params = [];

    if (req.query.category) {
      conds.push('category = ?');
      params.push(req.query.category);
    }
    if (req.query.search) {
      conds.push('(title LIKE ? OR reference_code LIKE ? OR vendor_name LIKE ? OR category LIKE ?)');
      const q = `%${req.query.search.trim()}%`;
      params.push(q, q, q, q);
    }
    if (req.query.fromDate) {
      conds.push('expense_date >= ?');
      params.push(req.query.fromDate);
    }
    if (req.query.toDate) {
      conds.push('expense_date <= ?');
      params.push(req.query.toDate);
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS cnt FROM expenses ${where}`).get(...params).cnt;
    const items = db.prepare(`
      SELECT e.*, u.full_name AS created_by_name,
             EXISTS(SELECT 1 FROM expenses r WHERE r.reversed_entry_id = e.id) AS has_reversal
      FROM expenses e
      LEFT JOIN users u ON u.id = e.created_by
      ${where}
      ORDER BY e.expense_date DESC, e.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    const summary = db.prepare(`
      SELECT COALESCE(SUM(amount_paise), 0) AS netExpensePaise,
             COALESCE(SUM(CASE WHEN amount_paise > 0 THEN amount_paise ELSE 0 END), 0) AS grossExpensePaise,
             COALESCE(SUM(CASE WHEN is_reversal = 1 THEN ABS(amount_paise) ELSE 0 END), 0) AS reversedPaise
      FROM expenses ${where}
    `).get(...params);

    const categories = db.prepare(`
      SELECT category, COALESCE(SUM(amount_paise), 0) AS totalPaise, COUNT(*) AS entries
      FROM expenses ${where}
      GROUP BY category
      ORDER BY totalPaise DESC
    `).all(...params);

    return sendSuccess(res, { items, summary, categories }, 'Success', 200, {
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/', requirePermission(PERMISSIONS.EXPENSES_WRITE), validate(createExpenseSchema), (req, res, next) => {
  try {
    const { db, user } = req.tenant;
    const b = req.body;
    const ref = nextExpenseRef(db);
    const info = db.prepare(`
      INSERT INTO expenses (reference_code, category, title, vendor_name, amount_paise, expense_date, payment_mode, receipt_ref, notes, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(ref, b.category, b.title, b.vendorName || '', b.amountPaise, b.expenseDate, b.paymentMode, b.receiptRef || '', b.notes || '', user.id);

    const created = db.prepare('SELECT * FROM expenses WHERE id = ?').get(info.lastInsertRowid);
    logTenantAudit(db, {
      userId: user.id,
      userEmail: user.email,
      action: 'EXPENSE_CREATED',
      entityType: 'expense',
      entityId: created.id,
      details: { referenceCode: ref, category: b.category, amountPaise: b.amountPaise },
      ipAddress: req.ip,
    });
    return sendSuccess(res, created, 'Agency expense recorded', 201);
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/reverse', requirePermission(PERMISSIONS.EXPENSES_WRITE), validate(reverseSchema), (req, res, next) => {
  try {
    const { db, user } = req.tenant;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid expense ID');

    const tx = db.transaction(() => {
      const original = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
      if (!original) throw notFound('Expense entry not found');
      if (original.is_reversal === 1) throw badRequest('Cannot reverse a reversal entry');

      const already = db.prepare('SELECT id FROM expenses WHERE reversed_entry_id = ?').get(id);
      if (already) throw badRequest('This expense entry has already been reversed');

      const ref = `${nextExpenseRef(db)}-REV`;
      const info = db.prepare(`
        INSERT INTO expenses (
          reference_code, category, title, vendor_name, amount_paise, expense_date,
          payment_mode, receipt_ref, is_reversal, reversed_entry_id, notes, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
      `).run(
        ref,
        original.category,
        `Reversal of ${original.reference_code}: ${original.title}`,
        original.vendor_name,
        -Math.abs(original.amount_paise),
        todayIsoDate(),
        original.payment_mode,
        original.receipt_ref,
        original.id,
        req.body.reason,
        user.id
      );

      logTenantAudit(db, {
        userId: user.id,
        userEmail: user.email,
        action: 'EXPENSE_REVERSED',
        entityType: 'expense',
        entityId: original.id,
        details: { reversalId: info.lastInsertRowid, reason: req.body.reason },
        ipAddress: req.ip,
      });

      return db.prepare('SELECT * FROM expenses WHERE id = ?').get(info.lastInsertRowid);
    });

    return sendSuccess(res, tx(), 'Reversing expense entry posted', 201);
  } catch (err) {
    return next(err);
  }
});

export default router;
