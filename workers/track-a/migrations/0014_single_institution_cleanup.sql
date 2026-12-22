-- Migration 0014: Single-Institution Cleanup
-- Preserves all user, inventory, purchase, request, return, stock_entries, notification, and audit data.
-- Removes multi-tenant & platform-only tables and tenant_id columns/indexes.

-- 1. Migrate active lab_settings into single-institution app_settings
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO app_settings (key, value_json, updated_at)
SELECT 'lab_settings', value_json, updated_at
FROM platform_settings
WHERE key LIKE 'lab_settings:%'
ORDER BY updated_at DESC
LIMIT 1;

-- 2. Drop obsolete multi-tenant & platform tables
DROP TABLE IF EXISTS tenant_domains;
DROP TABLE IF EXISTS tenant_files;
DROP TABLE IF EXISTS tenant_plans;
DROP TABLE IF EXISTS tenant_roles;
DROP TABLE IF EXISTS tenant_settings;
DROP TABLE IF EXISTS tenant_websites;
DROP TABLE IF EXISTS tenants;
DROP TABLE IF EXISTS platform_admins;
DROP TABLE IF EXISTS platform_audit_logs;
DROP TABLE IF EXISTS platform_settings;

-- 3. Drop tenant_id-dependent indexes on retained tables
DROP INDEX IF EXISTS idx_academic_years_tenant_active;
DROP INDEX IF EXISTS idx_academic_years_tenant_norm_unique;
DROP INDEX IF EXISTS idx_account_deletion_jobs_active_profile;
DROP INDEX IF EXISTS idx_audit_logs_tenant_created;
DROP INDEX IF EXISTS idx_batches_tenant_active;
DROP INDEX IF EXISTS idx_batches_tenant_years_dept_unique;
DROP INDEX IF EXISTS idx_components_tenant_active;
DROP INDEX IF EXISTS idx_components_tenant_created_at;
DROP INDEX IF EXISTS idx_components_tenant_id;
DROP INDEX IF EXISTS idx_departments_tenant_active;
DROP INDEX IF EXISTS idx_departments_tenant_norm_unique;
DROP INDEX IF EXISTS idx_email_logs_tenant;
DROP INDEX IF EXISTS idx_notifications_tenant_user;
DROP INDEX IF EXISTS idx_notifications_tenant_user_created_at;
DROP INDEX IF EXISTS idx_otp_tenant_email;
DROP INDEX IF EXISTS idx_profiles_tenant_created_at;
DROP INDEX IF EXISTS idx_profiles_tenant_email;
DROP INDEX IF EXISTS idx_profiles_tenant_firebase_uid;
DROP INDEX IF EXISTS idx_account_del_op_tenant;
DROP INDEX IF EXISTS idx_audit_logs_tenant_created;
DROP INDEX IF EXISTS idx_email_logs_tenant_created;
DROP INDEX IF EXISTS idx_otp_verifications_tenant_email;
DROP INDEX IF EXISTS idx_profiles_tenant_email;
DROP INDEX IF EXISTS idx_profiles_tenant_fbuid;
DROP INDEX IF EXISTS idx_profiles_tenant_role;
DROP INDEX IF EXISTS idx_requests_tenant_code;
DROP INDEX IF EXISTS idx_purchase_invoice_items_tenant;
DROP INDEX IF EXISTS idx_purchase_invoices_tenant;
DROP INDEX IF EXISTS idx_purchase_orders_tenant_created_at;
DROP INDEX IF EXISTS idx_purchase_orders_tenant_id;
DROP INDEX IF EXISTS idx_request_items_tenant_component;
DROP INDEX IF EXISTS idx_request_items_tenant_req;
DROP INDEX IF EXISTS idx_requests_tenant_component;
DROP INDEX IF EXISTS idx_requests_tenant_created;
DROP INDEX IF EXISTS idx_requests_tenant_request_code_unique;
DROP INDEX IF EXISTS idx_requests_tenant_requested_at;
DROP INDEX IF EXISTS idx_requests_tenant_return_requested_at;
DROP INDEX IF EXISTS idx_requests_tenant_student_created;
DROP INDEX IF EXISTS idx_requests_tenant_student_requested_at;
DROP INDEX IF EXISTS idx_requests_tenant_student_status;
DROP INDEX IF EXISTS idx_requests_tenant_verification_token_unique;
DROP INDEX IF EXISTS idx_return_request_items_ret;
DROP INDEX IF EXISTS idx_return_request_items_tenant_component;
DROP INDEX IF EXISTS idx_return_requests_tenant_orig;
DROP INDEX IF EXISTS idx_return_requests_tenant_student_submitted_at;
DROP INDEX IF EXISTS idx_return_requests_tenant_submitted_at;
DROP INDEX IF EXISTS idx_stock_entries_tenant_comp;
DROP INDEX IF EXISTS idx_stock_entries_tenant_created;
DROP INDEX IF EXISTS idx_stock_entries_tenant_tx;
DROP INDEX IF EXISTS idx_stock_entries_tenant_type;

