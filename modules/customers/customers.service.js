import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { logTenantAudit } from '../../services/auditService.js';
import * as repo from './customers.repository.js';

export function listCustomers(db, query) {
  return repo.findCustomers(db, query);
}

export function getCustomerProfile(db, customerId) {
  const customer = repo.findCustomerById(db, customerId);
  if (!customer) throw notFound('Customer not found');
  const relations = repo.getCustomerProfileRelations(db, customerId);
  const totalPaidPaise = relations.collections
    .filter((c) => c.status === 'posted')
    .reduce((acc, c) => acc + c.total_amount_paise, 0);
  const activeSumAssuredPaise = relations.policies
    .filter((p) => p.status === 'active')
    .reduce((acc, p) => acc + p.sum_assured_paise, 0);

  return {
    customer,
    summary: {
      policyCount: relations.policies.length,
      activePolicyCount: relations.policies.filter((p) => p.status === 'active').length,
      activeSumAssuredPaise,
      totalCollectedPaise: totalPaidPaise,
      openClaimsCount: relations.claims.filter((c) => !['settled', 'rejected'].includes(c.status)).length,
      activeLoansCount: relations.loans.filter((l) => l.status === 'active').length,
    },
    ...relations,
  };
}

export function createCustomer(tenant, data, ipAddress) {
  const { db, user, subscription } = tenant;

  if (subscription && subscription.max_customers) {
    const count = db.prepare('SELECT COUNT(*) AS cnt FROM customers').get().cnt;
    if (count >= subscription.max_customers) {
      throw badRequest(`Subscription customer limit reached (${subscription.max_customers})`);
    }
  }

  const customerCode = (data.customerCode && data.customerCode.trim())
    ? data.customerCode.trim().toUpperCase()
    : repo.getNextCustomerCode(db);

  const created = repo.insertCustomer(db, {
    customer_code: customerCode,
    full_name: data.fullName,
    father_or_spouse_name: data.fatherOrSpouseName || '',
    dob: data.dob || '',
    gender: data.gender || '',
    phone: data.phone,
    alt_phone: data.altPhone || '',
    email: data.email || '',
    address: data.address || '',
    city: data.city || '',
    state: data.state || '',
    pincode: data.pincode || '',
    pan_number: (data.panNumber || '').toUpperCase(),
    aadhaar_last4: data.aadhaarLast4 || '',
    occupation: data.occupation || '',
    annual_income_paise: data.annualIncomePaise || 0,
    kyc_status: data.kycStatus || 'pending',
    status: data.status || 'active',
    notes: data.notes || '',
    created_by: user.id,
  });

  logTenantAudit(db, {
    userId: user.id,
    userEmail: user.email,
    action: 'CUSTOMER_CREATED',
    entityType: 'customer',
    entityId: created.id,
    details: { customerCode: created.customer_code, fullName: created.full_name },
    ipAddress,
  });

  return created;
}

export function updateCustomer(tenant, customerId, data, ipAddress) {
  const { db, user } = tenant;
  const existing = repo.findCustomerById(db, customerId);
  if (!existing) throw notFound('Customer not found');

  const columnMap = {
    fullName: 'full_name',
    fatherOrSpouseName: 'father_or_spouse_name',
    dob: 'dob',
    gender: 'gender',
    phone: 'phone',
    altPhone: 'alt_phone',
    email: 'email',
    address: 'address',
    city: 'city',
    state: 'state',
    pincode: 'pincode',
    panNumber: 'pan_number',
    aadhaarLast4: 'aadhaar_last4',
    occupation: 'occupation',
    annualIncomePaise: 'annual_income_paise',
    kycStatus: 'kyc_status',
    status: 'status',
    notes: 'notes',
  };

  const fields = {};
  for (const [k, col] of Object.entries(columnMap)) {
    if (data[k] !== undefined) {
      fields[col] = k === 'panNumber' ? String(data[k]).toUpperCase() : data[k];
    }
  }

  const updated = repo.updateCustomerById(db, customerId, fields);

  logTenantAudit(db, {
    userId: user.id,
    userEmail: user.email,
    action: 'CUSTOMER_UPDATED',
    entityType: 'customer',
    entityId: customerId,
    details: { updatedFields: Object.keys(fields) },
    ipAddress,
  });

  return updated;
}

export function deleteCustomer(tenant, customerId, ipAddress) {
  const { db, user } = tenant;
  const existing = repo.findCustomerById(db, customerId);
  if (!existing) throw notFound('Customer not found');

  const deps = repo.getCustomerDependencies(db, customerId);
  const blockers = [];
  if (deps.policies > 0) blockers.push(`${deps.policies} policy record(s)`);
  if (deps.collections > 0) blockers.push(`${deps.collections} collection receipt(s)`);
  if (deps.claims > 0) blockers.push(`${deps.claims} claim(s)`);
  if (deps.loans > 0) blockers.push(`${deps.loans} loan(s)`);

  if (blockers.length > 0) {
    throw conflict(
      `Cannot delete customer ${existing.full_name} because linked records exist: ${blockers.join(', ')}. Mark the customer inactive instead.`
    );
  }

  repo.deleteCustomerById(db, customerId);

  logTenantAudit(db, {
    userId: user.id,
    userEmail: user.email,
    action: 'CUSTOMER_DELETED',
    entityType: 'customer',
    entityId: customerId,
    details: { customerCode: existing.customer_code, fullName: existing.full_name },
    ipAddress,
  });

  return { deleted: true, id: customerId };
}
