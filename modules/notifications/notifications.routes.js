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
import { generateDueReminders, dispatchPendingQueue } from '../../services/notificationService.js';
import { logTenantAudit } from '../../services/auditService.js';

const router = Router();
router.use(authenticate, resolveTenant);

const createNotificationSchema = z.object({
  customerId: z.coerce.number().int().positive().optional(),
  policyId: z.coerce.number().int().positive().optional(),
  type: z.enum(['premium_due', 'overdue', 'maturity', 'claim_update', 'loan_due', 'general']).default('general'),
  channel: z.enum(['in_app', 'sms', 'whatsapp', 'email']).default('in_app'),
  title: z.string().trim().min(2).max(160),
  message: z.string().trim().min(2).max(800),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')).optional().default(''),
  queueDelivery: z.boolean().optional().default(true),
});

const messageLogSchema = z.object({
  customerId: z.coerce.number().int().positive(),
  policyId: z.coerce.number().int().positive().optional().nullable(),
  channel: z.enum(['whatsapp', 'sms']).default('whatsapp'),
  recipientPhone: z.string().trim().min(7).max(24),
  templateType: z.enum(['premium_due', 'overdue', 'portfolio', 'maturity', 'receipt', 'general']).default('premium_due'),
  title: z.string().trim().min(2).max(160),
  message: z.string().trim().min(2).max(4000),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')).optional().default(''),
});