-- 4. Remove tenant_id columns from retained tables
CREATE TABLE IF NOT EXISTS purchase_invoices (
  id VARCHAR(255) PRIMARY KEY,
  invoice_number VARCHAR(255) NOT NULL DEFAULT '',
  tenant_id VARCHAR(64) NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS purchase_invoice_items (
  id VARCHAR(255) PRIMARY KEY,
  invoice_id VARCHAR(255) NOT NULL DEFAULT '',
  item_name VARCHAR(255) NOT NULL DEFAULT '',
  quantity INTEGER NOT NULL DEFAULT 0,
  unit_price REAL NOT NULL DEFAULT 0,
  total_amount REAL NOT NULL DEFAULT 0,
  tenant_id VARCHAR(64) NOT NULL DEFAULT ''
);

ALTER TABLE academic_years DROP COLUMN tenant_id;
ALTER TABLE account_deletion_jobs DROP COLUMN tenant_id;
ALTER TABLE audit_logs DROP COLUMN tenant_id;
ALTER TABLE batches DROP COLUMN tenant_id;
ALTER TABLE components DROP COLUMN tenant_id;
ALTER TABLE departments DROP COLUMN tenant_id;
ALTER TABLE email_logs DROP COLUMN tenant_id;
ALTER TABLE notifications DROP COLUMN tenant_id;
ALTER TABLE otp_verifications DROP COLUMN tenant_id;
ALTER TABLE profiles DROP COLUMN tenant_id;
ALTER TABLE purchase_invoice_items DROP COLUMN tenant_id;
ALTER TABLE purchase_invoices DROP COLUMN tenant_id;
ALTER TABLE purchase_orders DROP COLUMN tenant_id;
ALTER TABLE request_items DROP COLUMN tenant_id;
ALTER TABLE requests DROP COLUMN tenant_id;
ALTER TABLE return_request_items DROP COLUMN tenant_id;
ALTER TABLE return_requests DROP COLUMN tenant_id;
ALTER TABLE stock_entries DROP COLUMN tenant_id;

-- 5. Recreate clean single-institution indexes
CREATE INDEX IF NOT EXISTS idx_academic_years_active ON academic_years (is_active, display_order);
CREATE UNIQUE INDEX IF NOT EXISTS idx_academic_years_norm_unique ON academic_years (normalized_name);
CREATE UNIQUE INDEX IF NOT EXISTS idx_account_deletion_jobs_active_profile ON account_deletion_jobs (profile_id) WHERE status IN ('pending', 'in_progress');
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at);
CREATE INDEX IF NOT EXISTS idx_batches_active ON batches (is_active, start_year DESC, end_year DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_batches_years_dept_unique ON batches (start_year, end_year, COALESCE(department_id, ''));
CREATE INDEX IF NOT EXISTS idx_components_active_name ON components (is_active, name);
CREATE INDEX IF NOT EXISTS idx_components_created_at ON components (created_at);
CREATE INDEX IF NOT EXISTS idx_departments_active ON departments (is_active, name);
CREATE UNIQUE INDEX IF NOT EXISTS idx_departments_norm_unique ON departments (normalized_name);
CREATE INDEX IF NOT EXISTS idx_email_logs_created ON email_logs (created_at);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_otp_email ON otp_verifications (email, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_profiles_email ON profiles (email);
CREATE INDEX IF NOT EXISTS idx_profiles_firebase_uid ON profiles (firebase_uid);
CREATE INDEX IF NOT EXISTS idx_profiles_role ON profiles (role);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_created_at ON purchase_orders (created_at);
CREATE INDEX IF NOT EXISTS idx_request_items_req ON request_items (request_id);
CREATE INDEX IF NOT EXISTS idx_request_items_component ON request_items (component_id);
CREATE INDEX IF NOT EXISTS idx_requests_student_created ON requests (student_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_requests_status ON requests (status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_request_code_unique ON requests (request_code);
CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_verification_token_unique ON requests (verification_token);
CREATE INDEX IF NOT EXISTS idx_return_request_items_ret ON return_request_items (return_request_id);
CREATE INDEX IF NOT EXISTS idx_return_requests_orig ON return_requests (original_request_id);
CREATE INDEX IF NOT EXISTS idx_stock_entries_created ON stock_entries (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_stock_entries_tx ON stock_entries (transaction_id, created_at DESC);
