import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import { env } from './env.js';

const MASTER_SCHEMA_PATH = path.resolve(env.SERVER_ROOT, 'database/master/schema.sql');
const TENANT_SCHEMA_PATH = path.resolve(env.SERVER_ROOT, 'database/tenants/schema.sql');

const MASTER_DB_FILENAME = 'master.sqlite';
const TENANT_FILENAME_PATTERN = /^firm_[1-9]\d*\.sqlite$/;

let masterDbInstance = null;
const tenantDbPool = new Map();
const MAX_TENANT_POOL_SIZE = 50;

function ensureDirectories() {
  fs.mkdirSync(env.DATA_DIR, { recursive: true });
  fs.mkdirSync(env.BACKUP_DIR, { recursive: true });
}

function applyPragmas(db) {
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('temp_store = MEMORY');
}

function assertSafePath(dir, filename) {
  const resolvedDir = path.resolve(dir);
  const resolved = path.resolve(resolvedDir, filename);
  if (!resolved.startsWith(resolvedDir + path.sep)) {
    throw new Error('Unsafe database path resolution blocked');
  }
  return resolved;
}

export function getTenantFilename(firmId) {
  const numericId = Number(firmId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw new Error('Invalid firm identifier for tenant database');
  }
  const filename = `firm_${numericId}.sqlite`;
  if (!TENANT_FILENAME_PATTERN.test(filename)) {
    throw new Error('Invalid tenant database filename');
  }
  return filename;
}

export function getMasterDbPath() {
  return assertSafePath(env.DATA_DIR, MASTER_DB_FILENAME);
}

export function getTenantDbPath(firmId) {
  const filename = getTenantFilename(firmId);
  return assertSafePath(env.DATA_DIR, filename);
}

function runSchemaAndMigrations(db, schemaPath, migrations) {
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  db.exec(schemaSql);

  const existing = db.prepare('SELECT version FROM schema_migrations').all();
  const appliedVersions = new Set(existing.map((r) => r.version));

  const insertMigration = db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)');
  for (const migration of migrations) {
    if (!appliedVersions.has(migration.version)) {
      const tx = db.transaction(() => {
        if (migration.sql) {
          db.exec(migration.sql);
        }
        insertMigration.run(migration.version, migration.name);
      });
      tx();
    }
  }
}

const MASTER_MIGRATIONS = [
  { version: 1, name: 'initial_master_schema', sql: '' },
];

const TENANT_MIGRATIONS = [
  { version: 1, name: 'initial_tenant_schema', sql: '' },
];

const DEFAULT_PLANS = [
  {
    code: 'STARTER',
    name: 'Starter Agency',
    description: 'For independent LIC agents managing up to 500 policyholders.',
    price_paise: 99900,
    billing_cycle: 'monthly',
    max_users: 3,
    max_customers: 500,
    max_policies: 1500,
    features_json: JSON.stringify(['Policy Ledger', 'Premium Receipts', 'Commission Tracking', 'Due Reminders']),
  },
  {
    code: 'PROFESSIONAL',
    name: 'Professional Agency',
    description: 'For MDRT & growing LIC offices with staff accounting and claims tracking.',
    price_paise: 249900,
    billing_cycle: 'monthly',
    max_users: 10,
    max_customers: 3000,
    max_policies: 10000,
    features_json: JSON.stringify(['Everything in Starter', 'Agency Accounting', 'Claims & Policy Loans', 'Maturity Desk', 'Automated Backups']),
  },
  {
    code: 'ENTERPRISE',
    name: 'Enterprise Development Office',
    description: 'For multi-staff LIC agencies requiring unlimited scale and custom workflows.',
    price_paise: 499900,
    billing_cycle: 'monthly',
    max_users: 50,
    max_customers: 25000,
    max_policies: 100000,
    features_json: JSON.stringify(['Everything in Professional', 'Multi-Role Staff Access', 'Full Audit Logs', 'Priority Support']),
  },
];

function seedDefaultSubscriptionPlans(db) {
  const count = db.prepare('SELECT COUNT(*) AS cnt FROM subscription_plans').get().cnt;
  if (count > 0) return;

  const insert = db.prepare(`
    INSERT INTO subscription_plans
      (code, name, description, price_paise, billing_cycle, max_users, max_customers, max_policies, features_json, is_active)
    VALUES
      (@code, @name, @description, @price_paise, @billing_cycle, @max_users, @max_customers, @max_policies, @features_json, 1)
  `);
  const tx = db.transaction((plans) => {
    for (const plan of plans) {
      insert.run(plan);
    }
  });
  tx(DEFAULT_PLANS);
}

