export function findPolicies(db, { search = '', status = '', customerId = null, mode = '', dueBefore = '', limit = 20, offset = 0 }) {
  const conds = [];
  const params = [];

  if (search) {
    conds.push('(p.policy_number LIKE ? OR p.plan_name LIKE ? OR p.plan_number LIKE ? OR c.full_name LIKE ? OR c.phone LIKE ?)');
    const q = `%${search.trim()}%`;
    params.push(q, q, q, q, q);
  }
  if (status) {
    conds.push('p.status = ?');
    params.push(status);
  }
  if (customerId) {
    conds.push('p.customer_id = ?');
    params.push(Number(customerId));
  }
  if (mode) {
    conds.push('p.premium_mode = ?');
    params.push(mode);
  }
  if (dueBefore) {
    conds.push("p.next_due_date != '' AND p.next_due_date <= ?");
    params.push(dueBefore);
  }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const total = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM policies p
    JOIN customers c ON c.id = p.customer_id
    ${where}
  `).get(...params).cnt;

  const items = db.prepare(`
    SELECT p.*, c.full_name AS customer_name, c.customer_code, c.phone AS customer_phone
    FROM policies p
    JOIN customers c ON c.id = p.customer_id
    ${where}
    ORDER BY p.id DESC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset);

  return { items, total };
}

export function findPolicyById(db, id) {
  return db.prepare(`
    SELECT p.*, c.full_name AS customer_name, c.customer_code, c.phone AS customer_phone, c.email AS customer_email
    FROM policies p
    JOIN customers c ON c.id = p.customer_id
    WHERE p.id = ?
  `).get(id);
}

export function insertPolicyHistory(db, { policyId, eventType, oldStatus = '', newStatus = '', summary, details = {}, actorId = null }) {
  db.prepare(`
    INSERT INTO policy_history (policy_id, event_type, old_status, new_status, summary, details_json, actor_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(policyId, eventType, oldStatus, newStatus, summary, JSON.stringify(details), actorId);
}

export function getPolicyDetailRelations(db, policyId) {
  const history = db.prepare(`
    SELECT h.*, u.full_name AS actor_name
    FROM policy_history h
    LEFT JOIN users u ON u.id = h.actor_id
    WHERE h.policy_id = ?
    ORDER BY h.id DESC
  `).all(policyId);

  const collections = db.prepare(`
    SELECT * FROM collections WHERE policy_id = ? ORDER BY collection_date DESC, id DESC
  `).all(policyId);

  const commissions = db.prepare(`
    SELECT * FROM commissions WHERE policy_id = ? ORDER BY id DESC
  `).all(policyId);

  const claims = db.prepare(`
    SELECT * FROM claims WHERE policy_id = ? ORDER BY id DESC
  `).all(policyId);

  const loans = db.prepare(`
    SELECT * FROM loans WHERE policy_id = ? ORDER BY id DESC
  `).all(policyId);

  const maturity = db.prepare(`
    SELECT * FROM maturity_records WHERE policy_id = ?
  `).get(policyId) || null;

  return { history, collections, commissions, claims, loans, maturity };
}
