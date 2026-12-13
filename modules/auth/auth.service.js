import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env.js';
import { getMasterDb, getTenantDb } from '../../config/database.js';
import { badRequest, conflict, forbidden, unauthorized } from '../../utils/errors.js';
import { resolveUserPermissions } from '../../utils/permissions.js';
import { logPlatformAudit, logTenantAudit } from '../../services/auditService.js';
import { registerFirm, provisionSampleAgencyData } from '../super-admin/superAdmin.service.js';

function signToken(payload) {
  const jti = crypto.randomUUID();
  const token = jwt.sign({ ...payload, jti }, env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: env.JWT_EXPIRES_IN,
  });
  return { token, jti };
}

export function getSetupStatus() {
  const masterDb = getMasterDb();
  const count = masterDb.prepare('SELECT COUNT(*) AS cnt FROM super_admins').get().cnt;
  return { needsSetup: count === 0 };
}

export function setupInitialSuperAdmin({ fullName, email, password, createSampleFirm }, ipAddress) {
  const masterDb = getMasterDb();
  const normalizedEmail = email.trim().toLowerCase();
  const passwordHash = bcrypt.hashSync(password, env.BCRYPT_ROUNDS);

  const tx = masterDb.transaction(() => {
    const count = masterDb.prepare('SELECT COUNT(*) AS cnt FROM super_admins').get().cnt;
    if (count > 0) {
      throw conflict('Platform administrator has already been initialized');
    }
    const info = masterDb.prepare(`
      INSERT INTO super_admins (full_name, email, password_hash, status)
      VALUES (?, ?, ?, 'active')
    `).run(fullName.trim(), normalizedEmail, passwordHash);

    return masterDb.prepare('SELECT id, full_name, email, status, created_at FROM super_admins WHERE id = ?').get(info.lastInsertRowid);
  });

  const admin = tx();

  logPlatformAudit({
    actorType: 'super_admin',
    actorId: admin.id,
    actorEmail: admin.email,
    action: 'PLATFORM_SETUP_COMPLETED',
    entityType: 'super_admin',
    entityId: admin.id,
    details: { createSampleFirm: Boolean(createSampleFirm) },
    ipAddress,
  });

  let sampleFirm = null;
  if (createSampleFirm) {
    const starterPlan = masterDb.prepare('SELECT id FROM subscription_plans ORDER BY id ASC LIMIT 1').get();
    const created = registerFirm(
      {
        firmCode: 'LIC001',
        firmName: 'Shree Ganesh LIC Agency',
        agentName: 'Rajesh Sharma',
        agencyCode: '04128-921',
        branchCode: '91B',
        divisionName: 'Mumbai Division II',
        email: 'admin@shreeganeshlic.in',
        phone: '9820411220',
        address: '402 Commercial Chambers, MG Road',
        city: 'Mumbai',
        state: 'Maharashtra',
        pincode: '400001',
        adminName: 'Rajesh Sharma',
        adminEmail: normalizedEmail,
        adminPassword: password,
        planId: starterPlan ? starterPlan.id : 1,
      },
      admin,
      ipAddress
    );
    provisionSampleAgencyData(created.firm.id, created.adminUser.id);
    sampleFirm = {
      firmCode: created.firm.firm_code,
      firmName: created.firm.firm_name,
      adminEmail: created.adminUser.email,
    };
  }

  const { token } = signToken({
    type: 'super_admin',
    sub: admin.id,
    email: admin.email,
    role: 'super_admin',
  });

  return {
    token,
    user: {
      id: admin.id,
      fullName: admin.full_name,
      email: admin.email,
      role: 'super_admin',
      type: 'super_admin',
      permissions: ['*'],
    },
    sampleFirm,
  };
}

