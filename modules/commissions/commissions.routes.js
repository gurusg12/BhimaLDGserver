import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middleware/authenticate.js';
import { resolveTenant } from '../../middleware/tenant.js';
import { requirePermission } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { PERMISSIONS } from '../../utils/permissions.js';
import { parsePagination, sendSuccess } from '../../utils/response.js';
import { badRequest, notFound } from '../../utils/errors.js';
import { calculateBpsAmount, todayIsoDate } from '../../utils/money.js';
import { logTenantAudit } from '../../services/auditService.js';

const router = Router();
router.use(authenticate, resolveTenant);

const createCommissionSchema = z.object({
  policyId: z.coerce.number().int().positive(),
  commissionType: z.enum(['first_year', 'renewal', 'bonus', 'adjustment']).default('renewal'),
  rateBps: z.coerce.number().int().min(0).max(10000),
  basisAmountPaise: z.coerce.number().int().min(0),
  expectedAmountPaise: z.coerce.number().int().min(0).optional(),
  expectedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  notes: z.string().trim().max(500).optional().default(''),
});

const receiveCommissionSchema = z.object({
  amountPaise: z.coerce.number().int().positive('Received amount must be greater than zero'),
  receivedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  statementReference: z.string().trim().max(100).optional().default(''),
  paymentMode: z.string().trim().max(40).optional().default('neft'),
  postToIncome: z.boolean().optional().default(true),
  notes: z.string().trim().max(400).optional().default(''),
});

