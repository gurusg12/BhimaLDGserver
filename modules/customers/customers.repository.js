export function findCustomers(db, { search = '', status = '', kycStatus = '', limit = 20, offset = 0 }) {
  const conds = [];
  const params = [];

  if (search) {
    conds.push('(c.full_name LIKE ? OR c.customer_code LIKE ? OR c.phone LIKE ? OR c.email LIKE ? OR c.pan_number LIKE ?)');
    const q = `%${search.trim()}%`;
    params.push(q, q, q, q, q);
  }
  if (status) {
    conds.push('c.status = ?');
    params.push(status);
  }
  if (kycStatus) {
    conds.push('c.kyc_status = ?');
    params.push(kycStatus);
  }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM customers c ${where}`).get(...params).cnt;
  const items = db.prepare(`
    SELECT c.*,
           (SELECT COUNT(*) FROM policies p WHERE p.customer_id = c.id) AS policy_count,
           (SELECT COALESCE(SUM(p.sum_assured_paise), 0) FROM policies p WHERE p.customer_id = c.id AND p.status = 'active') AS active_sum_assured_paise
    FROM customers c
    ${where}
    ORDER BY c.id DESC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset);

  return { items, total };
}

export function findCustomerById(db, id) {
  return db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
}

export function getNextCustomerCode(db) {
  const row = db.prepare('SELECT MAX(id) AS maxId FROM customers').get();
  const next = (row?.maxId || 0) + 1;
  return `CUST-${String(next).padStart(4, '0')}`;
}

export function insertCustomer(db, record) {
  const info = db.prepare(`
    INSERT INTO customers (
      customer_code, full_name, father_or_spouse_name, dob, gender, phone, alt_phone, email,
      address, city, state, pincode, pan_number, aadhaar_last4, occupation,
      annual_income_paise, kyc_status, status, notes, created_by
    ) VALUES (
      @customer_code, @full_name, @father_or_spouse_name, @dob, @gender, @phone, @alt_phone, @email,
      @address, @city, @state, @pincode, @pan_number, @aadhaar_last4, @occupation,
      @annual_income_paise, @kyc_status, @status, @notes, @created_by
    )
  `).run(record);
  return findCustomerById(db, info.lastInsertRowid);
}

export function updateCustomerById(db, id, fields) {
  const sets = [];
  const params = [];
  for (const [col, val] of Object.entries(fields)) {
    sets.push(`${col} = ?`);
    params.push(val);
  }
  if (sets.length === 0) return findCustomerById(db, id);
  sets.push("updated_at = datetime('now')");
  params.push(id);
  db.prepare(`UPDATE customers SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return findCustomerById(db, id);
}

export function getCustomerDependencies(db, customerId) {
  return {
    policies: db.prepare('SELECT COUNT(*) AS cnt FROM policies WHERE customer_id = ?').get(customerId).cnt,
    collections: db.prepare('SELECT COUNT(*) AS cnt FROM collections WHERE customer_id = ?').get(customerId).cnt,
    claims: db.prepare('SELECT COUNT(*) AS cnt FROM claims WHERE customer_id = ?').get(customerId).cnt,
    loans: db.prepare('SELECT COUNT(*) AS cnt FROM loans WHERE customer_id = ?').get(customerId).cnt,
  };
}

export function deleteCustomerById(db, customerId) {
  db.prepare('DELETE FROM customers WHERE id = ?').run(customerId);
}

export function getCustomerProfileRelations(db, customerId) {
  const policies = db.prepare(`
    SELECT * FROM policies WHERE customer_id = ? ORDER BY id DESC
  `).all(customerId);

  const collections = db.prepare(`
    SELECT col.*, p.policy_number, p.plan_name
    FROM collections col
    JOIN policies p ON p.id = col.policy_id
    WHERE col.customer_id = ?
    ORDER BY col.collection_date DESC, col.id DESC
    LIMIT 50
  `).all(customerId);

  const claims = db.prepare(`
    SELECT cl.*, p.policy_number
    FROM claims cl
    JOIN policies p ON p.id = cl.policy_id
    WHERE cl.customer_id = ?
    ORDER BY cl.id DESC
  `).all(customerId);

  const loans = db.prepare(`
    SELECT l.*, p.policy_number
    FROM loans l
    JOIN policies p ON p.id = l.policy_id
    WHERE l.customer_id = ?
    ORDER BY l.id DESC
  `).all(customerId);

  return { policies, collections, claims, loans };
}
