import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middleware/authenticate.js';
import { resolveTenant } from '../../middleware/tenant.js';
import { requirePermission } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { PERMISSIONS } from '../../utils/permissions.js';
import { parsePagination, sendPaginated, sendSuccess } from '../../utils/response.js';
import { badRequest, notFound } from '../../utils/errors.js';
import { logTenantAudit } from '../../services/auditService.js';

const router = Router();
router.use(authenticate, resolveTenant);

const updateMaturitySchema = z.object({
  estimatedBonusPaise: z.coerce.number().int().min(0).optional(),
  status: z.enum(['upcoming', 'documents_requested', 'submitted', 'settled']).optional(),
  settledAmountPaise: z.coerce.number().int().min(0).optional(),
  settledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')).optional(),
  payoutReference: z.string().trim().max(100).optional(),
  notes: z.string().trim().max(500).optional(),
});

router.get('/', requirePermission(PERMISSIONS.MATURITY_READ), (req, res, next) => {
  try {
    const db = req.tenant.db;
    const { page, limit, offset } = parsePagination(req.query);
    const conds = [];
    const params = [];

    if (req.query.status) {
      conds.push('m.status = ?');
      params.push(req.query.status);
    }
    if (req.query.search) {
      conds.push('(p.policy_number LIKE ? OR c.full_name LIKE ? OR p.plan_name LIKE ?)');
      const q = `%${req.query.search.trim()}%`;
      params.push(q, q, q);
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const total = db.prepare(`
      SELECT COUNT(*) AS cnt FROM maturity_records m
      JOIN policies p ON p.id = m.policy_id
      JOIN customers c ON c.id = m.customer_id
      ${where}
    `).get(...params).cnt;

    const items = db.prepare(`
      SELECT m.*, p.policy_number, p.plan_name, p.status AS policy_status,
             c.full_name AS customer_name, c.phone AS customer_phone
      FROM maturity_records m
      JOIN policies p ON p.id = m.policy_id
      JOIN customers c ON c.id = m.customer_id
      ${where}
      ORDER BY m.maturity_date ASC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    return sendPaginated(res, items, total, page, limit);
  } catch (err) {
    return next(err);
  }
});

router.post('/sync', requirePermission(PERMISSIONS.MATURITY_WRITE), (req, res, next) => {
  try {
    const { db, user } = req.tenant;
    const info = db.prepare(`
      INSERT OR IGNORE INTO maturity_records
        (policy_id, customer_id, maturity_date, expected_sum_paise, estimated_bonus_paise, total_expected_paise, status, updated_by)
      SELECT id, customer_id, maturity_date, sum_assured_paise, 0, sum_assured_paise, 'upcoming', ?
      FROM policies
      WHERE status IN ('active', 'paid_up') AND maturity_date != ''
    `).run(user.id);

    return sendSuccess(res, { synced: info.changes }, `Synced ${info.changes} policy maturity record(s)`);
  } catch (err) {
    return next(err);
  }
});

router.patch('/:id', requirePermission(PERMISSIONS.MATURITY_WRITE), validate(updateMaturitySchema), (req, res, next) => {
  try {
    const { db, user } = req.tenant;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid maturity record ID');

    const existing = db.prepare('SELECT * FROM maturity_records WHERE id = ?').get(id);
    if (!existing) throw notFound('Maturity record not found');

    const bonus = req.body.estimatedBonusPaise ?? existing.estimated_bonus_paise;
    const totalExpected = existing.expected_sum_paise + bonus;
    const status = req.body.status ?? existing.status;

    const tx = db.transaction(() => {
      db.prepare(`
        UPDATE maturity_records
        SET estimated_bonus_paise = ?,
            total_expected_paise = ?,
            status = ?,
            settled_amount_paise = COALESCE(?, settled_amount_paise),
            settled_date = COALESCE(?, settled_date),
            payout_reference = COALESCE(?, payout_reference),
            notes = COALESCE(?, notes),
            updated_by = ?,
            updated_at = datetime('now')
        WHERE id = ?
      `).run(
        bonus,
        totalExpected,
        status,
        req.body.settledAmountPaise ?? null,
        req.body.settledDate ?? null,
        req.body.payoutReference ?? null,
        req.body.notes ?? null,
        user.id,
        id
      );

      if (status === 'settled') {
        db.prepare("UPDATE policies SET status = 'matured', updated_at = datetime('now') WHERE id = ?").run(existing.policy_id);
      }

      logTenantAudit(db, {
        userId: user.id,
        userEmail: user.email,
        action: 'MATURITY_UPDATED',
        entityType: 'maturity',
        entityId: id,
        details: { status, totalExpected },
        ipAddress: req.ip,
      });

      return db.prepare('SELECT * FROM maturity_records WHERE id = ?').get(id);
    });

    return sendSuccess(res, tx(), 'Maturity record updated');
  } catch (err) {
    return next(err);
  }
});

export default router;
