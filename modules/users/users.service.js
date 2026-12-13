import bcrypt from 'bcryptjs';
import { env } from '../../config/env.js';
import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { resolveUserPermissions } from '../../utils/permissions.js';
import { logTenantAudit } from '../../services/auditService.js';

export function listUsers(db, { search = '', role = '', status = '', page = 1, limit = 25 }) {
  const conds = [];
  const params = [];
  if (search) {
    conds.push('(full_name LIKE ? OR email LIKE ? OR phone LIKE ?)');
    const q = `%${search.trim()}%`;
    params.push(q, q, q);
  }
  if (role) {
    conds.push('role = ?');
    params.push(role);
  }
  if (status) {
    conds.push('status = ?');
    params.push(status);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const offset = (page - 1) * limit;

  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM users ${where}`).get(...params).cnt;
  const rows = db.prepare(`
    SELECT id, full_name, email, phone, role, permissions_json, status, last_login_at, created_at, updated_at
    FROM users
    ${where}
    ORDER BY id ASC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset);

  const items = rows.map((u) => ({
    ...u,
    permissions: resolveUserPermissions(u.role, u.permissions_json),
  }));
  return { items, total };
}

export function createUser(tenant, data, ipAddress) {
  const { db, user: actor, subscription } = tenant;
  const email = data.email.trim().toLowerCase();

  if (subscription && subscription.max_users) {
    const activeCount = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE status = 'active'").get().cnt;
    if (activeCount >= subscription.max_users) {
      throw badRequest(`Subscription user limit reached (${subscription.max_users} active users)`);
    }
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) throw conflict('A user with this email already exists in your agency');

  const passwordHash = bcrypt.hashSync(data.password, env.BCRYPT_ROUNDS);
  const permsJson = data.role === 'firm_admin' ? '["*"]' : JSON.stringify(data.permissions || []);

  const info = db.prepare(`
    INSERT INTO users (full_name, email, phone, password_hash, role, permissions_json, status)
    VALUES (?, ?, ?, ?, ?, ?, 'active')
  `).run(data.fullName.trim(), email, data.phone || '', passwordHash, data.role, permsJson);

  const created = db.prepare(`
    SELECT id, full_name, email, phone, role, permissions_json, status, created_at
    FROM users WHERE id = ?
  `).get(info.lastInsertRowid);

  logTenantAudit(db, {
    userId: actor.id,
    userEmail: actor.email,
    action: 'USER_CREATED',
    entityType: 'user',
    entityId: created.id,
    details: { email: created.email, role: created.role },
    ipAddress,
  });

  return { ...created, permissions: resolveUserPermissions(created.role, created.permissions_json) };
}

export function updateUser(tenant, targetId, data, ipAddress) {
  const { db, user: actor } = tenant;
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
  if (!existing) throw notFound('User not found');

  // Guard: never demote or deactivate the sole active firm_admin
  const willLoseAdmin =
    existing.role === 'firm_admin' &&
    existing.status === 'active' &&
    ((data.role && data.role !== 'firm_admin') || (data.status && data.status !== 'active'));

  if (willLoseAdmin) {
    const adminCount = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'firm_admin' AND status = 'active'").get().cnt;
    if (adminCount <= 1) {
      throw badRequest('Cannot deactivate or demote the last active Firm Administrator');
    }
  }

  const updates = [];
  const params = [];
  if (data.fullName !== undefined) {
    updates.push('full_name = ?');
    params.push(data.fullName.trim());
  }
  if (data.phone !== undefined) {
    updates.push('phone = ?');
    params.push(data.phone);
  }
  if (data.role !== undefined) {
    updates.push('role = ?');
    params.push(data.role);
  }
  if (data.status !== undefined) {
    updates.push('status = ?');
    params.push(data.status);
  }
  if (data.permissions !== undefined) {
    const effectiveRole = data.role || existing.role;
    updates.push('permissions_json = ?');
    params.push(effectiveRole === 'firm_admin' ? '["*"]' : JSON.stringify(data.permissions));
  }
  if (data.newPassword) {
    updates.push('password_hash = ?');
    params.push(bcrypt.hashSync(data.newPassword, env.BCRYPT_ROUNDS));
  }

  if (updates.length > 0) {
    updates.push("updated_at = datetime('now')");
    params.push(existing.id);
    db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  }

  const updated = db.prepare(`
    SELECT id, full_name, email, phone, role, permissions_json, status, last_login_at, created_at, updated_at
    FROM users WHERE id = ?
  `).get(existing.id);

  logTenantAudit(db, {
    userId: actor.id,
    userEmail: actor.email,
    action: 'USER_UPDATED',
    entityType: 'user',
    entityId: updated.id,
    details: { fields: Object.keys(data).filter((k) => k !== 'newPassword'), passwordReset: Boolean(data.newPassword) },
    ipAddress,
  });

  return { ...updated, permissions: resolveUserPermissions(updated.role, updated.permissions_json) };
}