export function loginSuperAdmin({ email, password }, ipAddress) {
  const masterDb = getMasterDb();
  const normalizedEmail = email.trim().toLowerCase();
  const admin = masterDb.prepare(`
    SELECT id, full_name, email, password_hash, status
    FROM super_admins
    WHERE email = ?
  `).get(normalizedEmail);

  if (!admin || !bcrypt.compareSync(password, admin.password_hash)) {
    throw unauthorized('Invalid email or password');
  }

  if (admin.status !== 'active') {
    throw forbidden('Super Admin account is inactive');
  }

  masterDb.prepare("UPDATE super_admins SET last_login_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(admin.id);

  logPlatformAudit({
    actorType: 'super_admin',
    actorId: admin.id,
    actorEmail: admin.email,
    action: 'SUPER_ADMIN_LOGIN',
    entityType: 'super_admin',
    entityId: admin.id,
    ipAddress,
  });

  const { token } = signToken({
    type: 'super_admin',
    sub: admin.id,
    email: admin.email,
    role: 'super_admin',
  });

  return {
    token,
    user: {
      id: admin.id,
      fullName: admin.full_name,
      email: admin.email,
      role: 'super_admin',
      type: 'super_admin',
      permissions: ['*'],
    },
  };
}

export function loginFirmUser({ firmCode, email, password }, ipAddress) {
  const masterDb = getMasterDb();
  const normalizedCode = firmCode.trim().toUpperCase();
  const normalizedEmail = email.trim().toLowerCase();

  const firm = masterDb.prepare(`
    SELECT id, firm_code, firm_name, agent_name, agency_code, branch_code, division_name,
           email, phone, status, status_reason
    FROM firms
    WHERE UPPER(firm_code) = ?
  `).get(normalizedCode);

  if (!firm) {
    throw unauthorized('Invalid firm code, email, or password');
  }

  if (firm.status !== 'active') {
    const detail = firm.status_reason ? ` (${firm.status_reason})` : '';
    throw forbidden(`Agency firm is currently ${firm.status}${detail}`);
  }

  const latestSub = masterDb.prepare(`
    SELECT s.status, s.end_date, p.code AS plan_code, p.name AS plan_name
    FROM subscriptions s
    JOIN subscription_plans p ON p.id = s.plan_id
    WHERE s.firm_id = ?
    ORDER BY s.id DESC
    LIMIT 1
  `).get(firm.id);

  if (latestSub && ['cancelled', 'expired'].includes(latestSub.status)) {
    throw forbidden(`Agency subscription is ${latestSub.status}. Please contact platform administrator.`);
  }

  const tenantDb = getTenantDb(firm.id);
  const user = tenantDb.prepare(`
    SELECT id, full_name, email, phone, password_hash, role, permissions_json, status
    FROM users
    WHERE email = ?
  `).get(normalizedEmail);

  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    throw unauthorized('Invalid firm code, email, or password');
  }

  if (user.status !== 'active') {
    throw forbidden(`User account is ${user.status}. Please contact your firm administrator.`);
  }

  tenantDb.prepare("UPDATE users SET last_login_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(user.id);

  logTenantAudit(tenantDb, {
    userId: user.id,
    userEmail: user.email,
    action: 'USER_LOGIN',
    entityType: 'user',
    entityId: user.id,
    details: { role: user.role },
    ipAddress,
  });

  const permissions = resolveUserPermissions(user.role, user.permissions_json);
  const { token } = signToken({
    type: 'tenant_user',
    sub: user.id,
    firmId: firm.id,
    email: user.email,
    role: user.role,
  });

  return {
    token,
    user: {
      id: user.id,
      fullName: user.full_name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      type: 'tenant_user',
      permissions,
    },
    firm: {
      id: firm.id,
      firmCode: firm.firm_code,
      firmName: firm.firm_name,
      agentName: firm.agent_name,
      agencyCode: firm.agency_code,
      branchCode: firm.branch_code,
      divisionName: firm.division_name,
      subscription: latestSub || null,
    },
  };
}

export function getAuthenticatedProfile(auth) {
  const masterDb = getMasterDb();

  if (auth.type === 'super_admin') {
    const admin = masterDb.prepare('SELECT id, full_name, email, status, last_login_at FROM super_admins WHERE id = ?').get(auth.sub);
    if (!admin || admin.status !== 'active') {
      throw unauthorized('Super Admin session is no longer valid');
    }
    const { token } = signToken({
      type: 'super_admin',
      sub: admin.id,
      email: admin.email,
      role: 'super_admin',
    });
    return {
      token,
      user: {
        id: admin.id,
        fullName: admin.full_name,
        email: admin.email,
        role: 'super_admin',
        type: 'super_admin',
        permissions: ['*'],
      },
      firm: null,
    };
  }

  const firm = masterDb.prepare(`
    SELECT id, firm_code, firm_name, agent_name, agency_code, branch_code, division_name, status
    FROM firms
    WHERE id = ?
  `).get(auth.firmId);

  if (!firm || firm.status !== 'active') {
    throw forbidden('Agency firm is inactive or unavailable');
  }

  const latestSub = masterDb.prepare(`
    SELECT s.status, s.end_date, p.code AS plan_code, p.name AS plan_name
    FROM subscriptions s
    JOIN subscription_plans p ON p.id = s.plan_id
    WHERE s.firm_id = ?
    ORDER BY s.id DESC
    LIMIT 1
  `).get(firm.id);

  const tenantDb = getTenantDb(firm.id);
  const user = tenantDb.prepare(`
    SELECT id, full_name, email, phone, role, permissions_json, status
    FROM users
    WHERE id = ?
  `).get(auth.sub);

  if (!user || user.status !== 'active') {
    throw unauthorized('User account is inactive');
  }

  const permissions = resolveUserPermissions(user.role, user.permissions_json);
  const { token } = signToken({
    type: 'tenant_user',
    sub: user.id,
    firmId: firm.id,
    email: user.email,
    role: user.role,
  });

  return {
    token,
    user: {
      id: user.id,
      fullName: user.full_name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      type: 'tenant_user',
      permissions,
    },
    firm: {
      id: firm.id,
      firmCode: firm.firm_code,
      firmName: firm.firm_name,
      agentName: firm.agent_name,
      agencyCode: firm.agency_code,
      branchCode: firm.branch_code,
      divisionName: firm.division_name,
      subscription: latestSub || null,
    },
  };
}

export function changePassword(auth, { currentPassword, newPassword }, ipAddress) {
  if (currentPassword === newPassword) {
    throw badRequest('New password must differ from current password');
  }

  if (auth.type === 'super_admin') {
    const masterDb = getMasterDb();
    const admin = masterDb.prepare('SELECT id, email, password_hash FROM super_admins WHERE id = ?').get(auth.sub);
    if (!admin || !bcrypt.compareSync(currentPassword, admin.password_hash)) {
      throw badRequest('Current password is incorrect');
    }
    const nextHash = bcrypt.hashSync(newPassword, env.BCRYPT_ROUNDS);
    masterDb.prepare("UPDATE super_admins SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").run(nextHash, admin.id);
    logPlatformAudit({
      actorType: 'super_admin',
      actorId: admin.id,
      actorEmail: admin.email,
      action: 'PASSWORD_CHANGED',
      entityType: 'super_admin',
      entityId: admin.id,
      ipAddress,
    });
    return { changed: true };
  }

  const tenantDb = getTenantDb(auth.firmId);
  const user = tenantDb.prepare('SELECT id, email, password_hash FROM users WHERE id = ?').get(auth.sub);
  if (!user || !bcrypt.compareSync(currentPassword, user.password_hash)) {
    throw badRequest('Current password is incorrect');
  }
  const nextHash = bcrypt.hashSync(newPassword, env.BCRYPT_ROUNDS);
  tenantDb.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").run(nextHash, user.id);

  logTenantAudit(tenantDb, {
    userId: user.id,
    userEmail: user.email,
    action: 'PASSWORD_CHANGED',
    entityType: 'user',
    entityId: user.id,
    ipAddress,
  });

  return { changed: true };
}

export function logoutSession(auth, ipAddress) {
  const masterDb = getMasterDb();
  const expiresAt = auth.exp
    ? new Date(auth.exp * 1000).toISOString()
    : new Date(Date.now() + 8 * 3600 * 1000).toISOString();

  masterDb.prepare(`
    INSERT OR IGNORE INTO revoked_tokens (jti, expires_at)
    VALUES (?, ?)
  `).run(auth.jti, expiresAt);

  // Clean up expired revocations opportunistically
  masterDb.prepare("DELETE FROM revoked_tokens WHERE expires_at < datetime('now')").run();

  if (auth.type === 'super_admin') {
    logPlatformAudit({
      actorType: 'super_admin',
      actorId: auth.sub,
      actorEmail: auth.email,
      action: 'SUPER_ADMIN_LOGOUT',
      entityType: 'super_admin',
      entityId: auth.sub,
      ipAddress,
    });
  } else if (auth.firmId) {
    try {
      const tenantDb = getTenantDb(auth.firmId);
      logTenantAudit(tenantDb, {
        userId: auth.sub,
        userEmail: auth.email,
        action: 'USER_LOGOUT',
        entityType: 'user',
        entityId: auth.sub,
        ipAddress,
      });
    } catch {
      // Ignore if firm DB was removed
    }
  }
  return { loggedOut: true };
}
