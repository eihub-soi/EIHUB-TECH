-- Migration 0007: Worker schema parity (missing profile columns + performance indexes)
-- Safe for fresh local/staging Worker D1 initialization. Do NOT run against production without authorization.

ALTER TABLE profiles ADD COLUMN phone TEXT;
ALTER TABLE profiles ADD COLUMN register_number TEXT;
ALTER TABLE profiles ADD COLUMN institution TEXT;
ALTER TABLE profiles ADD COLUMN year_of_study TEXT;
ALTER TABLE profiles ADD COLUMN faculty_id TEXT;
ALTER TABLE profiles ADD COLUMN username TEXT;
ALTER TABLE profiles ADD COLUMN auth_sync_status TEXT DEFAULT 'synced';

CREATE INDEX IF NOT EXISTS idx_profiles_tenant_fbuid ON profiles(tenant_id, firebase_uid);
CREATE INDEX IF NOT EXISTS idx_profiles_tenant_email ON profiles(tenant_id, email);
CREATE INDEX IF NOT EXISTS idx_profiles_tenant_role ON profiles(tenant_id, role);
CREATE INDEX IF NOT EXISTS idx_requests_tenant_code ON requests(tenant_id, request_code);
CREATE INDEX IF NOT EXISTS idx_requests_tenant_created ON requests(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_requests_tenant_student_created ON requests(tenant_id, student_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_requests_tenant_component ON requests(tenant_id, component_id);
CREATE INDEX IF NOT EXISTS idx_request_items_tenant_component ON request_items(tenant_id, component_id);
CREATE INDEX IF NOT EXISTS idx_return_request_items_tenant_component ON return_request_items(tenant_id, component_id);
CREATE INDEX IF NOT EXISTS idx_edge_nonces_expires ON edge_nonces(expires_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_created ON audit_logs(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_logs_tenant_created ON email_logs(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tenant_files_tenant_created ON tenant_files(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tenant_roles_tenant_key ON tenant_roles(tenant_id, role_key);
CREATE INDEX IF NOT EXISTS idx_otp_verifications_tenant_email ON otp_verifications(tenant_id, email);
CREATE INDEX IF NOT EXISTS idx_tenant_domains_tenant ON tenant_domains(tenant_id);
