import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEST_RUN_ID = `testrun_${Date.now()}`;

// Isolate test SQLite data and backups strictly inside server/database/
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = `database/data_${TEST_RUN_ID}`;
process.env.BACKUP_DIR = `database/backups_${TEST_RUN_ID}`;
process.env.BCRYPT_ROUNDS = '8';

const { env } = await import('../config/env.js');
const {
  initMasterDatabase,
  getMasterDb,
  getTenantDb,
  closeAllDatabases,
  checkDatabaseIntegrity,
} = await import('../config/database.js');
const { createApp } = await import('../app.js');

let server;
let baseUrl;

async function req(method, urlPath, { token, body } = {}) {
  const headers = { 'X-Requested-With': 'XMLHttpRequest' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();
  return { status: res.status, data };
}

before(async () => {
  initMasterDatabase();
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeAllDatabases();
  fs.rmSync(env.DATA_DIR, { recursive: true, force: true });
  fs.rmSync(env.BACKUP_DIR, { recursive: true, force: true });
});

let superAdminToken;
let firmAToken;
let firmBToken;
let firmAId;
let firmBId;
let customerAId;
let policyAId;
let collectionAId;

test('1. Database initialization and health check pass integrity verification', async () => {
  const masterDb = getMasterDb();
  const integrity = checkDatabaseIntegrity(masterDb);
  assert.equal(integrity.ok, true);

  const health = await req('GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.database, 'ok');
});

test('2. First-run Super Admin setup succeeds once and locks afterwards', async () => {
  const statusBefore = await req('GET', '/api/auth/setup-status');
  assert.equal(statusBefore.data.data.needsSetup, true);

  const setup = await req('POST', '/api/auth/setup', {
    body: {
      fullName: 'Test Platform Admin',
      email: 'super@bimaledger.test',
      password: 'Password@123',
      createSampleFirm: false,
    },
  });
  assert.equal(setup.status, 201);
  assert.ok(setup.data.data.token);
  superAdminToken = setup.data.data.token;

  const secondAttempt = await req('POST', '/api/auth/setup', {
    body: {
      fullName: 'Intruder',
      email: 'intruder@bimaledger.test',
      password: 'Password@123',
    },
  });
  assert.equal(secondAttempt.status, 409);
});

test('3. Super Admin registers Firm A and Firm B with separate SQLite tenant files', async () => {
  const regA = await req('POST', '/api/super-admin/firms', {
    token: superAdminToken,
    body: {
      firmCode: 'FIRMA',
      firmName: 'Alpha LIC Agency',
      agentName: 'Agent Alpha',
      email: 'office@alpha.test',
      adminName: 'Alpha Admin',
      adminEmail: 'admin@alpha.test',
      adminPassword: 'AlphaPass@123',
      planId: 1,
    },
  });
  assert.equal(regA.status, 201);
  firmAId = regA.data.data.firm.id;

  const regB = await req('POST', '/api/super-admin/firms', {
    token: superAdminToken,
    body: {
      firmCode: 'FIRMB',
      firmName: 'Beta LIC Agency',
      agentName: 'Agent Beta',
      email: 'office@beta.test',
      adminName: 'Beta Admin',
      adminEmail: 'admin@beta.test',
      adminPassword: 'BetaPass@123',
      planId: 2,
    },
  });
  assert.equal(regB.status, 201);
  firmBId = regB.data.data.firm.id;

  assert.ok(fs.existsSync(path.join(env.DATA_DIR, `firm_${firmAId}.sqlite`)));
  assert.ok(fs.existsSync(path.join(env.DATA_DIR, `firm_${firmBId}.sqlite`)));

  const loginA = await req('POST', '/api/auth/firm/login', {
    body: { firmCode: 'FIRMA', email: 'admin@alpha.test', password: 'AlphaPass@123' },
  });
  assert.equal(loginA.status, 200);
  firmAToken = loginA.data.data.token;

  const loginB = await req('POST', '/api/auth/firm/login', {
    body: { firmCode: 'FIRMB', email: 'admin@beta.test', password: 'BetaPass@123' },
  });
  assert.equal(loginB.status, 200);
  firmBToken = loginB.data.data.token;
});

test('4. Authorization & Strict Tenant Isolation prevent cross-firm data access', async () => {
  // Firm user cannot access super admin endpoints
  const forbiddenSA = await req('GET', '/api/super-admin/firms', { token: firmAToken });
  assert.equal(forbiddenSA.status, 403);

  // Firm A creates a customer
  const createCust = await req('POST', '/api/customers', {
    token: firmAToken,
    body: {
      fullName: 'Ramesh Kulkarni',
      phone: '9820001122',
      email: 'ramesh@example.test',
      kycStatus: 'verified',
    },
  });
  assert.equal(createCust.status, 201);
  customerAId = createCust.data.data.id;

  // Firm B queries customers (even spoofing firmId query param) -> must see ZERO records from Firm A
  const firmBList = await req('GET', `/api/customers?firmId=${firmAId}`, { token: firmBToken });
  assert.equal(firmBList.status, 200);
  assert.equal(firmBList.data.data.length, 0);

  // Firm B tries to read Firm A's customer by ID -> 404 in Firm B's isolated DB
  const firmBGet = await req('GET', `/api/customers/${customerAId}`, { token: firmBToken });
  assert.equal(firmBGet.status, 404);

  // Super Admin suspends Firm B -> Firm B token is immediately blocked
  const suspendB = await req('PATCH', `/api/super-admin/firms/${firmBId}/status`, {
    token: superAdminToken,
    body: { status: 'suspended', reason: 'Payment overdue' },
  });
  assert.equal(suspendB.status, 200);

  const blockedB = await req('GET', '/api/customers', { token: firmBToken });
  assert.equal(blockedB.status, 403);
});

test('5. Policy CRUD, Activation, and Customer Dependency Deletion Guard', async () => {
  // Create disposable customer & verify deletion succeeds when no policies exist
  const tempCust = await req('POST', '/api/customers', {
    token: firmAToken,
    body: { fullName: 'Disposable Client', phone: '9000000001' },
  });
  assert.equal(tempCust.status, 201);
  const delTemp = await req('DELETE', `/api/customers/${tempCust.data.data.id}`, { token: firmAToken });
  assert.equal(delTemp.status, 200);

  // Create draft policy for customerA
  const pol = await req('POST', '/api/policies', {
    token: firmAToken,
    body: {
      customerId: customerAId,
      policyNumber: '909887766',
      planNumber: '914',
      planName: 'LIC New Endowment',
      sumAssuredPaise: 100000000, // 10,00,000 INR
      premiumAmountPaise: 5000000, // 50,000 INR
      gstPaise: 225000, // 2,250 INR
      premiumMode: 'yearly',
      commencementDate: '2026-01-15',
      policyTermYears: 20,
      premiumPayingTermYears: 20,
      firstYearCommissionBps: 2500,
      renewalCommissionBps: 500,
      status: 'draft',
    },
  });
  assert.equal(pol.status, 201);
  assert.equal(pol.data.data.status, 'draft');
  policyAId = pol.data.data.id;

  // Deleting customerA must now fail with 409 because a policy exists
  const blockedDelete = await req('DELETE', `/api/customers/${customerAId}`, { token: firmAToken });
  assert.equal(blockedDelete.status, 409);

  // Collecting on draft policy must fail
  const draftCol = await req('POST', '/api/collections', {
    token: firmAToken,
    body: {
      policyId: policyAId,
      collectionDate: '2026-01-15',
      premiumPaise: 5000000,
      gstPaise: 225000,
    },
  });
  assert.equal(draftCol.status, 400);

  // Activate policy
  const act = await req('POST', `/api/policies/${policyAId}/activate`, { token: firmAToken });
  assert.equal(act.status, 200);
  assert.equal(act.data.data.status, 'active');
});

test('6. Collection Creation, Duplicate Receipt Prevention, and Fiduciary Financial Separation', async () => {
  const col = await req('POST', '/api/collections', {
    token: firmAToken,
    body: {
      policyId: policyAId,
      receiptNumber: 'RCP-UNIQUE-01',
      dueDate: '2026-01-15',
      collectionDate: '2026-01-16',
      premiumPaise: 5000000, // 50,000 INR
      lateFeePaise: 10000,   // 100 INR
      gstPaise: 225000,      // 2,250 INR
      paymentMode: 'upi',
      paymentReference: 'UTR123456',
      isFirstYear: true,
    },
  });
  assert.equal(col.status, 201);
  assert.equal(col.data.data.total_amount_paise, 5235000);
  collectionAId = col.data.data.id;

  // Duplicate receipt number MUST be rejected with 409
  const dup = await req('POST', '/api/collections', {
    token: firmAToken,
    body: {
      policyId: policyAId,
      receiptNumber: 'RCP-UNIQUE-01',
      collectionDate: '2026-01-17',
      premiumPaise: 5000000,
    },
  });
  assert.equal(dup.status, 409);

  // CRITICAL ACCOUNTING CHECK: Agency Income must still be 0 (customer premium is NOT agency revenue!)
  const finBeforeComm = await req('GET', '/api/reports/financials', { token: firmAToken });
  assert.equal(finBeforeComm.status, 200);
  assert.equal(finBeforeComm.data.data.agencyProfitAndLoss.totalIncomePaise, 0);
  assert.equal(finBeforeComm.data.data.fiduciaryCustomerCollections.totalCollectedPaise, 5235000);

  // Expected commission should be 25% of 50,000 INR = 12,500 INR (1,250,000 paise)
  const comms = await req('GET', '/api/commissions', { token: firmAToken });
  assert.equal(comms.data.data.items.length, 1);
  assert.equal(comms.data.data.items[0].expected_amount_paise, 1250000);
  const commId = comms.data.data.items[0].id;

  // Receive commission -> atomically posts 1,250,000 paise into Agency Income
  const recComm = await req('POST', `/api/commissions/${commId}/receive`, {
    token: firmAToken,
    body: {
      amountPaise: 1250000,
      receivedDate: '2026-02-01',
      statementReference: 'LIC-BILL-FEB',
      postToIncome: true,
    },
  });
  assert.equal(recComm.status, 200);
  assert.equal(recComm.data.data.commission.status, 'received');

  // Record 2,500 INR (250,000 paise) agency expense
  const exp = await req('POST', '/api/expenses', {
    token: firmAToken,
    body: {
      category: 'Office Rent',
      title: 'January Desk Rent',
      amountPaise: 250000,
      expenseDate: '2026-02-02',
    },
  });
  assert.equal(exp.status, 201);

  // Verify exact Agency Net Profit = 12,500 - 2,500 = 10,000 INR (1,000,000 paise)
  const finAfter = await req('GET', '/api/reports/financials', { token: firmAToken });
  assert.equal(finAfter.data.data.agencyProfitAndLoss.totalIncomePaise, 1250000);
  assert.equal(finAfter.data.data.agencyProfitAndLoss.totalExpensePaise, 250000);
  assert.equal(finAfter.data.data.agencyProfitAndLoss.netProfitPaise, 1000000);
});

test('7. Transaction Rollback, Loans & Repayments, and CSV Exports', async () => {
  // Verify SQLite transaction rollback leaves zero partial records
  const db = getTenantDb(firmAId);
  const countBefore = db.prepare('SELECT COUNT(*) AS cnt FROM customers').get().cnt;
  assert.throws(() => {
    const failingTx = db.transaction(() => {
      db.prepare("INSERT INTO customers (customer_code, full_name, phone) VALUES ('ROLL-1', 'Rollback Test', '9999999999')").run();
      throw new Error('Simulated crash mid-transaction');
    });
    failingTx();
  });
  const countAfter = db.prepare('SELECT COUNT(*) AS cnt FROM customers').get().cnt;
  assert.equal(countAfter, countBefore);

  // Policy loan + full repayment closes loan
  const loan = await req('POST', '/api/loans', {
    token: firmAToken,
    body: { policyId: policyAId, loanDate: '2026-03-01', principalPaise: 1000000, annualInterestRateBps: 950 },
  });
  assert.equal(loan.status, 201);
  const repay = await req('POST', `/api/loans/${loan.data.data.id}/repayments`, {
    token: firmAToken,
    body: { repaymentDate: '2026-04-01', principalPaidPaise: 1000000, interestPaidPaise: 8000, paymentMode: 'upi' },
  });
  assert.equal(repay.status, 201);
  assert.equal(repay.data.data.loan.status, 'closed');
  assert.equal(repay.data.data.loan.outstanding_paise, 0);

  // CSV export
  const csvRes = await req('GET', '/api/reports/export/collections', { token: firmAToken });
  assert.equal(csvRes.status, 200);
  assert.ok(String(csvRes.data).includes('RCP-UNIQUE-01'));

  // WhatsApp Customer Context & Dispatch Logging (with strict tenant isolation)
  const waCtx = await req('GET', `/api/notifications/whatsapp-context/customer/${customerAId}`, {
    token: firmAToken,
  });
  assert.equal(waCtx.status, 200);
  assert.equal(waCtx.data.data.customer.full_name, 'Ramesh Kulkarni');
  assert.equal(waCtx.data.data.policies.length, 1);
  assert.ok(waCtx.data.data.firm.firmName);

  // Reactivate Firm B & verify Firm B still cannot access Firm A's customer WhatsApp context (isolated DB -> 404)
  await req('PATCH', `/api/super-admin/firms/${firmBId}/status`, {
    token: superAdminToken,
    body: { status: 'active' },
  });
  const crossWa = await req('GET', `/api/notifications/whatsapp-context/customer/${customerAId}`, {
    token: firmBToken,
  });
  assert.equal(crossWa.status, 404);

  // Log WhatsApp due reminder dispatch
  const waLog = await req('POST', '/api/notifications/whatsapp-log', {
    token: firmAToken,
    body: {
      customerId: customerAId,
      policyId: policyAId,
      recipientPhone: '+919820011223',
      templateType: 'premium_due',
      title: 'Premium Due WhatsApp — Policy 904531120',
      message: 'LIC Premium Due Reminder for Policy 904531120',
      dueDate: '2026-06-15',
    },
  });
  assert.equal(waLog.status, 201);
  assert.equal(waLog.data.data.channel, 'whatsapp');

  // Log SMS due reminder dispatch
  const smsLog = await req('POST', '/api/notifications/message-log', {
    token: firmAToken,
    body: {
      customerId: customerAId,
      policyId: policyAId,
      channel: 'sms',
      recipientPhone: '+919820011223',
      templateType: 'premium_due',
      title: 'LIC Premium Due SMS — Policy 909887766',
      message: 'LIC PREMIUM DUE: Policy 909887766 due on 15 Jan 2027. Payable: Rs 52,250.00.',
      dueDate: '2027-01-15',
    },
  });
  assert.equal(smsLog.status, 201);
  assert.equal(smsLog.data.data.channel, 'sms');
});

test('8. Backup, Post-Backup Mutation, Restore, and Secure Logout Token Revocation', async () => {
  const bkp = await req('POST', '/api/super-admin/backups', {
    token: superAdminToken,
    body: { scope: 'firm', firmId: firmAId },
  });
  assert.equal(bkp.status, 201);
  const backupFilename = bkp.data.data.filename;

  // Create extra customer after backup
  const extra = await req('POST', '/api/customers', {
    token: firmAToken,
    body: { fullName: 'Post Backup Customer', phone: '9111122222' },
  });
  assert.equal(extra.status, 201);

  const beforeRestore = await req('GET', '/api/customers', { token: firmAToken });
  assert.equal(beforeRestore.data.data.length, 2);

  // Restore tenant DB from backup
  const restored = await req('POST', '/api/super-admin/backups/restore', {
    token: superAdminToken,
    body: { scope: 'firm', firmId: firmAId, filename: backupFilename },
  });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.data.integrity, 'ok');

  // Verify post-backup customer is gone and original data intact
  const afterRestore = await req('GET', '/api/customers', { token: firmAToken });
  assert.equal(afterRestore.data.data.length, 1);
  assert.equal(afterRestore.data.data[0].full_name, 'Ramesh Kulkarni');

  // Secure Logout revokes JWT immediately
  const logoutRes = await req('POST', '/api/auth/logout', { token: firmAToken });
  assert.equal(logoutRes.status, 200);

  const afterLogout = await req('GET', '/api/customers', { token: firmAToken });
  assert.equal(afterLogout.status, 401);
});