function bootstrapEnvSuperAdmin(db) {
  if (!env.SUPER_ADMIN_EMAIL || !env.SUPER_ADMIN_PASSWORD) {
    return;
  }
  const existing = db.prepare('SELECT id FROM super_admins WHERE email = ?').get(env.SUPER_ADMIN_EMAIL);
  if (existing) {
    return;
  }
  const passwordHash = bcrypt.hashSync(env.SUPER_ADMIN_PASSWORD, env.BCRYPT_ROUNDS);
  db.prepare(`
    INSERT INTO super_admins (full_name, email, password_hash, status)
    VALUES (?, ?, ?, 'active')
  `).run(env.SUPER_ADMIN_NAME, env.SUPER_ADMIN_EMAIL, passwordHash);
}

export function initMasterDatabase() {
  ensureDirectories();
  const dbPath = getMasterDbPath();
  if (masterDbInstance && masterDbInstance.open) {
    return masterDbInstance;
  }
  const db = new Database(dbPath);
  applyPragmas(db);
  runSchemaAndMigrations(db, MASTER_SCHEMA_PATH, MASTER_MIGRATIONS);
  seedDefaultSubscriptionPlans(db);
  bootstrapEnvSuperAdmin(db);
  masterDbInstance = db;
  return masterDbInstance;
}

export function getMasterDb() {
  if (!masterDbInstance || !masterDbInstance.open) {
    return initMasterDatabase();
  }
  return masterDbInstance;
}

export function initializeTenantDatabase(firmId, defaultSettings = {}) {
  ensureDirectories();
  const dbPath = getTenantDbPath(firmId);
  const db = new Database(dbPath);
  applyPragmas(db);
  runSchemaAndMigrations(db, TENANT_SCHEMA_PATH, TENANT_MIGRATIONS);

  const defaults = {
    receipt_prefix: 'RCP',
    default_gst_bps: 450,
    default_first_year_commission_bps: 2500,
    default_renewal_commission_bps: 500,
    default_loan_interest_bps: 950,
    grace_period_days: 30,
    reminder_days_before_due: 7,
    maturity_alert_days: 90,
    financial_year_start_month: 4,
    currency: 'INR',
    ...defaultSettings,
  };

  const upsertSetting = db.prepare(`
    INSERT OR IGNORE INTO settings (key, value_json)
    VALUES (?, ?)
  `);
  const tx = db.transaction(() => {
    for (const [k, v] of Object.entries(defaults)) {
      upsertSetting.run(k, JSON.stringify(v));
    }
  });
  tx();

  if (tenantDbPool.has(firmId)) {
    const old = tenantDbPool.get(firmId);
    if (old && old !== db && old.open) old.close();
  }
  tenantDbPool.set(firmId, db);
  return db;
}

export function getTenantDb(firmId) {
  const numericId = Number(firmId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw new Error('Invalid tenant identifier');
  }

  const cached = tenantDbPool.get(numericId);
  if (cached && cached.open) {
    // Refresh LRU order
    tenantDbPool.delete(numericId);
    tenantDbPool.set(numericId, cached);
    return cached;
  }

  const dbPath = getTenantDbPath(numericId);
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Tenant database not initialized for firm ${numericId}`);
  }

  if (tenantDbPool.size >= MAX_TENANT_POOL_SIZE) {
    const oldestKey = tenantDbPool.keys().next().value;
    const oldestDb = tenantDbPool.get(oldestKey);
    if (oldestDb && oldestDb.open) oldestDb.close();
    tenantDbPool.delete(oldestKey);
  }

  const db = new Database(dbPath);
  applyPragmas(db);
  tenantDbPool.set(numericId, db);
  return db;
}

export function closeTenantDb(firmId) {
  const numericId = Number(firmId);
  const db = tenantDbPool.get(numericId);
  if (db && db.open) {
    db.close();
  }
  tenantDbPool.delete(numericId);
}

export function closeAllDatabases() {
  for (const [, db] of tenantDbPool.entries()) {
    if (db && db.open) db.close();
  }
  tenantDbPool.clear();
  if (masterDbInstance && masterDbInstance.open) {
    masterDbInstance.close();
  }
  masterDbInstance = null;
}

export function checkDatabaseIntegrity(db) {
  const result = db.pragma('integrity_check');
  const first = Array.isArray(result) ? result[0] : result;
  const ok = first && (first.integrity_check === 'ok' || Object.values(first)[0] === 'ok');
  return { ok, detail: first };
}
