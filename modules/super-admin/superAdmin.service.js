import fs from 'fs';
import bcrypt from 'bcryptjs';
import { env } from '../../config/env.js';
import {
  getMasterDb,
  getTenantDb,
  getTenantDbPath,
  getTenantFilename,
  initializeTenantDatabase,
  checkDatabaseIntegrity,
} from '../../config/database.js';
import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { addMonthsToIsoDate, addYearsToIsoDate, todayIsoDate } from '../../utils/money.js';
import { logPlatformAudit } from '../../services/auditService.js';
import * as backupService from '../../services/backupService.js';

export function getSuperAdminDashboard() {
  const masterDb = getMasterDb();

  const firmStats = masterDb.prepare(`
    SELECT
      COUNT(*) AS totalFirms,
      SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS activeFirms,
      SUM(CASE WHEN status = 'suspended' THEN 1 ELSE 0 END) AS suspendedFirms,
      SUM(CASE WHEN status = 'inactive' THEN 1 ELSE 0 END) AS inactiveFirms,
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pendingFirms
    FROM firms
  `).get();

  const subStats = masterDb.prepare(`
    SELECT
      COUNT(*) AS activeSubscriptions,
      COALESCE(SUM(s.amount_paise), 0) AS activeSubscriptionValuePaise
    FROM subscriptions s
    WHERE s.id IN (SELECT MAX(id) FROM subscriptions GROUP BY firm_id)
      AND s.status IN ('active', 'trial')
  `).get();

  const recentFirms = masterDb.prepare(`
    SELECT f.id, f.firm_code, f.firm_name, f.agent_name, f.email, f.city, f.status, f.created_at,
           p.name AS plan_name, s.status AS subscription_status, s.end_date AS subscription_end_date
    FROM firms f
    LEFT JOIN subscriptions s ON s.id = (SELECT MAX(id) FROM subscriptions WHERE firm_id = f.id)
    LEFT JOIN subscription_plans p ON p.id = s.plan_id
    ORDER BY f.id DESC
    LIMIT 8
  `).all();

  const recentLogs = masterDb.prepare(`
    SELECT id, actor_type, actor_email, action, entity_type, entity_id, details_json, created_at
    FROM platform_audit_logs
    ORDER BY id DESC
    LIMIT 12
  `).all();

  const integrity = checkDatabaseIntegrity(masterDb);

  return {
    summary: {
      totalFirms: firmStats.totalFirms || 0,
      activeFirms: firmStats.activeFirms || 0,
      suspendedFirms: firmStats.suspendedFirms || 0,
      inactiveFirms: firmStats.inactiveFirms || 0,
      pendingFirms: firmStats.pendingFirms || 0,
      activeSubscriptions: subStats.activeSubscriptions || 0,
      activeSubscriptionValuePaise: subStats.activeSubscriptionValuePaise || 0,
    },
    recentFirms,
    recentLogs,
    health: {
      masterIntegrity: integrity.ok ? 'ok' : 'error',
      backupCount: backupService.listBackups().length,
    },
  };
}

