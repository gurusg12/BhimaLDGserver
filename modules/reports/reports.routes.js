import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { resolveTenant } from '../../middleware/tenant.js';
import { requirePermission } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../utils/permissions.js';
import { sendSuccess } from '../../utils/response.js';
import { badRequest } from '../../utils/errors.js';
import { todayIsoDate } from '../../utils/money.js';

const router = Router();
router.use(authenticate, resolveTenant);

/**
 * Firm Dashboard — 100% live SQLite aggregates.
 * Strictly separates fiduciary premium collections from agency revenue.
 */
router.get('/dashboard', requirePermission(PERMISSIONS.DASHBOARD_READ), (req, res, next) => {
  try {
    const db = req.tenant.db;
    const today = todayIsoDate();
    const monthStart = `${today.slice(0, 7)}-01`;
    const next30Days = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

    const customerStats = db.prepare(`
      SELECT
        COUNT(*) AS totalCustomers,
        SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS activeCustomers,
        SUM(CASE WHEN kyc_status = 'verified' THEN 1 ELSE 0 END) AS verifiedKyc
      FROM customers
    `).get();

    const policyStats = db.prepare(`
      SELECT
        COUNT(*) AS totalPolicies,
        SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS activePolicies,
        SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) AS draftPolicies,
        SUM(CASE WHEN status = 'lapsed' THEN 1 ELSE 0 END) AS lapsedPolicies,
        COALESCE(SUM(CASE WHEN status = 'active' THEN sum_assured_paise ELSE 0 END), 0) AS activeSumAssuredPaise,
        SUM(CASE WHEN status = 'active' AND next_due_date != '' AND next_due_date < ? THEN 1 ELSE 0 END) AS overduePoliciesCount,
        SUM(CASE WHEN status = 'active' AND next_due_date >= ? AND next_due_date <= ? THEN 1 ELSE 0 END) AS upcomingDue30dCount
      FROM policies
    `).get(today, today, next30Days);

    const collectionStats = db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN status = 'posted' AND collection_date >= ? THEN total_amount_paise ELSE 0 END), 0) AS monthCollectedPaise,
        COALESCE(SUM(CASE WHEN status = 'posted' AND remittance_status = 'pending' THEN total_amount_paise ELSE 0 END), 0) AS pendingRemittancePaise,
        COUNT(CASE WHEN status = 'posted' AND remittance_status = 'pending' THEN 1 END) AS pendingRemittanceCount
      FROM collections
    `).get(monthStart);

    const accountingStats = {
      agencyIncomePaise: db.prepare('SELECT COALESCE(SUM(amount_paise), 0) AS total FROM income').get().total,
      agencyExpensesPaise: db.prepare('SELECT COALESCE(SUM(amount_paise), 0) AS total FROM expenses').get().total,
      monthIncomePaise: db.prepare('SELECT COALESCE(SUM(amount_paise), 0) AS total FROM income WHERE income_date >= ?').get(monthStart).total,
      monthExpensesPaise: db.prepare('SELECT COALESCE(SUM(amount_paise), 0) AS total FROM expenses WHERE expense_date >= ?').get(monthStart).total,
      pendingCommissionPaise: db.prepare("SELECT COALESCE(SUM(pending_amount_paise), 0) AS total FROM commissions WHERE status IN ('pending', 'partial')").get().total,
      receivedCommissionPaise: db.prepare('SELECT COALESCE(SUM(received_amount_paise), 0) AS total FROM commissions').get().total,
    };

    const operationalCounts = {
      openClaims: db.prepare("SELECT COUNT(*) AS cnt FROM claims WHERE status NOT IN ('settled', 'rejected')").get().cnt,
      activeLoans: db.prepare("SELECT COUNT(*) AS cnt FROM loans WHERE status = 'active'").get().cnt,
      unreadNotifications: db.prepare("SELECT COUNT(*) AS cnt FROM notifications WHERE status = 'unread'").get().cnt,
    };

    const dueSoonPolicies = db.prepare(`
      SELECT p.id, p.customer_id, p.policy_number, p.plan_name, p.next_due_date, p.total_premium_paise, p.premium_mode,
             c.full_name AS customer_name, c.phone AS customer_phone
      FROM policies p
      JOIN customers c ON c.id = p.customer_id
      WHERE p.status = 'active' AND p.next_due_date != '' AND p.next_due_date <= ?
      ORDER BY p.next_due_date ASC
      LIMIT 8
    `).all(next30Days);

    const recentCollections = db.prepare(`
      SELECT col.id, col.customer_id, col.policy_id, col.receipt_number, col.collection_date, col.total_amount_paise,
             col.payment_mode, col.remittance_status, col.status,
             p.policy_number, c.full_name AS customer_name
      FROM collections col
      JOIN policies p ON p.id = col.policy_id
      JOIN customers c ON c.id = col.customer_id
      ORDER BY col.collection_date DESC, col.id DESC
      LIMIT 8
    `).all();

    return sendSuccess(res, {
      customers: customerStats,
      policies: policyStats,
      collections: collectionStats,
      accounting: {
        ...accountingStats,
        netProfitPaise: accountingStats.agencyIncomePaise - accountingStats.agencyExpensesPaise,
      },
      operational: operationalCounts,
      dueSoonPolicies,
      recentCollections,
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/financials', requirePermission(PERMISSIONS.REPORTS_READ), (req, res, next) => {
  try {
    const db = req.tenant.db;
    const fromDate = req.query.fromDate || '2000-01-01';
    const toDate = req.query.toDate || '2099-12-31';

    const incomeTotal = db.prepare('SELECT COALESCE(SUM(amount_paise), 0) AS total FROM income WHERE income_date BETWEEN ? AND ?').get(fromDate, toDate).total;
    const expenseTotal = db.prepare('SELECT COALESCE(SUM(amount_paise), 0) AS total FROM expenses WHERE expense_date BETWEEN ? AND ?').get(fromDate, toDate).total;

    const incomeByCategory = db.prepare(`
      SELECT category, COALESCE(SUM(amount_paise), 0) AS totalPaise, COUNT(*) AS entries
      FROM income
      WHERE income_date BETWEEN ? AND ?
      GROUP BY category
      ORDER BY totalPaise DESC
    `).all(fromDate, toDate);

    const expenseByCategory = db.prepare(`
      SELECT category, COALESCE(SUM(amount_paise), 0) AS totalPaise, COUNT(*) AS entries
      FROM expenses
      WHERE expense_date BETWEEN ? AND ?
      GROUP BY category
      ORDER BY totalPaise DESC
    `).all(fromDate, toDate);

    // Fiduciary customer premiums (strictly separate from agency P&L)
    const fiduciaryCollections = db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN status = 'posted' THEN premium_paise ELSE 0 END), 0) AS premiumPaise,
        COALESCE(SUM(CASE WHEN status = 'posted' THEN late_fee_paise ELSE 0 END), 0) AS lateFeePaise,
        COALESCE(SUM(CASE WHEN status = 'posted' THEN gst_paise ELSE 0 END), 0) AS gstPaise,
        COALESCE(SUM(CASE WHEN status = 'posted' THEN total_amount_paise ELSE 0 END), 0) AS totalCollectedPaise,
        COALESCE(SUM(CASE WHEN status = 'posted' AND remittance_status = 'pending' THEN total_amount_paise ELSE 0 END), 0) AS pendingRemittancePaise,
        COALESCE(SUM(CASE WHEN status = 'posted' AND remittance_status IN ('remitted','verified') THEN total_amount_paise ELSE 0 END), 0) AS remittedPaise
      FROM collections
      WHERE collection_date BETWEEN ? AND ?
    `).get(fromDate, toDate);

    const commissions = db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN status != 'adjusted' THEN expected_amount_paise ELSE 0 END), 0) AS expectedPaise,
        COALESCE(SUM(received_amount_paise), 0) AS receivedPaise,
        COALESCE(SUM(pending_amount_paise), 0) AS pendingPaise
      FROM commissions
      WHERE expected_date BETWEEN ? AND ?
    `).get(fromDate, toDate);

    const monthlyTrend = db.prepare(`
      SELECT month,
             COALESCE(SUM(income_paise), 0) AS incomePaise,
             COALESCE(SUM(expense_paise), 0) AS expensePaise
      FROM (
        SELECT substr(income_date, 1, 7) AS month, amount_paise AS income_paise, 0 AS expense_paise
        FROM income WHERE income_date BETWEEN ? AND ?
        UNION ALL
        SELECT substr(expense_date, 1, 7) AS month, 0 AS income_paise, amount_paise AS expense_paise
        FROM expenses WHERE expense_date BETWEEN ? AND ?
      )
      GROUP BY month
      ORDER BY month ASC
    `).all(fromDate, toDate, fromDate, toDate);

    return sendSuccess(res, {
      period: { fromDate, toDate },
      agencyProfitAndLoss: {
        totalIncomePaise: incomeTotal,
        totalExpensePaise: expenseTotal,
        netProfitPaise: incomeTotal - expenseTotal,
        incomeByCategory,
        expenseByCategory,
      },
      commissions,
      fiduciaryCustomerCollections: fiduciaryCollections,
      monthlyTrend,
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/due-policies', requirePermission(PERMISSIONS.REPORTS_READ), (req, res, next) => {
  try {
    const db = req.tenant.db;
    const today = todayIsoDate();
    const horizonDays = Math.min(365, Math.max(1, Number(req.query.days || 30)));
    const horizonDate = new Date(Date.now() + horizonDays * 86400000).toISOString().slice(0, 10);

    const rows = db.prepare(`
      SELECT p.id, p.policy_number, p.plan_name, p.premium_mode, p.next_due_date,
             p.premium_amount_paise, p.gst_paise, p.total_premium_paise, p.status,
             c.id AS customer_id, c.full_name AS customer_name, c.phone AS customer_phone,
             CASE WHEN p.next_due_date < ? THEN 1 ELSE 0 END AS is_overdue
      FROM policies p
      JOIN customers c ON c.id = p.customer_id
      WHERE p.status = 'active' AND p.next_due_date != '' AND p.next_due_date <= ?
      ORDER BY p.next_due_date ASC
    `).all(today, horizonDate);

    const overdueTotalPaise = rows.filter((r) => r.is_overdue === 1).reduce((s, r) => s + r.total_premium_paise, 0);
    const upcomingTotalPaise = rows.filter((r) => r.is_overdue === 0).reduce((s, r) => s + r.total_premium_paise, 0);

    return sendSuccess(res, {
      items: rows,
      summary: {
        totalDueCount: rows.length,
        overdueCount: rows.filter((r) => r.is_overdue === 1).length,
        overdueTotalPaise,
        upcomingTotalPaise,
      },
    });
  } catch (err) {
    return next(err);
  }
});

function escapeCsvCell(val) {
  const str = val === null || val === undefined ? '' : String(val);
  // Protect against CSV formula injection in spreadsheet tools
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function toCsv(headers, rows) {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCsvCell(row[h])).join(','));
  }
  return lines.join('\n');
}

const EXPORT_QUERIES = {
  customers: `
    SELECT customer_code, full_name, phone, email, city, state, pan_number, kyc_status, status, created_at
    FROM customers ORDER BY id DESC
  `,
  policies: `
    SELECT p.policy_number, c.full_name AS customer_name, p.plan_number, p.plan_name, p.plan_type,
           ROUND(p.sum_assured_paise / 100.0, 2) AS sum_assured_inr,
           ROUND(p.total_premium_paise / 100.0, 2) AS total_premium_inr,
           p.premium_mode, p.commencement_date, p.next_due_date, p.maturity_date, p.status
    FROM policies p JOIN customers c ON c.id = p.customer_id ORDER BY p.id DESC
  `,
  collections: `
    SELECT col.receipt_number, col.collection_date, col.due_date, p.policy_number, c.full_name AS customer_name,
           ROUND(col.premium_paise / 100.0, 2) AS premium_inr,
           ROUND(col.late_fee_paise / 100.0, 2) AS late_fee_inr,
           ROUND(col.gst_paise / 100.0, 2) AS gst_inr,
           ROUND(col.total_amount_paise / 100.0, 2) AS total_inr,
           col.payment_mode, col.remittance_status, col.status
    FROM collections col
    JOIN policies p ON p.id = col.policy_id
    JOIN customers c ON c.id = col.customer_id
    ORDER BY col.collection_date DESC, col.id DESC
  `,
  income: `
    SELECT reference_code, income_date, category, title, ROUND(amount_paise / 100.0, 2) AS amount_inr, payment_mode, is_reversal
    FROM income ORDER BY income_date DESC, id DESC
  `,
  expenses: `
    SELECT reference_code, expense_date, category, title, vendor_name, ROUND(amount_paise / 100.0, 2) AS amount_inr, payment_mode, is_reversal
    FROM expenses ORDER BY expense_date DESC, id DESC
  `,
  commissions: `
    SELECT cm.id, p.policy_number, c.full_name AS customer_name, cm.commission_type,
           ROUND(cm.rate_bps / 100.0, 2) AS rate_percent,
           ROUND(cm.expected_amount_paise / 100.0, 2) AS expected_inr,
           ROUND(cm.received_amount_paise / 100.0, 2) AS received_inr,
           ROUND(cm.pending_amount_paise / 100.0, 2) AS pending_inr,
           cm.status, cm.expected_date, cm.received_date
    FROM commissions cm
    JOIN policies p ON p.id = cm.policy_id
    JOIN customers c ON c.id = p.customer_id
    ORDER BY cm.id DESC
  `,
};

router.get('/export/:dataset', requirePermission(PERMISSIONS.REPORTS_READ), (req, res, next) => {
  try {
    const dataset = String(req.params.dataset || '').toLowerCase();
    const sql = EXPORT_QUERIES[dataset];
    if (!sql) {
      throw badRequest(`Unsupported export dataset. Available: ${Object.keys(EXPORT_QUERIES).join(', ')}`);
    }
    const rows = req.tenant.db.prepare(sql).all();
    const headers = rows.length > 0 ? Object.keys(rows[0]) : ['message'];
    const csv = rows.length > 0 ? toCsv(headers, rows) : 'message\nNo records found';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="bimaledger_${dataset}_${todayIsoDate()}.csv"`);
    return res.status(200).send(csv);
  } catch (err) {
    return next(err);
  }
});

export default router;
