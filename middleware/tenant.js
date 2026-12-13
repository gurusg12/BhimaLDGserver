import { getMasterDb, getTenantDb } from '../config/database.js';
import { forbidden, unauthorized } from '../utils/errors.js';
import { resolveUserPermissions } from '../utils/permissions.js';

/**
 * Strict multi-tenant isolation middleware.
 * Resolves the tenant firm and its isolated SQLite database EXCLUSIVELY
 * from the verified JWT (`req.auth.firmId`). Never reads tenant IDs from
 * URL parameters, query parameters, request body, or headers.
 */
export function resolveTenant(req, _res, next) {
  try {
    if (!req.auth || req.auth.type !== 'tenant_user' || !req.auth.firmId) {
      return next(unauthorized('Firm authentication is required for this resource'));
    }

    const firmId = Number(req.auth.firmId);
    const masterDb = getMasterDb();

    const firm = masterDb.prepare(`
      SELECT id, firm_code, firm_name, agent_name, agency_code, branch_code, division_name,
             email, phone, address, city, state, pincode, pan_number, gst_number,
             db_filename, status, status_reason
      FROM firms
      WHERE id = ?
    `).get(firmId);

    if (!firm) {
      return next(unauthorized('Associated agency firm not found'));
    }

    if (firm.status !== 'active') {
      const reason = firm.status_reason ? ` (${firm.status_reason})` : '';
      return next(forbidden(`Agency account is ${firm.status}${reason}. Contact platform support.`));
    }

    const latestSubscription = masterDb.prepare(`
      SELECT s.id, s.status, s.start_date, s.end_date, p.code AS plan_code, p.name AS plan_name,
             p.max_users, p.max_customers, p.max_policies
      FROM subscriptions s
      JOIN subscription_plans p ON p.id = s.plan_id
      WHERE s.firm_id = ?
      ORDER BY s.id DESC
      LIMIT 1
    `).get(firm.id);

    if (latestSubscription && ['cancelled', 'expired'].includes(latestSubscription.status)) {
      return next(forbidden(`Agency subscription is ${latestSubscription.status}. Please renew to continue.`));
    }

    const tenantDb = getTenantDb(firm.id);
    const user = tenantDb.prepare(`
      SELECT id, full_name, email, phone, role, permissions_json, status
      FROM users
      WHERE id = ?
    `).get(req.auth.sub);

    if (!user) {
      return next(unauthorized('User account not found in agency database'));
    }
    if (user.status !== 'active') {
      return next(forbidden(`User account is ${user.status}. Contact your firm administrator.`));
    }

    const permissions = resolveUserPermissions(user.role, user.permissions_json);

    req.tenant = {
      firmId: firm.id,
      firm,
      subscription: latestSubscription || null,
      db: tenantDb,
      user,
      permissions,
    };

    return next();
  } catch (err) {
    return next(err);
  }
}
