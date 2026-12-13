import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { addMonthsToIsoDate, calculateBpsAmount, getModeIntervalMonths, todayIsoDate } from '../../utils/money.js';
import { logTenantAudit } from '../../services/auditService.js';
import { insertPolicyHistory } from '../policies/policies.repository.js';
import * as repo from './collections.repository.js';

export function listCollections(db, query) {
  return repo.findCollections(db, query);
}

export function getReceipt(tenant, collectionId) {
  const collection = repo.findCollectionById(tenant.db, collectionId);
  if (!collection) throw notFound('Collection receipt not found');
  return {
    receipt: collection,
    firm: {
      firmName: tenant.firm.firm_name,
      agentName: tenant.firm.agent_name,
      agencyCode: tenant.firm.agency_code,
      branchCode: tenant.firm.branch_code,
      divisionName: tenant.firm.division_name,
      phone: tenant.firm.phone,
      email: tenant.firm.email,
      address: tenant.firm.address,
      city: tenant.firm.city,
      state: tenant.firm.state,
      pincode: tenant.firm.pincode,
    },
  };
}

/**
 * Records a fiduciary customer premium collection inside a strict SQLite transaction.
 * IMPORTANT ACCOUNTING RULE:
 * Customer premiums collected on behalf of LIC are NEVER booked as agency `income`.
 * Instead, an expected commission ledger entry is created in `commissions` using
 * the policy's configured commission basis points. Agency income is only recognized
 * when the commission is explicitly marked as received from LIC.
 */
