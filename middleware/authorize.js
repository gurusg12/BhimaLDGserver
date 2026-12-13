import { getMasterDb } from '../config/database.js';
import { forbidden, unauthorized } from '../utils/errors.js';
import { hasPermission } from '../utils/permissions.js';

export function requireSuperAdmin(req, _res, next) {
  if (!req.auth) {
    return next(unauthorized('Authentication required'));
  }
  if (req.auth.type !== 'super_admin') {
    return next(forbidden('Super Admin privileges required'));
  }
  const masterDb = getMasterDb();
  const admin = masterDb.prepare('SELECT id, full_name, email, status FROM super_admins WHERE id = ?').get(req.auth.sub);
  if (!admin || admin.status !== 'active') {
    return next(unauthorized('Super Admin account is inactive or unavailable'));
  }
  req.superAdmin = admin;
  return next();
}

export function requirePermission(permission) {
  return (req, _res, next) => {
    if (!req.tenant || !req.tenant.user) {
      return next(unauthorized('Tenant session required'));
    }
    if (!hasPermission(req.tenant.permissions, permission)) {
      return next(forbidden(`Missing required permission: ${permission}`));
    }
    return next();
  };
}

export function requireFirmRoles(...roles) {
  return (req, _res, next) => {
    if (!req.tenant || !req.tenant.user) {
      return next(unauthorized('Tenant session required'));
    }
    if (!roles.includes(req.tenant.user.role)) {
      return next(forbidden('Your role does not permit this operation'));
    }
    return next();
  };
}
