export const PERMISSIONS = {
  DASHBOARD_READ: 'dashboard:read',
  CUSTOMERS_READ: 'customers:read',
  CUSTOMERS_WRITE: 'customers:write',
  CUSTOMERS_DELETE: 'customers:delete',
  POLICIES_READ: 'policies:read',
  POLICIES_WRITE: 'policies:write',
  POLICIES_ACTIVATE: 'policies:activate',
  COLLECTIONS_READ: 'collections:read',
  COLLECTIONS_WRITE: 'collections:write',
  COLLECTIONS_REMIT: 'collections:remit',
  INCOME_READ: 'income:read',
  INCOME_WRITE: 'income:write',
  EXPENSES_READ: 'expenses:read',
  EXPENSES_WRITE: 'expenses:write',
  COMMISSIONS_READ: 'commissions:read',
  COMMISSIONS_WRITE: 'commissions:write',
  CLAIMS_READ: 'claims:read',
  CLAIMS_WRITE: 'claims:write',
  LOANS_READ: 'loans:read',
  LOANS_WRITE: 'loans:write',
  MATURITY_READ: 'maturity:read',
  MATURITY_WRITE: 'maturity:write',
  NOTIFICATIONS_READ: 'notifications:read',
  NOTIFICATIONS_WRITE: 'notifications:write',
  REPORTS_READ: 'reports:read',
  USERS_READ: 'users:read',
  USERS_WRITE: 'users:write',
  SETTINGS_READ: 'settings:read',
  SETTINGS_WRITE: 'settings:write',
  AUDIT_READ: 'audit:read',
  BACKUPS_MANAGE: 'backups:manage',
};

export const ALL_PERMISSIONS = Object.values(PERMISSIONS);

export const ROLE_DEFAULT_PERMISSIONS = {
  firm_admin: ['*'],
  manager: [
    PERMISSIONS.DASHBOARD_READ,
    PERMISSIONS.CUSTOMERS_READ,
    PERMISSIONS.CUSTOMERS_WRITE,
    PERMISSIONS.CUSTOMERS_DELETE,
    PERMISSIONS.POLICIES_READ,
    PERMISSIONS.POLICIES_WRITE,
    PERMISSIONS.POLICIES_ACTIVATE,
    PERMISSIONS.COLLECTIONS_READ,
    PERMISSIONS.COLLECTIONS_WRITE,
    PERMISSIONS.COLLECTIONS_REMIT,
    PERMISSIONS.COMMISSIONS_READ,
    PERMISSIONS.CLAIMS_READ,
    PERMISSIONS.CLAIMS_WRITE,
    PERMISSIONS.LOANS_READ,
    PERMISSIONS.LOANS_WRITE,
    PERMISSIONS.MATURITY_READ,
    PERMISSIONS.MATURITY_WRITE,
    PERMISSIONS.NOTIFICATIONS_READ,
    PERMISSIONS.NOTIFICATIONS_WRITE,
    PERMISSIONS.REPORTS_READ,
    PERMISSIONS.USERS_READ,
    PERMISSIONS.SETTINGS_READ,
  ],
  staff: [
    PERMISSIONS.DASHBOARD_READ,
    PERMISSIONS.CUSTOMERS_READ,
    PERMISSIONS.CUSTOMERS_WRITE,
    PERMISSIONS.POLICIES_READ,
    PERMISSIONS.POLICIES_WRITE,
    PERMISSIONS.COLLECTIONS_READ,
    PERMISSIONS.COLLECTIONS_WRITE,
    PERMISSIONS.CLAIMS_READ,
    PERMISSIONS.CLAIMS_WRITE,
    PERMISSIONS.LOANS_READ,
    PERMISSIONS.MATURITY_READ,
    PERMISSIONS.NOTIFICATIONS_READ,
    PERMISSIONS.NOTIFICATIONS_WRITE,
    PERMISSIONS.REPORTS_READ,
  ],
  accountant: [
    PERMISSIONS.DASHBOARD_READ,
    PERMISSIONS.CUSTOMERS_READ,
    PERMISSIONS.POLICIES_READ,
    PERMISSIONS.COLLECTIONS_READ,
    PERMISSIONS.COLLECTIONS_REMIT,
    PERMISSIONS.INCOME_READ,
    PERMISSIONS.INCOME_WRITE,
    PERMISSIONS.EXPENSES_READ,
    PERMISSIONS.EXPENSES_WRITE,
    PERMISSIONS.COMMISSIONS_READ,
    PERMISSIONS.COMMISSIONS_WRITE,
    PERMISSIONS.LOANS_READ,
    PERMISSIONS.LOANS_WRITE,
    PERMISSIONS.MATURITY_READ,
    PERMISSIONS.REPORTS_READ,
    PERMISSIONS.AUDIT_READ,
  ],
  viewer: [
    PERMISSIONS.DASHBOARD_READ,
    PERMISSIONS.CUSTOMERS_READ,
    PERMISSIONS.POLICIES_READ,
    PERMISSIONS.COLLECTIONS_READ,
    PERMISSIONS.INCOME_READ,
    PERMISSIONS.EXPENSES_READ,
    PERMISSIONS.COMMISSIONS_READ,
    PERMISSIONS.CLAIMS_READ,
    PERMISSIONS.LOANS_READ,
    PERMISSIONS.MATURITY_READ,
    PERMISSIONS.NOTIFICATIONS_READ,
    PERMISSIONS.REPORTS_READ,
  ],
};

export function resolveUserPermissions(role, customPermissionsJson) {
  if (role === 'firm_admin') {
    return ['*'];
  }
  let custom = [];
  if (customPermissionsJson) {
    try {
      const parsed = typeof customPermissionsJson === 'string'
        ? JSON.parse(customPermissionsJson)
        : customPermissionsJson;
      if (Array.isArray(parsed) && parsed.length > 0) {
        custom = parsed.filter((p) => typeof p === 'string' && ALL_PERMISSIONS.includes(p));
      }
    } catch {
      custom = [];
    }
  }
  if (custom.length > 0) {
    return Array.from(new Set([PERMISSIONS.DASHBOARD_READ, ...custom]));
  }
  return ROLE_DEFAULT_PERMISSIONS[role] || [PERMISSIONS.DASHBOARD_READ];
}

export function hasPermission(userPermissions, requiredPermission) {
  if (!Array.isArray(userPermissions)) return false;
  if (userPermissions.includes('*')) return true;
  return userPermissions.includes(requiredPermission);
}
