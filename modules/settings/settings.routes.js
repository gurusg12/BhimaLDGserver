import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middleware/authenticate.js';
import { resolveTenant } from '../../middleware/tenant.js';
import { requirePermission } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { PERMISSIONS } from '../../utils/permissions.js';
import { getMasterDb, checkDatabaseIntegrity } from '../../config/database.js';
import { sendSuccess, parsePagination, sendPaginated } from '../../utils/response.js';
import { logTenantAudit } from '../../services/auditService.js';
import * as backupService from '../../services/backupService.js';

const router = Router();
router.use(authenticate, resolveTenant);

const firmProfileSchema = z.object({
  firmName: z.string().trim().min(2).max(160),
  agentName: z.string().trim().min(2).max(120),
  agencyCode: z.string().trim().max(60).optional().default(''),
  branchCode: z.string().trim().max(40).optional().default(''),
  divisionName: z.string().trim().max(120).optional().default(''),
  phone: z.string().trim().max(24).optional().default(''),
  address: z.string().trim().max(300).optional().default(''),
  city: z.string().trim().max(80).optional().default(''),
  state: z.string().trim().max(80).optional().default(''),
  pincode: z.string().trim().max(16).optional().default(''),
  panNumber: z.string().trim().max(20).optional().default(''),
  gstNumber: z.string().trim().max(24).optional().default(''),
});

const settingsSchema = z.object({
  receipt_prefix: z.string().trim().min(1).max(20).optional(),
  default_gst_bps: z.coerce.number().int().min(0).max(5000).optional(),
  default_first_year_commission_bps: z.coerce.number().int().min(0).max(10000).optional(),
  default_renewal_commission_bps: z.coerce.number().int().min(0).max(10000).optional(),
  default_loan_interest_bps: z.coerce.number().int().min(0).max(5000).optional(),
  grace_period_days: z.coerce.number().int().min(0).max(180).optional(),
  reminder_days_before_due: z.coerce.number().int().min(0).max(90).optional(),
  maturity_alert_days: z.coerce.number().int().min(0).max(365).optional(),
  whatsapp_country_code: z.string().trim().regex(/^\d{1,4}$/).optional(),
  whatsapp_upi_id: z.string().trim().max(120).optional(),
  whatsapp_footer_note: z.string().trim().max(300).optional(),
});

router.get('/profile', requirePermission(PERMISSIONS.SETTINGS_READ), (req, res) => {
  const { firm, subscription, db } = req.tenant;
  const integrity = checkDatabaseIntegrity(db);
  return sendSuccess(res, {
    firm,
    subscription,
    databaseIntegrity: integrity.ok ? 'ok' : 'error',
  });
});

router.put('/profile', requirePermission(PERMISSIONS.SETTINGS_WRITE), validate(firmProfileSchema), (req, res, next) => {
  try {
    const masterDb = getMasterDb();
    const { firmId, db, user } = req.tenant;
    const b = req.body;
    masterDb.prepare(`
      UPDATE firms
      SET firm_name = ?, agent_name = ?, agency_code = ?, branch_code = ?, division_name = ?,
          phone = ?, address = ?, city = ?, state = ?, pincode = ?, pan_number = ?, gst_number = ?,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(
      b.firmName, b.agentName, b.agencyCode, b.branchCode, b.divisionName,
      b.phone, b.address, b.city, b.state, b.pincode, b.panNumber, b.gstNumber,
      firmId
    );

    const updated = masterDb.prepare('SELECT * FROM firms WHERE id = ?').get(firmId);
    logTenantAudit(db, {
      userId: user.id,
      userEmail: user.email,
      action: 'FIRM_PROFILE_UPDATED',
      entityType: 'firm',
      entityId: firmId,
      ipAddress: req.ip,
    });
    return sendSuccess(res, updated, 'Agency profile updated');
  } catch (err) {
    return next(err);
  }
});

router.get('/settings', requirePermission(PERMISSIONS.SETTINGS_READ), (req, res) => {
  const rows = req.tenant.db.prepare('SELECT key, value_json, updated_at FROM settings ORDER BY key ASC').all();
  const settings = {};
  for (const row of rows) {
    try {
      settings[row.key] = JSON.parse(row.value_json);
    } catch {
      settings[row.key] = row.value_json;
    }
  }
  return sendSuccess(res, settings);
});

router.put('/settings', requirePermission(PERMISSIONS.SETTINGS_WRITE), validate(settingsSchema), (req, res, next) => {
  try {
    const { db, user } = req.tenant;
    const upsert = db.prepare(`
      INSERT INTO settings (key, value_json, updated_by, updated_at)
      VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET
        value_json = excluded.value_json,
        updated_by = excluded.updated_by,
        updated_at = datetime('now')
    `);

    const tx = db.transaction((entries) => {
      for (const [k, v] of entries) {
        if (v !== undefined) {
          upsert.run(k, JSON.stringify(v), user.id);
        }
      }
    });
    tx(Object.entries(req.body));

    logTenantAudit(db, {
      userId: user.id,
      userEmail: user.email,
      action: 'SETTINGS_UPDATED',
      entityType: 'settings',
      entityId: 'firm_settings',
      details: req.body,
      ipAddress: req.ip,
    });

    const rows = db.prepare('SELECT key, value_json FROM settings').all();
    const out = {};
    for (const row of rows) {
      out[row.key] = JSON.parse(row.value_json);
    }
    return sendSuccess(res, out, 'Agency settings saved');
  } catch (err) {
    return next(err);
  }
});

router.get('/audit-logs', requirePermission(PERMISSIONS.AUDIT_READ), (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query, 30);
    const db = req.tenant.db;
    const total = db.prepare('SELECT COUNT(*) AS cnt FROM audit_logs').get().cnt;
    const items = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ? OFFSET ?').all(limit, offset);
    return sendPaginated(res, items, total, page, limit);
  } catch (err) {
    return next(err);
  }
});

router.get('/backups', requirePermission(PERMISSIONS.BACKUPS_MANAGE), (req, res) => {
  const backups = backupService.listBackups({ firmId: req.tenant.firmId });
  return sendSuccess(res, backups);
});

router.post('/backups', requirePermission(PERMISSIONS.BACKUPS_MANAGE), async (req, res, next) => {
  try {
    const result = await backupService.createTenantBackup(req.tenant.firmId);
    logTenantAudit(req.tenant.db, {
      userId: req.tenant.user.id,
      userEmail: req.tenant.user.email,
      action: 'TENANT_BACKUP_CREATED',
      entityType: 'backup',
      entityId: result.filename,
      ipAddress: req.ip,
    });
    return sendSuccess(res, result, 'Agency database backup created', 201);
  } catch (err) {
    return next(err);
  }
});

export default router;
