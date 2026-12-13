import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middleware/authenticate.js';
import { resolveTenant } from '../../middleware/tenant.js';
import { requirePermission } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { PERMISSIONS } from '../../utils/permissions.js';
import { parsePagination, sendSuccess } from '../../utils/response.js';
import { badRequest, notFound } from '../../utils/errors.js';
import { logTenantAudit } from '../../services/auditService.js';

const router = Router();
router.use(authenticate, resolveTenant);

const createLoanSchema = z.object({
  policyId: z.coerce.number().int().positive(),
  loanDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  principalPaise: z.coerce.number().int().positive(),
  annualInterestRateBps: z.coerce.number().int().min(0).max(5000).default(950),
  notes: z.string().trim().max(500).optional().default(''),
});

const repaymentSchema = z.object({
  repaymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  principalPaidPaise: z.coerce.number().int().min(0).default(0),
  interestPaidPaise: z.coerce.number().int().min(0).default(0),
  paymentMode: z.enum(['cash', 'upi', 'neft', 'cheque', 'card', 'online']).default('upi'),
  paymentReference: z.string().trim().max(100).optional().default(''),
  notes: z.string().trim().max(400).optional().default(''),
});

router.get('/', requirePermission(PERMISSIONS.LOANS_READ), (req, res, next) => {
  try {
    const db = req.tenant.db;
    const { page, limit, offset } = parsePagination(req.query);
    const conds = [];
    const params = [];

    if (req.query.status) {
      conds.push('l.status = ?');
      params.push(req.query.status);
    }
    if (req.query.search) {
      conds.push('(l.loan_number LIKE ? OR p.policy_number LIKE ? OR c.full_name LIKE ?)');
      const q = `%${req.query.search.trim()}%`;
      params.push(q, q, q);
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const total = db.prepare(`
      SELECT COUNT(*) AS cnt FROM loans l
      JOIN policies p ON p.id = l.policy_id
      JOIN customers c ON c.id = l.customer_id
      ${where}
    `).get(...params).cnt;

    const items = db.prepare(`
      SELECT l.*, p.policy_number, p.plan_name, c.full_name AS customer_name, c.phone AS customer_phone
      FROM loans l
      JOIN policies p ON p.id = l.policy_id
      JOIN customers c ON c.id = l.customer_id
      ${where}
      ORDER BY l.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    const summary = db.prepare(`
      SELECT
        COALESCE(SUM(principal_paise), 0) AS totalPrincipalPaise,
        COALESCE(SUM(total_repaid_paise), 0) AS totalRepaidPaise,
        COALESCE(SUM(CASE WHEN status = 'active' THEN outstanding_paise ELSE 0 END), 0) AS activeOutstandingPaise
      FROM loans
    `).get();

    return sendSuccess(res, { items, summary }, 'Success', 200, {
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id/repayments', requirePermission(PERMISSIONS.LOANS_READ), (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid loan ID');
    const loan = req.tenant.db.prepare('SELECT * FROM loans WHERE id = ?').get(id);
    if (!loan) throw notFound('Loan not found');
    const repayments = req.tenant.db.prepare('SELECT * FROM repayments WHERE loan_id = ? ORDER BY repayment_date DESC, id DESC').all(id);
    return sendSuccess(res, { loan, repayments });
  } catch (err) {
    return next(err);
  }
});

router.post('/', requirePermission(PERMISSIONS.LOANS_WRITE), validate(createLoanSchema), (req, res, next) => {
  try {
    const { db, user } = req.tenant;
    const b = req.body;
    const policy = db.prepare('SELECT id, customer_id, status FROM policies WHERE id = ?').get(b.policyId);
    if (!policy) throw notFound('Policy not found');
    if (!['active', 'paid_up'].includes(policy.status)) {
      throw badRequest('Policy loans can only be recorded against active or paid-up policies');
    }

    const maxId = db.prepare('SELECT MAX(id) AS m FROM loans').get()?.m || 0;
    const loanNumber = `LN-${String(maxId + 1).padStart(5, '0')}`;

    const info = db.prepare(`
      INSERT INTO loans (
        loan_number, customer_id, policy_id, loan_date, principal_paise,
        annual_interest_rate_bps, interest_accrued_paise, total_repaid_paise,
        outstanding_paise, status, notes, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, 'active', ?, ?)
    `).run(
      loanNumber,
      policy.customer_id,
      policy.id,
      b.loanDate,
      b.principalPaise,
      b.annualInterestRateBps,
      b.principalPaise,
      b.notes || '',
      user.id
    );

    const created = db.prepare('SELECT * FROM loans WHERE id = ?').get(info.lastInsertRowid);
    logTenantAudit(db, {
      userId: user.id,
      userEmail: user.email,
      action: 'LOAN_CREATED',
      entityType: 'loan',
      entityId: created.id,
      details: { loanNumber, principalPaise: b.principalPaise },
      ipAddress: req.ip,
    });
    return sendSuccess(res, created, 'Policy loan recorded', 201);
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/repayments', requirePermission(PERMISSIONS.LOANS_WRITE), validate(repaymentSchema), (req, res, next) => {
  try {
    const { db, user } = req.tenant;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid loan ID');

    const totalPaid = req.body.principalPaidPaise + req.body.interestPaidPaise;
    if (totalPaid <= 0) throw badRequest('Repayment amount must be greater than zero');

    const tx = db.transaction(() => {
      const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(id);
      if (!loan) throw notFound('Loan not found');
      if (loan.status === 'closed') throw badRequest('Loan is already closed');
      if (req.body.principalPaidPaise > loan.outstanding_paise) {
        throw badRequest('Principal repayment exceeds outstanding loan balance');
      }

      const maxRep = db.prepare('SELECT MAX(id) AS m FROM repayments').get()?.m || 0;
      const receiptNumber = `LNR-${String(maxRep + 1).padStart(5, '0')}`;

      const info = db.prepare(`
        INSERT INTO repayments (
          loan_id, receipt_number, repayment_date, principal_paid_paise,
          interest_paid_paise, total_paid_paise, payment_mode, payment_reference, notes, recorded_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        loan.id,
        receiptNumber,
        req.body.repaymentDate,
        req.body.principalPaidPaise,
        req.body.interestPaidPaise,
        totalPaid,
        req.body.paymentMode,
        req.body.paymentReference || '',
        req.body.notes || '',
        user.id
      );

      const newOutstanding = Math.max(0, loan.outstanding_paise - req.body.principalPaidPaise);
      const newRepaid = loan.total_repaid_paise + totalPaid;
      const newStatus = newOutstanding === 0 ? 'closed' : loan.status;

      db.prepare(`
        UPDATE loans
        SET total_repaid_paise = ?,
            outstanding_paise = ?,
            status = ?,
            updated_at = datetime('now')
        WHERE id = ?
      `).run(newRepaid, newOutstanding, newStatus, loan.id);

      logTenantAudit(db, {
        userId: user.id,
        userEmail: user.email,
        action: 'LOAN_REPAYMENT_RECORDED',
        entityType: 'loan',
        entityId: loan.id,
        details: { receiptNumber, totalPaid, newOutstanding, newStatus },
        ipAddress: req.ip,
      });

      return {
        repayment: db.prepare('SELECT * FROM repayments WHERE id = ?').get(info.lastInsertRowid),
        loan: db.prepare('SELECT * FROM loans WHERE id = ?').get(loan.id),
      };
    });

    return sendSuccess(res, tx(), 'Loan repayment recorded', 201);
  } catch (err) {
    return next(err);
  }
});

export default router;
