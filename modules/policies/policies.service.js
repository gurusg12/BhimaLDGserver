import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { addMonthsToIsoDate, addYearsToIsoDate, getModeIntervalMonths } from '../../utils/money.js';
import { logTenantAudit } from '../../services/auditService.js';
import * as repo from './policies.repository.js';

function getFirmSettingsMap(db) {
  const rows = db.prepare('SELECT key, value_json FROM settings').all();
  const map = {};
  for (const r of rows) {
    try {
      map[r.key] = JSON.parse(r.value_json);
    } catch {
      map[r.key] = r.value_json;
    }
  }
  return map;
}

export function listPolicies(db, query) {
  return repo.findPolicies(db, query);
}

export function getPolicyDetail(db, id) {
  const policy = repo.findPolicyById(db, id);
  if (!policy) throw notFound('Policy not found');
  const relations = repo.getPolicyDetailRelations(db, id);
  return { policy, ...relations };
}

export function createPolicy(tenant, data, ipAddress) {
  const { db, user, subscription } = tenant;

  if (subscription && subscription.max_policies) {
    const count = db.prepare('SELECT COUNT(*) AS cnt FROM policies').get().cnt;
    if (count >= subscription.max_policies) {
      throw badRequest(`Subscription policy limit reached (${subscription.max_policies})`);
    }
  }

  const customer = db.prepare('SELECT id, full_name FROM customers WHERE id = ?').get(data.customerId);
  if (!customer) throw badRequest('Referenced customer does not exist');

  const existingNum = db.prepare('SELECT id FROM policies WHERE policy_number = ?').get(data.policyNumber.trim());
  if (existingNum) throw conflict(`Policy number ${data.policyNumber} already exists`);

  const settings = getFirmSettingsMap(db);
  const firstYearBps = data.firstYearCommissionBps ?? Number(settings.default_first_year_commission_bps ?? 2500);
  const renewalBps = data.renewalCommissionBps ?? Number(settings.default_renewal_commission_bps ?? 500);
  const totalPremiumPaise = data.premiumAmountPaise + (data.gstPaise || 0);
  const riskDate = data.riskDate || data.commencementDate;
  const maturityDate = data.maturityDate || addYearsToIsoDate(data.commencementDate, data.policyTermYears);

  let nextDueDate = data.nextDueDate || '';
  if (!nextDueDate && data.premiumMode !== 'single') {
    nextDueDate = data.commencementDate;
  }

  const tx = db.transaction(() => {
    const info = db.prepare(`
      INSERT INTO policies (
        customer_id, policy_number, plan_number, plan_name, plan_type,
        sum_assured_paise, premium_amount_paise, gst_paise, total_premium_paise,
        premium_mode, commencement_date, risk_date, next_due_date, last_paid_date,
        policy_term_years, premium_paying_term_years, maturity_date,
        nominee_name, nominee_relation, branch_code,
        first_year_commission_bps, renewal_commission_bps,
        status, activated_at, notes, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      data.customerId,
      data.policyNumber.trim(),
      data.planNumber || '',
      data.planName.trim(),
      data.planType || 'Endowment',
      data.sumAssuredPaise,
      data.premiumAmountPaise,
      data.gstPaise || 0,
      totalPremiumPaise,
      data.premiumMode,
      data.commencementDate,
      riskDate,
      nextDueDate,
      data.policyTermYears,
      data.premiumPayingTermYears,
      maturityDate,
      data.nomineeName || '',
      data.nomineeRelation || '',
      data.branchCode || '',
      firstYearBps,
      renewalBps,
      data.status || 'draft',
      data.status === 'active' ? new Date().toISOString() : null,
      data.notes || '',
      user.id
    );

    const policyId = Number(info.lastInsertRowid);

    repo.insertPolicyHistory(db, {
      policyId,
      eventType: 'CREATED',
      newStatus: data.status || 'draft',
      summary: `Policy ${data.policyNumber.trim()} (${data.planName}) created for ${customer.full_name}`,
      actorId: user.id,
    });

    if (data.status === 'active' && maturityDate) {
      db.prepare(`
        INSERT OR IGNORE INTO maturity_records
          (policy_id, customer_id, maturity_date, expected_sum_paise, estimated_bonus_paise, total_expected_paise, status, updated_by)
        VALUES (?, ?, ?, ?, 0, ?, 'upcoming', ?)
      `).run(policyId, data.customerId, maturityDate, data.sumAssuredPaise, data.sumAssuredPaise, user.id);
    }

    logTenantAudit(db, {
      userId: user.id,
      userEmail: user.email,
      action: 'POLICY_CREATED',
      entityType: 'policy',
      entityId: policyId,
      details: { policyNumber: data.policyNumber.trim(), status: data.status || 'draft' },
      ipAddress,
    });

    return repo.findPolicyById(db, policyId);
  });

  return tx();
}

export function updatePolicy(tenant, policyId, data, ipAddress) {
  const { db, user } = tenant;
  const existing = repo.findPolicyById(db, policyId);
  if (!existing) throw notFound('Policy not found');

  const premiumAmount = data.premiumAmountPaise ?? existing.premium_amount_paise;
  const gstAmount = data.gstPaise ?? existing.gst_paise;
  const totalPremium = premiumAmount + gstAmount;

  const updates = [];
  const params = [];
  const map = {
    policyNumber: 'policy_number',
    planNumber: 'plan_number',
    planName: 'plan_name',
    planType: 'plan_type',
    sumAssuredPaise: 'sum_assured_paise',
    premiumAmountPaise: 'premium_amount_paise',
    gstPaise: 'gst_paise',
    premiumMode: 'premium_mode',
    commencementDate: 'commencement_date',
    riskDate: 'risk_date',
    nextDueDate: 'next_due_date',
    policyTermYears: 'policy_term_years',
    premiumPayingTermYears: 'premium_paying_term_years',
    maturityDate: 'maturity_date',
    nomineeName: 'nominee_name',
    nomineeRelation: 'nominee_relation',
    branchCode: 'branch_code',
    firstYearCommissionBps: 'first_year_commission_bps',
    renewalCommissionBps: 'renewal_commission_bps',
    notes: 'notes',
  };

  for (const [key, col] of Object.entries(map)) {
    if (data[key] !== undefined) {
      updates.push(`${col} = ?`);
      params.push(data[key]);
    }
  }

  updates.push('total_premium_paise = ?');
  params.push(totalPremium);
  updates.push("updated_at = datetime('now')");
  params.push(policyId);

  const tx = db.transaction(() => {
    db.prepare(`UPDATE policies SET ${updates.join(', ')} WHERE id = ?`).run(...params);

    repo.insertPolicyHistory(db, {
      policyId,
      eventType: 'UPDATED',
      oldStatus: existing.status,
      newStatus: existing.status,
      summary: `Policy terms updated (${Object.keys(data).join(', ')})`,
      details: { fields: Object.keys(data) },
      actorId: user.id,
    });

    logTenantAudit(db, {
      userId: user.id,
      userEmail: user.email,
      action: 'POLICY_UPDATED',
      entityType: 'policy',
      entityId: policyId,
      details: { fields: Object.keys(data) },
      ipAddress,
    });

    return repo.findPolicyById(db, policyId);
  });

  return tx();
}

export function activatePolicy(tenant, policyId, ipAddress) {
  const { db, user } = tenant;
  const existing = repo.findPolicyById(db, policyId);
  if (!existing) throw notFound('Policy not found');

  if (existing.status === 'active') {
    throw badRequest('Policy is already active');
  }
  if (['matured', 'surrendered', 'claim_settled', 'cancelled'].includes(existing.status)) {
    throw badRequest(`Cannot activate a policy with status "${existing.status}"`);
  }

  const intervalMonths = getModeIntervalMonths(existing.premium_mode);
  const nextDue = existing.next_due_date || (intervalMonths > 0 ? addMonthsToIsoDate(existing.commencement_date, 0) : '');

  const tx = db.transaction(() => {
    db.prepare(`
      UPDATE policies
      SET status = 'active',
          next_due_date = ?,
          activated_at = COALESCE(activated_at, datetime('now')),
          updated_at = datetime('now')
      WHERE id = ?
    `).run(nextDue, policyId);

    if (existing.maturity_date) {
      db.prepare(`
        INSERT OR IGNORE INTO maturity_records
          (policy_id, customer_id, maturity_date, expected_sum_paise, estimated_bonus_paise, total_expected_paise, status, updated_by)
        VALUES (?, ?, ?, ?, 0, ?, 'upcoming', ?)
      `).run(policyId, existing.customer_id, existing.maturity_date, existing.sum_assured_paise, existing.sum_assured_paise, user.id);
    }

    repo.insertPolicyHistory(db, {
      policyId,
      eventType: 'ACTIVATED',
      oldStatus: existing.status,
      newStatus: 'active',
      summary: `Policy ${existing.policy_number} activated from ${existing.status}`,
      actorId: user.id,
    });

    logTenantAudit(db, {
      userId: user.id,
      userEmail: user.email,
      action: 'POLICY_ACTIVATED',
      entityType: 'policy',
      entityId: policyId,
      details: { policyNumber: existing.policy_number, previousStatus: existing.status },
      ipAddress,
    });

    return repo.findPolicyById(db, policyId);
  });

  return tx();
}

export function changePolicyStatus(tenant, policyId, { status, reason }, ipAddress) {
  const { db, user } = tenant;
  const existing = repo.findPolicyById(db, policyId);
  if (!existing) throw notFound('Policy not found');
  if (existing.status === status) return existing;

  const tx = db.transaction(() => {
    db.prepare(`
      UPDATE policies
      SET status = ?,
          activated_at = CASE WHEN ? = 'active' THEN COALESCE(activated_at, datetime('now')) ELSE activated_at END,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(status, status, policyId);

    repo.insertPolicyHistory(db, {
      policyId,
      eventType: 'STATUS_CHANGED',
      oldStatus: existing.status,
      newStatus: status,
      summary: `Status changed from ${existing.status} to ${status}${reason ? `: ${reason}` : ''}`,
      details: { reason },
      actorId: user.id,
    });

    logTenantAudit(db, {
      userId: user.id,
      userEmail: user.email,
      action: 'POLICY_STATUS_CHANGED',
      entityType: 'policy',
      entityId: policyId,
      details: { from: existing.status, to: status, reason },
      ipAddress,
    });

    return repo.findPolicyById(db, policyId);
  });

  return tx();
}