router.get('/', requirePermission(PERMISSIONS.NOTIFICATIONS_READ), (req, res, next) => {
  try {
    const db = req.tenant.db;
    const { page, limit, offset } = parsePagination(req.query, 25);
    const conds = [];
    const params = [];

    if (req.query.status) {
      conds.push('n.status = ?');
      params.push(req.query.status);
    }
    if (req.query.type) {
      conds.push('n.type = ?');
      params.push(req.query.type);
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS cnt FROM notifications n ${where}`).get(...params).cnt;
    const unreadCount = db.prepare("SELECT COUNT(*) AS cnt FROM notifications WHERE status = 'unread'").get().cnt;
    const items = db.prepare(`
      SELECT n.*, c.full_name AS customer_name, c.phone AS customer_phone, p.policy_number
      FROM notifications n
      LEFT JOIN customers c ON c.id = n.customer_id
      LEFT JOIN policies p ON p.id = n.policy_id
      ${where}
      ORDER BY n.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    const queueSummary = db.prepare(`
      SELECT
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
      FROM notification_queue
    `).get();

    return sendSuccess(res, { items, unreadCount, queueSummary }, 'Success', 200, {
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/queue', requirePermission(PERMISSIONS.NOTIFICATIONS_READ), (req, res) => {
  const items = req.tenant.db.prepare('SELECT * FROM notification_queue ORDER BY id DESC LIMIT 100').all();
  return sendSuccess(res, items);
});

router.get('/whatsapp-context/customer/:customerId', requirePermission(PERMISSIONS.CUSTOMERS_READ), (req, res, next) => {
  try {
    const customerId = Number(req.params.customerId);
    if (!Number.isInteger(customerId) || customerId <= 0) throw badRequest('Invalid customer ID');
    const db = req.tenant.db;
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
    if (!customer) throw notFound('Customer not found');

    const policies = db.prepare(`
      SELECT * FROM policies
      WHERE customer_id = ?
      ORDER BY CASE WHEN status = 'active' THEN 0 WHEN status = 'lapsed' THEN 1 ELSE 2 END, next_due_date ASC, id DESC
    `).all(customerId);

    const loans = db.prepare(`
      SELECT l.*, p.policy_number, p.plan_name
      FROM loans l
      JOIN policies p ON p.id = l.policy_id
      WHERE l.customer_id = ? AND l.status = 'active'
      ORDER BY l.id DESC
    `).all(customerId);

    const maturities = db.prepare(`
      SELECT m.*, p.policy_number, p.plan_name, p.plan_number, p.sum_assured_paise
      FROM maturity_records m
      JOIN policies p ON p.id = m.policy_id
      WHERE m.customer_id = ?
      ORDER BY m.maturity_date ASC
    `).all(customerId);

    const recentCollections = db.prepare(`
      SELECT col.*, p.policy_number, p.plan_name, p.next_due_date AS policy_next_due_date
      FROM collections col
      JOIN policies p ON p.id = col.policy_id
      WHERE col.customer_id = ? AND col.status = 'posted'
      ORDER BY col.collection_date DESC, col.id DESC
      LIMIT 10
    `).all(customerId);

    const settingRows = db.prepare('SELECT key, value_json FROM settings').all();
    const settings = {};
    for (const row of settingRows) {
      try {
        settings[row.key] = JSON.parse(row.value_json);
      } catch {
        settings[row.key] = row.value_json;
      }
    }

    const firm = req.tenant.firm;
    return sendSuccess(res, {
      customer,
      policies,
      loans,
      maturities,
      recentCollections,
      firm: {
        firmName: firm.firm_name,
        agentName: firm.agent_name,
        agencyCode: firm.agency_code,
        branchCode: firm.branch_code,
        divisionName: firm.division_name,
        phone: firm.phone,
        address: firm.address,
        city: firm.city,
      },
      settings: {
        gracePeriodDays: Number(settings.grace_period_days ?? 30),
        countryCode: String(settings.whatsapp_country_code || '91'),
        upiId: String(settings.whatsapp_upi_id || ''),
        footerNote: String(settings.whatsapp_footer_note || ''),
      },
    });
  } catch (err) {
    return next(err);
  }
});

function handleMessageLog(req, res, next) {
  try {
    const db = req.tenant.db;
    const b = req.body;
    const channel = b.channel === 'sms' ? 'sms' : 'whatsapp';
    const cust = db.prepare('SELECT id, full_name, phone FROM customers WHERE id = ?').get(b.customerId);
    if (!cust) throw notFound('Customer not found');

    const notificationTypeMap = {
      premium_due: 'premium_due',
      overdue: 'overdue',
      maturity: 'maturity',
      portfolio: 'general',
      receipt: 'general',
      general: 'general',
    };

    const tx = db.transaction(() => {
      const info = db.prepare(`
        INSERT INTO notifications (customer_id, policy_id, type, channel, title, message, status, due_date, read_at)
        VALUES (?, ?, ?, ?, ?, ?, 'read', ?, datetime('now'))
      `).run(
        cust.id,
        b.policyId || null,
        notificationTypeMap[b.templateType] || 'general',
        channel,
        b.title,
        b.message.slice(0, 1500),
        b.dueDate || ''
      );

      db.prepare(`
        INSERT INTO notification_queue (notification_id, recipient_name, recipient_contact, channel, payload_json, scheduled_for, status, attempts, sent_at)
        VALUES (?, ?, ?, ?, ?, ?, 'sent', 1, datetime('now'))
      `).run(
        info.lastInsertRowid,
        cust.full_name,
        b.recipientPhone,
        channel,
        JSON.stringify({ title: b.title, templateType: b.templateType, message: b.message }),
        b.dueDate || todayIsoDate()
      );

      logTenantAudit(db, {
        userId: req.tenant.user.id,
        userEmail: req.tenant.user.email,
        action: channel === 'sms' ? 'SMS_REMINDER_SENT' : 'WHATSAPP_REMINDER_SENT',
        entityType: 'customer',
        entityId: cust.id,
        details: {
          channel,
          policyId: b.policyId || null,
          templateType: b.templateType,
          recipientPhone: b.recipientPhone,
        },
        ipAddress: req.ip,
      });

      return db.prepare('SELECT * FROM notifications WHERE id = ?').get(info.lastInsertRowid);
    });

    return sendSuccess(res, tx(), `${channel === 'sms' ? 'SMS' : 'WhatsApp'} reminder logged`, 201);
  } catch (err) {
    return next(err);
  }
}

router.post('/whatsapp-log', requirePermission(PERMISSIONS.NOTIFICATIONS_READ), validate(messageLogSchema), handleMessageLog);
router.post('/message-log', requirePermission(PERMISSIONS.NOTIFICATIONS_READ), validate(messageLogSchema), handleMessageLog);

router.post('/', requirePermission(PERMISSIONS.NOTIFICATIONS_WRITE), validate(createNotificationSchema), (req, res, next) => {
  try {
    const db = req.tenant.db;
    const b = req.body;
    const tx = db.transaction(() => {
      const info = db.prepare(`
        INSERT INTO notifications (customer_id, policy_id, type, channel, title, message, status, due_date)
        VALUES (?, ?, ?, ?, ?, ?, 'unread', ?)
      `).run(b.customerId || null, b.policyId || null, b.type, b.channel, b.title, b.message, b.dueDate || '');

      if (b.queueDelivery && b.customerId) {
        const cust = db.prepare('SELECT full_name, phone, email FROM customers WHERE id = ?').get(b.customerId);
        if (cust) {
          db.prepare(`
            INSERT INTO notification_queue (notification_id, recipient_name, recipient_contact, channel, payload_json, scheduled_for, status)
            VALUES (?, ?, ?, ?, ?, ?, 'pending')
          `).run(
            info.lastInsertRowid,
            cust.full_name,
            b.channel === 'email' ? cust.email : cust.phone,
            b.channel,
            JSON.stringify({ title: b.title, message: b.message }),
            b.dueDate || todayIsoDate()
          );
        }
      }
      return db.prepare('SELECT * FROM notifications WHERE id = ?').get(info.lastInsertRowid);
    });
    return sendSuccess(res, tx(), 'Reminder created', 201);
  } catch (err) {
    return next(err);
  }
});

router.post('/generate-reminders', requirePermission(PERMISSIONS.NOTIFICATIONS_WRITE), (req, res, next) => {
  try {
    const result = generateDueReminders(req.tenant.db);
    return sendSuccess(res, result, `Generated ${result.createdCount} reminder(s)`);
  } catch (err) {
    return next(err);
  }
});

router.post('/process-queue', requirePermission(PERMISSIONS.NOTIFICATIONS_WRITE), (req, res, next) => {
  try {
    const result = dispatchPendingQueue(req.tenant.db);
    return sendSuccess(res, result, `Dispatched ${result.processedCount} queued item(s)`);
  } catch (err) {
    return next(err);
  }
});

router.patch('/:id/read', requirePermission(PERMISSIONS.NOTIFICATIONS_READ), (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid notification ID');
    const existing = req.tenant.db.prepare('SELECT id FROM notifications WHERE id = ?').get(id);
    if (!existing) throw notFound('Notification not found');
    req.tenant.db.prepare("UPDATE notifications SET status = 'read', read_at = datetime('now') WHERE id = ?").run(id);
    return sendSuccess(res, { id, status: 'read' }, 'Marked as read');
  } catch (err) {
    return next(err);
  }
});

export default router;
