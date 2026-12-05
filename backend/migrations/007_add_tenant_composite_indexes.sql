-- Migration: 007_add_tenant_composite_indexes
-- Target:      Local / Isolated SQLite & Future Cloudflare D1 (Phase A)
-- Description: Create composite tenant-scoped indexes across all domain tables and
--              replace global-only unique indexes with tenant-scoped unique indexes.

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_tenant_email
    ON profiles(tenant_id, LOWER(email))
    WHERE email IS NOT NULL AND email != '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_tenant_firebase_uid
    ON profiles(tenant_id, firebase_uid)
    WHERE firebase_uid IS NOT NULL AND firebase_uid != '';

DROP INDEX IF EXISTS idx_requests_verification_token_unique;
CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_tenant_verification_token_unique
    ON requests(tenant_id, verification_token)
    WHERE verification_token IS NOT NULL AND verification_token != '';

DROP INDEX IF EXISTS idx_requests_request_code_unique;
CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_tenant_request_code_unique
    ON requests(tenant_id, request_code)
    WHERE request_code IS NOT NULL AND request_code != '';

DROP INDEX IF EXISTS idx_account_deletion_jobs_active_profile;
CREATE UNIQUE INDEX IF NOT EXISTS idx_account_deletion_jobs_active_profile
    ON account_deletion_jobs(tenant_id, profile_id)
    WHERE status IN ('pending', 'in_progress');

CREATE INDEX IF NOT EXISTS idx_components_tenant_id ON components(tenant_id);
CREATE INDEX IF NOT EXISTS idx_requests_tenant_student_status ON requests(tenant_id, student_id, status);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_tenant_id ON purchase_orders(tenant_id);
CREATE INDEX IF NOT EXISTS idx_notifications_tenant_user ON notifications(tenant_id, user_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_created ON audit_logs(tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_otp_tenant_email ON otp_verifications(tenant_id, email);
CREATE INDEX IF NOT EXISTS idx_suppliers_tenant_gstin ON suppliers(tenant_id, gstin);
CREATE INDEX IF NOT EXISTS idx_purchase_invoices_tenant ON purchase_invoices(tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_purchase_invoice_items_tenant ON purchase_invoice_items(tenant_id, invoice_id);
CREATE INDEX IF NOT EXISTS idx_password_resets_tenant_email ON password_resets(tenant_id, email);

INSERT OR IGNORE INTO schema_migrations (version, applied_at)
VALUES ('007_add_tenant_composite_indexes', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
