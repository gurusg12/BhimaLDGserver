-- Tenant SQLite Schema for BimaLedger LIC Agency Firm
-- Every monetary value is stored in INTEGER paise (1 INR = 100 paise)
-- Commission & interest rates are stored in INTEGER basis points (100 bps = 1.00%)

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('firm_admin', 'manager', 'staff', 'accountant', 'viewer')),
  permissions_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'locked')),
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_code TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  father_or_spouse_name TEXT NOT NULL DEFAULT '',
  dob TEXT NOT NULL DEFAULT '',
  gender TEXT NOT NULL DEFAULT '' CHECK (gender IN ('', 'male', 'female', 'other')),
  phone TEXT NOT NULL,
  alt_phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',
  pincode TEXT NOT NULL DEFAULT '',
  pan_number TEXT NOT NULL DEFAULT '',
  aadhaar_last4 TEXT NOT NULL DEFAULT '',
  occupation TEXT NOT NULL DEFAULT '',
  annual_income_paise INTEGER NOT NULL DEFAULT 0 CHECK (annual_income_paise >= 0),
  kyc_status TEXT NOT NULL DEFAULT 'pending' CHECK (kyc_status IN ('pending', 'verified', 'rejected')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  notes TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS policies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  policy_number TEXT NOT NULL UNIQUE,
  plan_number TEXT NOT NULL DEFAULT '',
  plan_name TEXT NOT NULL,
  plan_type TEXT NOT NULL DEFAULT 'Endowment',
  sum_assured_paise INTEGER NOT NULL CHECK (sum_assured_paise > 0),
  premium_amount_paise INTEGER NOT NULL CHECK (premium_amount_paise > 0),
  gst_paise INTEGER NOT NULL DEFAULT 0 CHECK (gst_paise >= 0),
  total_premium_paise INTEGER NOT NULL CHECK (total_premium_paise > 0),
  premium_mode TEXT NOT NULL DEFAULT 'yearly' CHECK (premium_mode IN ('monthly', 'quarterly', 'half_yearly', 'yearly', 'single')),
  commencement_date TEXT NOT NULL,
  risk_date TEXT NOT NULL DEFAULT '',
  next_due_date TEXT NOT NULL DEFAULT '',
  last_paid_date TEXT NOT NULL DEFAULT '',
  policy_term_years INTEGER NOT NULL DEFAULT 15 CHECK (policy_term_years > 0),
  premium_paying_term_years INTEGER NOT NULL DEFAULT 15 CHECK (premium_paying_term_years > 0),
  maturity_date TEXT NOT NULL DEFAULT '',
  nominee_name TEXT NOT NULL DEFAULT '',
  nominee_relation TEXT NOT NULL DEFAULT '',
  branch_code TEXT NOT NULL DEFAULT '',
  first_year_commission_bps INTEGER NOT NULL DEFAULT 2500 CHECK (first_year_commission_bps >= 0 AND first_year_commission_bps <= 10000),
  renewal_commission_bps INTEGER NOT NULL DEFAULT 500 CHECK (renewal_commission_bps >= 0 AND renewal_commission_bps <= 10000),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'lapsed', 'paid_up', 'matured', 'surrendered', 'claim_settled', 'cancelled')),
  activated_at TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS policy_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  policy_id INTEGER NOT NULL REFERENCES policies(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  old_status TEXT NOT NULL DEFAULT '',
  new_status TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS collections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_number TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  policy_id INTEGER NOT NULL REFERENCES policies(id) ON DELETE RESTRICT,
  due_date TEXT NOT NULL,
  collection_date TEXT NOT NULL,
  premium_paise INTEGER NOT NULL CHECK (premium_paise >= 0),
  late_fee_paise INTEGER NOT NULL DEFAULT 0 CHECK (late_fee_paise >= 0),
  gst_paise INTEGER NOT NULL DEFAULT 0 CHECK (gst_paise >= 0),
  total_amount_paise INTEGER NOT NULL CHECK (total_amount_paise >= 0),
  payment_mode TEXT NOT NULL DEFAULT 'cash' CHECK (payment_mode IN ('cash', 'upi', 'neft', 'cheque', 'card', 'nach', 'online')),
  payment_reference TEXT NOT NULL DEFAULT '',
  remittance_status TEXT NOT NULL DEFAULT 'pending' CHECK (remittance_status IN ('pending', 'remitted', 'verified', 'reversed')),
  remitted_date TEXT NOT NULL DEFAULT '',
  remittance_reference TEXT NOT NULL DEFAULT '',
  is_first_year INTEGER NOT NULL DEFAULT 0 CHECK (is_first_year IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  reversed_by_collection_id INTEGER REFERENCES collections(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  collected_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS commissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  policy_id INTEGER NOT NULL REFERENCES policies(id) ON DELETE RESTRICT,
  collection_id INTEGER REFERENCES collections(id) ON DELETE RESTRICT,
  commission_type TEXT NOT NULL DEFAULT 'renewal' CHECK (commission_type IN ('first_year', 'renewal', 'bonus', 'adjustment')),
  rate_bps INTEGER NOT NULL CHECK (rate_bps >= 0 AND rate_bps <= 10000),
  basis_amount_paise INTEGER NOT NULL CHECK (basis_amount_paise >= 0),
  expected_amount_paise INTEGER NOT NULL CHECK (expected_amount_paise >= 0),
  received_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (received_amount_paise >= 0),
  pending_amount_paise INTEGER NOT NULL CHECK (pending_amount_paise >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'partial', 'received', 'adjusted')),
  expected_date TEXT NOT NULL DEFAULT '',
  received_date TEXT NOT NULL DEFAULT '',
  statement_reference TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS income (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reference_code TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  amount_paise INTEGER NOT NULL,
  income_date TEXT NOT NULL,
  payment_mode TEXT NOT NULL DEFAULT 'bank_transfer',
  linked_commission_id INTEGER REFERENCES commissions(id) ON DELETE SET NULL,
  is_reversal INTEGER NOT NULL DEFAULT 0 CHECK (is_reversal IN (0, 1)),
  reversed_entry_id INTEGER REFERENCES income(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reference_code TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  vendor_name TEXT NOT NULL DEFAULT '',
  amount_paise INTEGER NOT NULL,
  expense_date TEXT NOT NULL,
  payment_mode TEXT NOT NULL DEFAULT 'cash',
  receipt_ref TEXT NOT NULL DEFAULT '',
  is_reversal INTEGER NOT NULL DEFAULT 0 CHECK (is_reversal IN (0, 1)),
  reversed_entry_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_number TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  policy_id INTEGER NOT NULL REFERENCES policies(id) ON DELETE RESTRICT,
  claim_type TEXT NOT NULL CHECK (claim_type IN ('maturity', 'death', 'survival_benefit', 'critical_illness', 'accidental', 'surrender')),
  intimation_date TEXT NOT NULL,
  claim_amount_paise INTEGER NOT NULL CHECK (claim_amount_paise > 0),
  approved_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (approved_amount_paise >= 0),
  status TEXT NOT NULL DEFAULT 'intimated' CHECK (status IN ('intimated', 'documents_pending', 'submitted', 'under_review', 'approved', 'settled', 'rejected')),
  settlement_date TEXT NOT NULL DEFAULT '',
  settlement_reference TEXT NOT NULL DEFAULT '',
  documents_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  handled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS loans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  loan_number TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  policy_id INTEGER NOT NULL REFERENCES policies(id) ON DELETE RESTRICT,
  loan_date TEXT NOT NULL,
  principal_paise INTEGER NOT NULL CHECK (principal_paise > 0),
  annual_interest_rate_bps INTEGER NOT NULL DEFAULT 950 CHECK (annual_interest_rate_bps >= 0),
  interest_accrued_paise INTEGER NOT NULL DEFAULT 0 CHECK (interest_accrued_paise >= 0),
  total_repaid_paise INTEGER NOT NULL DEFAULT 0 CHECK (total_repaid_paise >= 0),
  outstanding_paise INTEGER NOT NULL CHECK (outstanding_paise >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed', 'defaulted')),
  notes TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS repayments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  loan_id INTEGER NOT NULL REFERENCES loans(id) ON DELETE RESTRICT,
  receipt_number TEXT NOT NULL UNIQUE,
  repayment_date TEXT NOT NULL,
  principal_paid_paise INTEGER NOT NULL DEFAULT 0 CHECK (principal_paid_paise >= 0),
  interest_paid_paise INTEGER NOT NULL DEFAULT 0 CHECK (interest_paid_paise >= 0),
  total_paid_paise INTEGER NOT NULL CHECK (total_paid_paise > 0),
  payment_mode TEXT NOT NULL DEFAULT 'upi' CHECK (payment_mode IN ('cash', 'upi', 'neft', 'cheque', 'card', 'online')),
  payment_reference TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS maturity_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  policy_id INTEGER NOT NULL UNIQUE REFERENCES policies(id) ON DELETE RESTRICT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  maturity_date TEXT NOT NULL,
  expected_sum_paise INTEGER NOT NULL CHECK (expected_sum_paise >= 0),
  estimated_bonus_paise INTEGER NOT NULL DEFAULT 0 CHECK (estimated_bonus_paise >= 0),
  total_expected_paise INTEGER NOT NULL CHECK (total_expected_paise >= 0),
  status TEXT NOT NULL DEFAULT 'upcoming' CHECK (status IN ('upcoming', 'documents_requested', 'submitted', 'settled')),
  settled_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (settled_amount_paise >= 0),
  settled_date TEXT NOT NULL DEFAULT '',
  payout_reference TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  policy_id INTEGER REFERENCES policies(id) ON DELETE SET NULL,
  type TEXT NOT NULL DEFAULT 'general' CHECK (type IN ('premium_due', 'overdue', 'maturity', 'claim_update', 'loan_due', 'general')),
  channel TEXT NOT NULL DEFAULT 'in_app' CHECK (channel IN ('in_app', 'sms', 'whatsapp', 'email')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'read', 'archived')),
  due_date TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  read_at TEXT
);

CREATE TABLE IF NOT EXISTS notification_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  notification_id INTEGER REFERENCES notifications(id) ON DELETE CASCADE,
  recipient_name TEXT NOT NULL DEFAULT '',
  recipient_contact TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT 'in_app' CHECK (channel IN ('in_app', 'sms', 'whatsapp', 'email')),
  payload_json TEXT NOT NULL DEFAULT '{}',
  scheduled_for TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  user_email TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL DEFAULT '',
  details_json TEXT NOT NULL DEFAULT '{}',
  ip_address TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_users_role_status ON users(role, status);
CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(full_name);
CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
CREATE INDEX IF NOT EXISTS idx_customers_status ON customers(status, kyc_status);
CREATE INDEX IF NOT EXISTS idx_policies_customer ON policies(customer_id);
CREATE INDEX IF NOT EXISTS idx_policies_status ON policies(status);
CREATE INDEX IF NOT EXISTS idx_policies_due_date ON policies(next_due_date);
CREATE INDEX IF NOT EXISTS idx_policies_maturity_date ON policies(maturity_date);
CREATE INDEX IF NOT EXISTS idx_policy_history_policy ON policy_history(policy_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_collections_policy ON collections(policy_id);
CREATE INDEX IF NOT EXISTS idx_collections_customer ON collections(customer_id);
CREATE INDEX IF NOT EXISTS idx_collections_date ON collections(collection_date DESC);
CREATE INDEX IF NOT EXISTS idx_collections_remittance ON collections(remittance_status);
CREATE INDEX IF NOT EXISTS idx_commissions_status ON commissions(status);
CREATE INDEX IF NOT EXISTS idx_commissions_policy ON commissions(policy_id);
CREATE INDEX IF NOT EXISTS idx_income_date ON income(income_date DESC);
CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date DESC);
CREATE INDEX IF NOT EXISTS idx_claims_status ON claims(status);
CREATE INDEX IF NOT EXISTS idx_loans_status ON loans(status);
CREATE INDEX IF NOT EXISTS idx_repayments_loan ON repayments(loan_id);
CREATE INDEX IF NOT EXISTS idx_maturity_date ON maturity_records(maturity_date);
CREATE INDEX IF NOT EXISTS idx_notifications_status ON notifications(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notification_queue_sched ON notification_queue(status, scheduled_for);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
