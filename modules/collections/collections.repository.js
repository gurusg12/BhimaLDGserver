export function findCollections(db, { search = '', remittanceStatus = '', status = '', policyId = null, customerId = null, fromDate = '', toDate = '', limit = 20, offset = 0 }) {
  const conds = [];
  const params = [];

  if (search) {
    conds.push('(col.receipt_number LIKE ? OR p.policy_number LIKE ? OR c.full_name LIKE ? OR col.payment_reference LIKE ?)');
    const q = `%${search.trim()}%`;
    params.push(q, q, q, q);
  }
  if (remittanceStatus) {
    conds.push('col.remittance_status = ?');
    params.push(remittanceStatus);
  }
  if (status) {
    conds.push('col.status = ?');
    params.push(status);
  }
  if (policyId) {
    conds.push('col.policy_id = ?');
    params.push(Number(policyId));
  }
  if (customerId) {
    conds.push('col.customer_id = ?');
    params.push(Number(customerId));
  }
  if (fromDate) {
    conds.push('col.collection_date >= ?');
    params.push(fromDate);
  }
  if (toDate) {
    conds.push('col.collection_date <= ?');
    params.push(toDate);
  }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const total = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM collections col
    JOIN policies p ON p.id = col.policy_id
    JOIN customers c ON c.id = col.customer_id
    ${where}
  `).get(...params).cnt;

  const items = db.prepare(`
    SELECT col.*,
           p.policy_number, p.plan_name, p.premium_mode,
           c.full_name AS customer_name, c.customer_code, c.phone AS customer_phone,
           u.full_name AS collector_name
    FROM collections col
    JOIN policies p ON p.id = col.policy_id
    JOIN customers c ON c.id = col.customer_id
    LEFT JOIN users u ON u.id = col.collected_by
    ${where}
    ORDER BY col.collection_date DESC, col.id DESC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset);

  const aggregates = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN col.status = 'posted' THEN col.total_amount_paise ELSE 0 END), 0) AS totalPostedPaise,
      COALESCE(SUM(CASE WHEN col.status = 'posted' AND col.remittance_status = 'pending' THEN col.total_amount_paise ELSE 0 END), 0) AS pendingRemittancePaise,
      COALESCE(SUM(CASE WHEN col.status = 'posted' AND col.remittance_status IN ('remitted','verified') THEN col.total_amount_paise ELSE 0 END), 0) AS remittedPaise
    FROM collections col
    JOIN policies p ON p.id = col.policy_id
    JOIN customers c ON c.id = col.customer_id
    ${where}
  `).get(...params);

  return { items, total, aggregates };
}

export function findCollectionById(db, id) {
  return db.prepare(`
    SELECT col.*,
           p.policy_number, p.plan_name, p.plan_number, p.premium_mode, p.next_due_date,
           c.full_name AS customer_name, c.customer_code, c.phone AS customer_phone, c.address AS customer_address, c.city AS customer_city,
           u.full_name AS collector_name
    FROM collections col
    JOIN policies p ON p.id = col.policy_id
    JOIN customers c ON c.id = col.customer_id
    LEFT JOIN users u ON u.id = col.collected_by
    WHERE col.id = ?
  `).get(id);
}

export function generateNextReceiptNumber(db) {
  const settingRow = db.prepare("SELECT value_json FROM settings WHERE key = 'receipt_prefix'").get();
  let prefix = 'RCP';
  if (settingRow) {
    try {
      prefix = JSON.parse(settingRow.value_json) || 'RCP';
    } catch {
      prefix = 'RCP';
    }
  }
  const row = db.prepare('SELECT MAX(id) AS maxId FROM collections').get();
  const next = (row?.maxId || 0) + 1;
  return `${prefix}-${String(next).padStart(5, '0')}`;
}