router.get('/', requirePermission(PERMISSIONS.COMMISSIONS_READ), (req, res, next) => {
  try {
    const db = req.tenant.db;
    const { page, limit, offset } = parsePagination(req.query);
    const conds = [];
    const params = [];

    if (req.query.status) {
      conds.push('cm.status = ?');
      params.push(req.query.status);
    }
    if (req.query.type) {
      conds.push('cm.commission_type = ?');
      params.push(req.query.type);
    }
    if (req.query.search) {
      conds.push('(p.policy_number LIKE ? OR c.full_name LIKE ? OR cm.statement_reference LIKE ?)');
      const q = `%${req.query.search.trim()}%`;
      params.push(q, q, q);
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const total = db.prepare(`
      SELECT COUNT(*) AS cnt
      FROM commissions cm
      JOIN policies p ON p.id = cm.policy_id
      JOIN customers c ON c.id = p.customer_id
      ${where}
    `).get(...params).cnt;

    const items = db.prepare(`
      SELECT cm.*,
             p.policy_number, p.plan_name,
             c.full_name AS customer_name,
             col.receipt_number
      FROM commissions cm
      JOIN policies p ON p.id = cm.policy_id
      JOIN customers c ON c.id = p.customer_id
      LEFT JOIN collections col ON col.id = cm.collection_id
      ${where}
      ORDER BY cm.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    const summary = db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN cm.status != 'adjusted' THEN cm.expected_amount_paise ELSE 0 END), 0) AS totalExpectedPaise,
        COALESCE(SUM(cm.received_amount_paise), 0) AS totalReceivedPaise,
        COALESCE(SUM(cm.pending_amount_paise), 0) AS totalPendingPaise
      FROM commissions cm
      JOIN policies p ON p.id = cm.policy_id
      JOIN customers c ON c.id = p.customer_id
      ${where}
    `).get(...params);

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

router.post('/', requirePermission(PERMISSIONS.COMMISSIONS_WRITE), validate(createCommissionSchema), (req, res, next) => {
  try {
    const { db, user } = req.tenant;
    const b = req.body;
    const policy = db.prepare('SELECT id, policy_number FROM policies WHERE id = ?').get(b.policyId);
    if (!policy) throw notFound('Policy not found');

    const expectedPaise = b.expectedAmountPaise !== undefined
      ? b.expectedAmountPaise
      : calculateBpsAmount(b.basisAmountPaise, b.rateBps);

    const info = db.prepare(`
      INSERT INTO commissions (
        policy_id, commission_type, rate_bps, basis_amount_paise,
        expected_amount_paise, received_amount_paise, pending_amount_paise,
        status, expected_date, notes, created_by
      ) VALUES (?, ?, ?, ?, ?, 0, ?, 'pending', ?, ?, ?)
    `).run(
      policy.id,
      b.commissionType,
      b.rateBps,
      b.basisAmountPaise,
      expectedPaise,
      expectedPaise,
      b.expectedDate || todayIsoDate(),
      b.notes || '',
      user.id
    );

    const created = db.prepare('SELECT * FROM commissions WHERE id = ?').get(info.lastInsertRowid);
    logTenantAudit(db, {
      userId: user.id,
      userEmail: user.email,
      action: 'COMMISSION_CREATED',
      entityType: 'commission',
      entityId: created.id,
      details: { policyId: policy.id, expectedAmountPaise: expectedPaise },
      ipAddress: req.ip,
    });
    return sendSuccess(res, created, 'Expected commission recorded', 201);
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/receive', requirePermission(PERMISSIONS.COMMISSIONS_WRITE), validate(receiveCommissionSchema), (req, res, next) => {
  try {
    const { db, user } = req.tenant;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid commission ID');

    const tx = db.transaction(() => {
      const comm = db.prepare(`
        SELECT cm.*, p.policy_number
        FROM commissions cm
        JOIN policies p ON p.id = cm.policy_id
        WHERE cm.id = ?
      `).get(id);

      if (!comm) throw notFound('Commission record not found');
      if (comm.status === 'adjusted') throw badRequest('Adjusted commission cannot be received');
      if (comm.pending_amount_paise <= 0) throw badRequest('Commission is already fully received');
      if (req.body.amountPaise > comm.pending_amount_paise) {
        throw badRequest(`Received amount exceeds pending balance (${(comm.pending_amount_paise / 100).toFixed(2)} INR)`);
      }

      const newReceived = comm.received_amount_paise + req.body.amountPaise;
      const newPending = comm.expected_amount_paise - newReceived;
      const newStatus = newPending === 0 ? 'received' : 'partial';

      db.prepare(`
        UPDATE commissions
        SET received_amount_paise = ?,
            pending_amount_paise = ?,
            status = ?,
            received_date = ?,
            statement_reference = CASE WHEN ? != '' THEN ? ELSE statement_reference END,
            notes = CASE WHEN ? != '' THEN notes || ' | ' || ? ELSE notes END,
            updated_at = datetime('now')
        WHERE id = ?
      `).run(
        newReceived,
        newPending,
        newStatus,
        req.body.receivedDate,
        req.body.statementReference || '',
        req.body.statementReference || '',
        req.body.notes || '',
        req.body.notes || '',
        comm.id
      );

      // Recognize actual received commission into agency income ledger
      let incomeEntry = null;
      if (req.body.postToIncome !== false) {
        const maxInc = db.prepare('SELECT MAX(id) AS maxId FROM income').get();
        const ref = `INC-${String((maxInc?.maxId || 0) + 1).padStart(5, '0')}`;
        const incInfo = db.prepare(`
          INSERT INTO income (
            reference_code, category, title, amount_paise, income_date,
            payment_mode, linked_commission_id, notes, created_by
          ) VALUES (?, 'LIC Commission', ?, ?, ?, ?, ?, ?, ?)
        `).run(
          ref,
          `${comm.commission_type === 'first_year' ? 'First-Year' : 'Renewal'} commission — Policy ${comm.policy_number}`,
          req.body.amountPaise,
          req.body.receivedDate,
          req.body.paymentMode || 'neft',
          comm.id,
          req.body.statementReference ? `Statement: ${req.body.statementReference}` : 'Commission credit from LIC',
          user.id
        );
        incomeEntry = db.prepare('SELECT * FROM income WHERE id = ?').get(incInfo.lastInsertRowid);
      }

      logTenantAudit(db, {
        userId: user.id,
        userEmail: user.email,
        action: 'COMMISSION_RECEIVED',
        entityType: 'commission',
        entityId: comm.id,
        details: { receivedNowPaise: req.body.amountPaise, newStatus, incomeId: incomeEntry?.id || null },
        ipAddress: req.ip,
      });

      const updated = db.prepare('SELECT * FROM commissions WHERE id = ?').get(comm.id);
      return { commission: updated, incomeEntry };
    });

    return sendSuccess(res, tx(), 'Commission receipt recorded and posted to agency income');
  } catch (err) {
    return next(err);
  }
});

export default router;
