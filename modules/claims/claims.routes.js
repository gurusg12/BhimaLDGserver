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
import { insertPolicyHistory } from '../policies/policies.repository.js';

const router = Router();
router.use(authenticate, resolveTenant);

const createClaimSchema = z.object({
  policyId: z.coerce.number().int().positive(),
  claimType: z.enum(['maturity', 'death', 'survival_benefit', 'critical_illness', 'accidental', 'surrender']),
  intimationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  claimAmountPaise: z.coerce.number().int().positive(),
  documents: z.array(z.string().trim().max(120)).optional().default([]),
  notes: z.string().trim().max(1000).optional().default(''),
});

const updateClaimSchema = z.object({
  status: z.enum(['intimated', 'documents_pending', 'submitted', 'under_review', 'approved', 'settled', 'rejected']),
  approvedAmountPaise: z.coerce.number().int().min(0).optional(),
  settlementDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')).optional(),
  settlementReference: z.string().trim().max(100).optional(),
  notes: z.string().trim().max(1000).optional(),
});

router.get('/', requirePermission(PERMISSIONS.CLAIMS_READ), (req, res, next) => {
  try {
    const db = req.tenant.db;
    const { page, limit, offset } = parsePagination(req.query);
    const conds = [];
    const params = [];

    if (req.query.status) {
      conds.push('cl.status = ?');
      params.push(req.query.status);
    }
    if (req.query.claimType) {
      conds.push('cl.claim_type = ?');
      params.push(req.query.claimType);
    }
    if (req.query.search) {
      conds.push('(cl.claim_number LIKE ? OR p.policy_number LIKE ? OR c.full_name LIKE ?)');
      const q = `%${req.query.search.trim()}%`;
      params.push(q, q, q);
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const total = db.prepare(`
      SELECT COUNT(*) AS cnt FROM claims cl
      JOIN policies p ON p.id = cl.policy_id
      JOIN customers c ON c.id = cl.customer_id
      ${where}
    `).get(...params).cnt;

    const items = db.prepare(`
      SELECT cl.*, p.policy_number, p.plan_name, c.full_name AS customer_name, c.phone AS customer_phone
      FROM claims cl
      JOIN policies p ON p.id = cl.policy_id
      JOIN customers c ON c.id = cl.customer_id
      ${where}
      ORDER BY cl.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    return sendPaginated(res, items, total, page, limit);
  } catch (err) {
    return next(err);
  }
});

router.post('/', requirePermission(PERMISSIONS.CLAIMS_WRITE), validate(createClaimSchema), (req, res, next) => {
  try {
    const { db, user } = req.tenant;
    const b = req.body;
    const policy = db.prepare('SELECT id, customer_id, policy_number FROM policies WHERE id = ?').get(b.policyId);
    if (!policy) throw notFound('Policy not found');

    const maxId = db.prepare('SELECT MAX(id) AS m FROM claims').get()?.m || 0;
    const claimNumber = `CLM-${String(maxId + 1).padStart(5, '0')}`;

    const tx = db.transaction(() => {
      const info = db.prepare(`
        INSERT INTO claims (
          claim_number, customer_id, policy_id, claim_type, intimation_date,
          claim_amount_paise, status, documents_json, notes, handled_by
        ) VALUES (?, ?, ?, ?, ?, ?, 'intimated', ?, ?, ?)
      `).run(
        claimNumber,
        policy.customer_id,
        policy.id,
        b.claimType,
        b.intimationDate,
        b.claimAmountPaise,
        JSON.stringify(b.documents || []),
        b.notes || '',
        user.id
      );

      insertPolicyHistory(db, {
        policyId: policy.id,
        eventType: 'CLAIM_INTIMATED',
        summary: `${b.claimType} claim ${claimNumber} intimated`,
        actorId: user.id,
      });

      logTenantAudit(db, {
        userId: user.id,
        userEmail: user.email,
        action: 'CLAIM_CREATED',
        entityType: 'claim',
        entityId: info.lastInsertRowid,
        details: { claimNumber, claimType: b.claimType, claimAmountPaise: b.claimAmountPaise },
        ipAddress: req.ip,
      });

      return db.prepare('SELECT * FROM claims WHERE id = ?').get(info.lastInsertRowid);
    });

    return sendSuccess(res, tx(), 'Claim intimated', 201);
  } catch (err) {
    return next(err);
  }
});

router.patch('/:id', requirePermission(PERMISSIONS.CLAIMS_WRITE), validate(updateClaimSchema), (req, res, next) => {
  try {
    const { db, user } = req.tenant;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid claim ID');

    const tx = db.transaction(() => {
      const claim = db.prepare('SELECT * FROM claims WHERE id = ?').get(id);
      if (!claim) throw notFound('Claim not found');

      const b = req.body;
      db.prepare(`
        UPDATE claims
        SET status = ?,
            approved_amount_paise = COALESCE(?, approved_amount_paise),
            settlement_date = COALESCE(?, settlement_date),
            settlement_reference = COALESCE(?, settlement_reference),
            notes = COALESCE(?, notes),
            handled_by = ?,
            updated_at = datetime('now')
        WHERE id = ?
      `).run(
        b.status,
        b.approvedAmountPaise ?? null,
        b.settlementDate ?? null,
        b.settlementReference ?? null,
        b.notes ?? null,
        user.id,
        id
      );

      if (b.status === 'settled') {
        const nextPolicyStatus =
          claim.claim_type === 'death'
            ? 'claim_settled'
            : claim.claim_type === 'maturity'
              ? 'matured'
              : claim.claim_type === 'surrender'
                ? 'surrendered'
                : null;
        if (nextPolicyStatus) {
          db.prepare("UPDATE policies SET status = ?, updated_at = datetime('now') WHERE id = ?").run(nextPolicyStatus, claim.policy_id);
          insertPolicyHistory(db, {
            policyId: claim.policy_id,
            eventType: 'CLAIM_SETTLED',
            newStatus: nextPolicyStatus,
            summary: `Claim ${claim.claim_number} settled; policy marked ${nextPolicyStatus}`,
            actorId: user.id,
          });
        }
      }

      logTenantAudit(db, {
        userId: user.id,
        userEmail: user.email,
        action: 'CLAIM_UPDATED',
        entityType: 'claim',
        entityId: id,
        details: { claimNumber: claim.claim_number, status: b.status },
        ipAddress: req.ip,
      });

      return db.prepare('SELECT * FROM claims WHERE id = ?').get(id);
    });

    return sendSuccess(res, tx(), 'Claim updated');
  } catch (err) {
    return next(err);
  }
});

export default router;