export function listFirms({ search = '', status = '', page = 1, limit = 20 }) {
  const masterDb = getMasterDb();
  const conditions = [];
  const params = [];

  if (search) {
    conditions.push('(f.firm_code LIKE ? OR f.firm_name LIKE ? OR f.agent_name LIKE ? OR f.email LIKE ? OR f.city LIKE ?)');
    const q = `%${search.trim()}%`;
    params.push(q, q, q, q, q);
  }
  if (status) {
    conditions.push('f.status = ?');
    params.push(status);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const offset = (page - 1) * limit;

  const total = masterDb.prepare(`SELECT COUNT(*) AS cnt FROM firms f ${whereClause}`).get(...params).cnt;
  const rows = masterDb.prepare(`
    SELECT f.*,
           s.id AS subscription_id, s.status AS subscription_status, s.start_date AS subscription_start,
           s.end_date AS subscription_end, s.amount_paise AS subscription_amount_paise,
           p.id AS plan_id, p.code AS plan_code, p.name AS plan_name
    FROM firms f
    LEFT JOIN subscriptions s ON s.id = (SELECT MAX(id) FROM subscriptions WHERE firm_id = f.id)
    LEFT JOIN subscription_plans p ON p.id = s.plan_id
    ${whereClause}
    ORDER BY f.id DESC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset);

  return { items: rows, total };
}

export function registerFirm(data, superAdmin, ipAddress) {
  const masterDb = getMasterDb();
  const firmCode = data.firmCode.trim().toUpperCase();
  const firmEmail = data.email.trim().toLowerCase();
  const adminEmail = data.adminEmail.trim().toLowerCase();

  const existingCode = masterDb.prepare('SELECT id FROM firms WHERE UPPER(firm_code) = ?').get(firmCode);
  if (existingCode) throw conflict(`Firm code ${firmCode} is already registered`);

  const existingEmail = masterDb.prepare('SELECT id FROM firms WHERE email = ?').get(firmEmail);
  if (existingEmail) throw conflict('A firm with this email already exists');

  const plan = masterDb.prepare('SELECT * FROM subscription_plans WHERE id = ?').get(data.planId || 1);
  if (!plan) throw badRequest('Selected subscription plan does not exist');

  const today = todayIsoDate();
  const endDate = addMonthsToIsoDate(today, data.subscriptionMonths || 12);

  let createdFirmId = null;

  const insertMaster = masterDb.transaction(() => {
    const tempDbName = `pending_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.sqlite`;
    const info = masterDb.prepare(`
      INSERT INTO firms (
        firm_code, firm_name, agent_name, agency_code, branch_code, division_name,
        email, phone, address, city, state, pincode, pan_number, gst_number,
        db_filename, status, created_by_super_admin_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
    `).run(
      firmCode,
      data.firmName.trim(),
      data.agentName.trim(),
      data.agencyCode || '',
      data.branchCode || '',
      data.divisionName || '',
      firmEmail,
      data.phone || '',
      data.address || '',
      data.city || '',
      data.state || '',
      data.pincode || '',
      data.panNumber || '',
      data.gstNumber || '',
      tempDbName,
      superAdmin?.id || null
    );

    createdFirmId = Number(info.lastInsertRowid);
    const dbFilename = getTenantFilename(createdFirmId);
    masterDb.prepare('UPDATE firms SET db_filename = ? WHERE id = ?').run(dbFilename, createdFirmId);

    masterDb.prepare(`
      INSERT INTO subscriptions (firm_id, plan_id, status, start_date, end_date, amount_paise, auto_renew, notes)
      VALUES (?, ?, 'active', ?, ?, ?, 1, 'Initial agency subscription')
    `).run(createdFirmId, plan.id, today, endDate, plan.price_paise);

    return masterDb.prepare('SELECT * FROM firms WHERE id = ?').get(createdFirmId);
  });

  const firm = insertMaster();

  // Provision isolated SQLite database for this firm and create firm_admin user
  let adminUser = null;
  try {
    const tenantDb = initializeTenantDatabase(firm.id, {
      firm_name: firm.firm_name,
      agency_code: firm.agency_code,
      branch_code: firm.branch_code,
      receipt_prefix: `${firm.firm_code}-RCP`,
    });

    const passwordHash = bcrypt.hashSync(data.adminPassword, env.BCRYPT_ROUNDS);
    const uInfo = tenantDb.prepare(`
      INSERT INTO users (full_name, email, phone, password_hash, role, permissions_json, status)
      VALUES (?, ?, ?, ?, 'firm_admin', '["*"]', 'active')
    `).run(data.adminName.trim(), adminEmail, data.phone || '', passwordHash);

    adminUser = tenantDb.prepare('SELECT id, full_name, email, role, status FROM users WHERE id = ?').get(uInfo.lastInsertRowid);
  } catch (err) {
    // Rollback master record and remove partial SQLite file if tenant setup fails
    masterDb.prepare('DELETE FROM firms WHERE id = ?').run(firm.id);
    const dbPath = getTenantDbPath(firm.id);
    if (fs.existsSync(dbPath)) {
      fs.rmSync(dbPath, { force: true });
    }
    throw err;
  }

  logPlatformAudit({
    actorType: 'super_admin',
    actorId: superAdmin?.id || null,
    actorEmail: superAdmin?.email || '',
    action: 'FIRM_REGISTERED',
    entityType: 'firm',
    entityId: firm.id,
    details: { firmCode: firm.firm_code, firmName: firm.firm_name, planCode: plan.code },
    ipAddress,
  });

  return { firm, adminUser };
}

export function getFirmDetails(firmId) {
  const masterDb = getMasterDb();
  const firm = masterDb.prepare('SELECT * FROM firms WHERE id = ?').get(firmId);
  if (!firm) throw notFound('Firm not found');

  const subscriptions = masterDb.prepare(`
    SELECT s.*, p.code AS plan_code, p.name AS plan_name, p.billing_cycle
    FROM subscriptions s
    JOIN subscription_plans p ON p.id = s.plan_id
    WHERE s.firm_id = ?
    ORDER BY s.id DESC
  `).all(firm.id);

  let usage = { users: 0, customers: 0, policies: 0, collections: 0, dbIntegrity: 'missing' };
  try {
    const tenantDb = getTenantDb(firm.id);
    usage = {
      users: tenantDb.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt,
      customers: tenantDb.prepare('SELECT COUNT(*) AS cnt FROM customers').get().cnt,
      policies: tenantDb.prepare('SELECT COUNT(*) AS cnt FROM policies').get().cnt,
      collections: tenantDb.prepare("SELECT COUNT(*) AS cnt FROM collections WHERE status = 'posted'").get().cnt,
      dbIntegrity: checkDatabaseIntegrity(tenantDb).ok ? 'ok' : 'error',
    };
  } catch {
    // Keep missing status if DB not present
  }

  return { firm, subscriptions, usage };
}

export function updateFirm(firmId, data, superAdmin, ipAddress) {
  const masterDb = getMasterDb();
  const firm = masterDb.prepare('SELECT * FROM firms WHERE id = ?').get(firmId);
  if (!firm) throw notFound('Firm not found');

  const fieldMap = {
    firmName: 'firm_name',
    agentName: 'agent_name',
    agencyCode: 'agency_code',
    branchCode: 'branch_code',
    divisionName: 'division_name',
    phone: 'phone',
    address: 'address',
    city: 'city',
    state: 'state',
    pincode: 'pincode',
    panNumber: 'pan_number',
    gstNumber: 'gst_number',
  };

  const updates = [];
  const params = [];
  for (const [key, column] of Object.entries(fieldMap)) {
    if (data[key] !== undefined) {
      updates.push(`${column} = ?`);
      params.push(data[key]);
    }
  }

  if (updates.length === 0) return firm;
  updates.push("updated_at = datetime('now')");
  params.push(firm.id);

  masterDb.prepare(`UPDATE firms SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  const updated = masterDb.prepare('SELECT * FROM firms WHERE id = ?').get(firm.id);

  logPlatformAudit({
    actorType: 'super_admin',
    actorId: superAdmin.id,
    actorEmail: superAdmin.email,
    action: 'FIRM_UPDATED',
    entityType: 'firm',
    entityId: firm.id,
    details: { updatedFields: Object.keys(data) },
    ipAddress,
  });

  return updated;
}

export function updateFirmStatus(firmId, { status, reason }, superAdmin, ipAddress) {
  const masterDb = getMasterDb();
  const firm = masterDb.prepare('SELECT * FROM firms WHERE id = ?').get(firmId);
  if (!firm) throw notFound('Firm not found');

  masterDb.prepare(`
    UPDATE firms
    SET status = ?, status_reason = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(status, reason || '', firm.id);

  logPlatformAudit({
    actorType: 'super_admin',
    actorId: superAdmin.id,
    actorEmail: superAdmin.email,
    action: `FIRM_STATUS_${status.toUpperCase()}`,
    entityType: 'firm',
    entityId: firm.id,
    details: { previousStatus: firm.status, newStatus: status, reason },
    ipAddress,
  });

  return masterDb.prepare('SELECT * FROM firms WHERE id = ?').get(firm.id);
}

export function listPlans() {
  const masterDb = getMasterDb();
  return masterDb.prepare('SELECT * FROM subscription_plans ORDER BY price_paise ASC').all();
}

export function assignSubscription(firmId, data, superAdmin, ipAddress) {
  const masterDb = getMasterDb();
  const firm = masterDb.prepare('SELECT id, firm_code FROM firms WHERE id = ?').get(firmId);
  if (!firm) throw notFound('Firm not found');

  const plan = masterDb.prepare('SELECT * FROM subscription_plans WHERE id = ?').get(data.planId);
  if (!plan) throw badRequest('Subscription plan not found');

  const amountPaise = data.amountPaise !== undefined ? data.amountPaise : plan.price_paise;
  const info = masterDb.prepare(`
    INSERT INTO subscriptions (firm_id, plan_id, status, start_date, end_date, amount_paise, auto_renew, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    firm.id,
    plan.id,
    data.status,
    data.startDate,
    data.endDate,
    amountPaise,
    data.autoRenew ? 1 : 0,
    data.notes || ''
  );

  logPlatformAudit({
    actorType: 'super_admin',
    actorId: superAdmin.id,
    actorEmail: superAdmin.email,
    action: 'SUBSCRIPTION_UPDATED',
    entityType: 'subscription',
    entityId: info.lastInsertRowid,
    details: { firmId: firm.id, planCode: plan.code, status: data.status, endDate: data.endDate },
    ipAddress,
  });

  return masterDb.prepare(`
    SELECT s.*, p.code AS plan_code, p.name AS plan_name
    FROM subscriptions s
    JOIN subscription_plans p ON p.id = s.plan_id
    WHERE s.id = ?
  `).get(info.lastInsertRowid);
}

export function listPlatformAuditLogs({ page = 1, limit = 30, action = '' }) {
  const masterDb = getMasterDb();
  const where = action ? 'WHERE action LIKE ?' : '';
  const params = action ? [`%${action.trim()}%`] : [];
  const offset = (page - 1) * limit;

  const total = masterDb.prepare(`SELECT COUNT(*) AS cnt FROM platform_audit_logs ${where}`).get(...params).cnt;
  const items = masterDb.prepare(`
    SELECT * FROM platform_audit_logs
    ${where}
    ORDER BY id DESC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset);

  return { items, total };
}

/**
 * Optional realistic sample portfolio provisioning when the user explicitly opts in
 * during first-run setup (real database rows in firm_<id>.sqlite).
 */
export function provisionSampleAgencyData(firmId, adminUserId) {
  const db = getTenantDb(firmId);
  const today = todayIsoDate();

  const tx = db.transaction(() => {
    const customers = [
      ['CUST-0001', 'Ananya Deshmukh', 'Suresh Deshmukh', '1986-04-14', 'female', '9820112233', 'ananya.d@example.in', '14 Linking Road, Bandra West', 'Mumbai', 'Maharashtra', '400050', 'ABCDE1234F', '7821', 'Chartered Accountant', 180000000, 'verified'],
      ['CUST-0002', 'Vikramaditya Joshi', 'Prakash Joshi', '1979-11-02', 'male', '9819223344', 'vikram.j@example.in', '22 Koregaon Park Lane 5', 'Pune', 'Maharashtra', '411001', 'BCDEF2345G', '4419', 'Manufacturing Director', 240000000, 'verified'],
      ['CUST-0003', 'Meenakshi Iyer', 'Raghavan Iyer', '1991-08-23', 'female', '9845334455', 'meenakshi.i@example.in', '88 Indiranagar 100ft Rd', 'Bengaluru', 'Karnataka', '560038', 'CDEFG3456H', '9052', 'Senior Architect', 150000000, 'verified'],
      ['CUST-0004', 'Harshvardhan Patel', 'Kishore Patel', '1974-02-19', 'male', '9825445566', 'harsh.p@example.in', '19 SG Highway, Bodakdev', 'Ahmedabad', 'Gujarat', '380054', 'DEFGH4567J', '1138', 'Textile Exporter', 320000000, 'pending'],
    ];

    const insertCust = db.prepare(`
      INSERT INTO customers (
        customer_code, full_name, father_or_spouse_name, dob, gender, phone, email,
        address, city, state, pincode, pan_number, aadhaar_last4, occupation,
        annual_income_paise, kyc_status, status, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
    `);

    const custIds = customers.map((c) => Number(insertCust.run(...c, adminUserId).lastInsertRowid));

    const commDate1 = addYearsToIsoDate(today, -2);
    const commDate2 = addYearsToIsoDate(today, -1);
    const commDate3 = addMonthsToIsoDate(today, -6);

    const policies = [
      [custIds[0], '904512380', '914', 'LIC New Endowment Plan', 'Endowment', 100000000, 4800000, 108000, 4908000, 'yearly', commDate1, commDate1, addMonthsToIsoDate(today, 1), addMonthsToIsoDate(today, -11), 20, 20, addYearsToIsoDate(commDate1, 20), 'Rohan Deshmukh', 'Spouse', '91B', 2500, 500, 'active'],
      [custIds[1], '904518912', '936', 'LIC Jeevan Labh', 'Endowment', 250000000, 11800000, 265500, 12065500, 'yearly', commDate2, commDate2, addMonthsToIsoDate(today, -1), commDate2, 16, 10, addYearsToIsoDate(commDate2, 16), 'Kavita Joshi', 'Spouse', '91B', 2500, 500, 'active'],
      [custIds[2], '904521045', '945', 'LIC Jeevan Umang', 'Whole Life', 150000000, 6200000, 279000, 6479000, 'half_yearly', commDate3, commDate3, today, commDate3, 25, 15, addYearsToIsoDate(commDate3, 25), 'Karthik Iyer', 'Spouse', '91B', 2500, 750, 'active'],
      [custIds[3], '904529901', '920', 'LIC New Money Back 20Y', 'Money Back', 80000000, 4100000, 184500, 4284500, 'yearly', today, today, today, '', 20, 15, addYearsToIsoDate(today, 20), 'Nidhi Patel', 'Daughter', '91B', 2500, 500, 'draft'],
    ];

    const insertPol = db.prepare(`
      INSERT INTO policies (
        customer_id, policy_number, plan_number, plan_name, plan_type, sum_assured_paise,
        premium_amount_paise, gst_paise, total_premium_paise, premium_mode, commencement_date,
        risk_date, next_due_date, last_paid_date, policy_term_years, premium_paying_term_years,
        maturity_date, nominee_name, nominee_relation, branch_code, first_year_commission_bps,
        renewal_commission_bps, status, activated_at, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'active' THEN datetime('now') ELSE NULL END, ?)
    `);

    const polIds = policies.map((p) => Number(insertPol.run(...p, p[22], adminUserId).lastInsertRowid));

    // Sample collection + commission + agency income & expense
    const col1 = db.prepare(`
      INSERT INTO collections (
        receipt_number, customer_id, policy_id, due_date, collection_date,
        premium_paise, late_fee_paise, gst_paise, total_amount_paise,
        payment_mode, payment_reference, remittance_status, remitted_date,
        remittance_reference, is_first_year, status, collected_by
      ) VALUES ('LIC001-RCP-0001', ?, ?, ?, ?, 4800000, 0, 108000, 4908000, 'upi', 'UTR88920112', 'remitted', ?, 'LIC-BR91-442', 0, 'posted', ?)
    `).run(custIds[0], polIds[0], commDate1, today, today, adminUserId);

    const comm1 = db.prepare(`
      INSERT INTO commissions (
        policy_id, collection_id, commission_type, rate_bps, basis_amount_paise,
        expected_amount_paise, received_amount_paise, pending_amount_paise,
        status, expected_date, received_date, statement_reference, created_by
      ) VALUES (?, ?, 'renewal', 500, 4800000, 240000, 240000, 0, 'received', ?, ?, 'LIC-COMM-2026-12', ?)
    `).run(polIds[0], col1.lastInsertRowid, today, today, adminUserId);

    db.prepare(`
      INSERT INTO income (reference_code, category, title, amount_paise, income_date, payment_mode, linked_commission_id, notes, created_by)
      VALUES ('INC-0001', 'LIC Commission', 'Renewal commission settlement - Policy 904512380', 240000, ?, 'neft', ?, 'Credited from LIC commission bill', ?)
    `).run(today, comm1.lastInsertRowid, adminUserId);

    db.prepare(`
      INSERT INTO expenses (reference_code, category, title, vendor_name, amount_paise, expense_date, payment_mode, receipt_ref, notes, created_by)
      VALUES ('EXP-0001', 'Office Rent', 'Monthly agency office rent', 'Chambers Realty LLP', 1200000, ?, 'neft', 'RENT-12', 'December office lease', ?)
    `).run(today, adminUserId);

    db.prepare(`
      INSERT INTO maturity_records (policy_id, customer_id, maturity_date, expected_sum_paise, estimated_bonus_paise, total_expected_paise, status, updated_by)
      VALUES (?, ?, ?, 100000000, 42000000, 142000000, 'upcoming', ?)
    `).run(polIds[0], custIds[0], addYearsToIsoDate(commDate1, 20), adminUserId);
  });

  tx();
}