export function createCollection(tenant, data, ipAddress) {
  const { db, user } = tenant;

  const tx = db.transaction(() => {
    const policy = db.prepare('SELECT * FROM policies WHERE id = ?').get(data.policyId);
    if (!policy) throw notFound('Policy not found');

    if (!['active', 'lapsed'].includes(policy.status)) {
      throw badRequest(`Cannot collect premium for a policy with status "${policy.status}". Activate the policy first.`);
    }

    const receiptNumber = data.receiptNumber && data.receiptNumber.trim()
      ? data.receiptNumber.trim().toUpperCase()
      : repo.generateNextReceiptNumber(db);

    const dup = db.prepare('SELECT id FROM collections WHERE receipt_number = ?').get(receiptNumber);
    if (dup) {
      throw conflict(`Duplicate receipt number "${receiptNumber}" is not allowed`);
    }

    const dueDate = data.dueDate || policy.next_due_date || data.collectionDate;
    const totalAmountPaise = data.premiumPaise + (data.lateFeePaise || 0) + (data.gstPaise || 0);

    const info = db.prepare(`
      INSERT INTO collections (
        receipt_number, customer_id, policy_id, due_date, collection_date,
        premium_paise, late_fee_paise, gst_paise, total_amount_paise,
        payment_mode, payment_reference, remittance_status, is_first_year,
        status, notes, collected_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, 'posted', ?, ?)
    `).run(
      receiptNumber,
      policy.customer_id,
      policy.id,
      dueDate,
      data.collectionDate,
      data.premiumPaise,
      data.lateFeePaise || 0,
      data.gstPaise || 0,
      totalAmountPaise,
      data.paymentMode,
      data.paymentReference || '',
      data.isFirstYear ? 1 : 0,
      data.notes || '',
      user.id
    );

    const collectionId = Number(info.lastInsertRowid);

    // Advance next due date according to policy payment frequency
    const intervalMonths = getModeIntervalMonths(policy.premium_mode);
    const nextDueDate = intervalMonths > 0
      ? addMonthsToIsoDate(dueDate, intervalMonths)
      : '';

    db.prepare(`
      UPDATE policies
      SET last_paid_date = ?,
          next_due_date = ?,
          status = CASE WHEN status = 'lapsed' THEN 'active' ELSE status END,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(data.collectionDate, nextDueDate, policy.id);

    // Compute expected commission (never counted as agency income until received)
    const rateBps = data.isFirstYear ? policy.first_year_commission_bps : policy.renewal_commission_bps;
    const expectedCommPaise = calculateBpsAmount(data.premiumPaise, rateBps);

    if (expectedCommPaise > 0) {
      db.prepare(`
        INSERT INTO commissions (
          policy_id, collection_id, commission_type, rate_bps, basis_amount_paise,
          expected_amount_paise, received_amount_paise, pending_amount_paise,
          status, expected_date, notes, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'pending', ?, ?, ?)
      `).run(
        policy.id,
        collectionId,
        data.isFirstYear ? 'first_year' : 'renewal',
        rateBps,
        data.premiumPaise,
        expectedCommPaise,
        expectedCommPaise,
        data.collectionDate,
        `Auto-calculated from receipt ${receiptNumber} (${(rateBps / 100).toFixed(2)}%)`,
        user.id
      );
    }

    insertPolicyHistory(db, {
      policyId: policy.id,
      eventType: 'PREMIUM_COLLECTED',
      oldStatus: policy.status,
      newStatus: policy.status === 'lapsed' ? 'active' : policy.status,
      summary: `Collected receipt ${receiptNumber} (Due: ${dueDate}, Next Due: ${nextDueDate || 'N/A'})`,
      details: { receiptNumber, totalAmountPaise, paymentMode: data.paymentMode },
      actorId: user.id,
    });

    logTenantAudit(db, {
      userId: user.id,
      userEmail: user.email,
      action: 'COLLECTION_CREATED',
      entityType: 'collection',
      entityId: collectionId,
      details: { receiptNumber, policyId: policy.id, totalAmountPaise },
      ipAddress,
    });

    return repo.findCollectionById(db, collectionId);
  });

  return tx();
}

export function updateRemittance(tenant, collectionId, data, ipAddress) {
  const { db, user } = tenant;
  const existing = repo.findCollectionById(db, collectionId);
  if (!existing) throw notFound('Collection not found');
  if (existing.status === 'reversed') {
    throw badRequest('Cannot update remittance for a reversed collection');
  }

  const remittedDate = data.remittedDate || (data.remittanceStatus !== 'pending' ? todayIsoDate() : '');

  db.prepare(`
    UPDATE collections
    SET remittance_status = ?,
        remitted_date = ?,
        remittance_reference = ?,
        updated_at = datetime('now')
    WHERE id = ?
  `).run(data.remittanceStatus, remittedDate, data.remittanceReference || '', collectionId);

  logTenantAudit(db, {
    userId: user.id,
    userEmail: user.email,
    action: 'COLLECTION_REMITTANCE_UPDATED',
    entityType: 'collection',
    entityId: collectionId,
    details: { receiptNumber: existing.receipt_number, remittanceStatus: data.remittanceStatus },
    ipAddress,
  });

  return repo.findCollectionById(db, collectionId);
}

export function reverseCollection(tenant, collectionId, { reason }, ipAddress) {
  const { db, user } = tenant;

  const tx = db.transaction(() => {
    const existing = repo.findCollectionById(db, collectionId);
    if (!existing) throw notFound('Collection not found');
    if (existing.status === 'reversed') {
      throw badRequest('Collection receipt has already been reversed');
    }

    db.prepare(`
      UPDATE collections
      SET status = 'reversed',
          remittance_status = 'reversed',
          notes = CASE WHEN notes = '' THEN ? ELSE notes || ' | Reversed: ' || ? END,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(`Reversed: ${reason}`, reason, collectionId);

    // Adjust linked pending commissions so agency expected commission stays accurate
    db.prepare(`
      UPDATE commissions
      SET status = 'adjusted',
          pending_amount_paise = 0,
          notes = notes || ' | Adjusted due to receipt reversal',
          updated_at = datetime('now')
      WHERE collection_id = ? AND received_amount_paise = 0
    `).run(collectionId);

    insertPolicyHistory(db, {
      policyId: existing.policy_id,
      eventType: 'COLLECTION_REVERSED',
      summary: `Receipt ${existing.receipt_number} reversed: ${reason}`,
      details: { receiptNumber: existing.receipt_number, reason },
      actorId: user.id,
    });

    logTenantAudit(db, {
      userId: user.id,
      userEmail: user.email,
      action: 'COLLECTION_REVERSED',
      entityType: 'collection',
      entityId: collectionId,
      details: { receiptNumber: existing.receipt_number, reason },
      ipAddress,
    });

    return repo.findCollectionById(db, collectionId);
  });

  return tx();
}
