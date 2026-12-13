import { getMasterDb } from '../config/database.js';
import { redactSensitive } from '../utils/logger.js';

export function logPlatformAudit({
  actorType = 'system',
  actorId = null,
  actorEmail = '',
  action,
  entityType,
  entityId = '',
  details = {},
  ipAddress = '',
}) {
  const db = getMasterDb();
  db.prepare(`
    INSERT INTO platform_audit_logs
      (actor_type, actor_id, actor_email, action, entity_type, entity_id, details_json, ip_address)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    actorType,
    actorId,
    actorEmail,
    action,
    entityType,
    String(entityId ?? ''),
    JSON.stringify(redactSensitive(details)),
    ipAddress || ''
  );
}

export function logTenantAudit(
  db,
  {
    userId = null,
    userEmail = '',
    action,
    entityType,
    entityId = '',
    details = {},
    ipAddress = '',
  }
) {
  db.prepare(`
    INSERT INTO audit_logs
      (user_id, user_email, action, entity_type, entity_id, details_json, ip_address)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    userId,
    userEmail,
    action,
    entityType,
    String(entityId ?? ''),
    JSON.stringify(redactSensitive(details)),
    ipAddress || ''
  );
}
