-- Migration: 006_add_tenant_id_and_rebuild_profiles
-- Target:      Local / Isolated SQLite & Future Cloudflare D1 (Phase A)
-- Description: Rebuild profiles to remove global inline email UNIQUE constraint while preserving
--              all 16 columns and existing rows under tenant_kgisl_eihub; add tenant_id and
--              backfill all domain tables including historical password_resets.

CREATE TABLE IF NOT EXISTS profiles_new (
    id VARCHAR(255) PRIMARY KEY,
    tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub',
    firebase_uid VARCHAR(255),
    email VARCHAR(255),
    full_name VARCHAR(255),
    role VARCHAR(255),
    department VARCHAR(255),
    phone VARCHAR(255),
    register_number VARCHAR(255),
    roll_number VARCHAR(255),
    institution VARCHAR(255),
    year_of_study VARCHAR(255),
    faculty_id VARCHAR(255),
    username VARCHAR(255),
    is_active INTEGER DEFAULT 1,
    auth_sync_status VARCHAR(64),
    created_at VARCHAR(255),
    updated_at VARCHAR(255)
);

INSERT INTO profiles_new (
    id, tenant_id, firebase_uid, email, full_name, role, department, phone,
    register_number, roll_number, institution, year_of_study, faculty_id,
    username, is_active, auth_sync_status, created_at, updated_at
)
SELECT
    id, 'tenant_kgisl_eihub', firebase_uid, email, full_name, role, department, phone,
    register_number, roll_number, institution, year_of_study, faculty_id,
    username, is_active, auth_sync_status, created_at, updated_at
FROM profiles;

DROP TABLE profiles;
ALTER TABLE profiles_new RENAME TO profiles;

ALTER TABLE components ADD COLUMN tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub';
ALTER TABLE requests ADD COLUMN tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub';
ALTER TABLE purchase_orders ADD COLUMN tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub';
ALTER TABLE notifications ADD COLUMN tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub';
ALTER TABLE reminder_logs ADD COLUMN tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub';
ALTER TABLE audit_logs ADD COLUMN tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub';
ALTER TABLE otp_verifications ADD COLUMN tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub';
ALTER TABLE suppliers ADD COLUMN tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub';
ALTER TABLE purchase_invoices ADD COLUMN tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub';
ALTER TABLE purchase_invoice_items ADD COLUMN tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub';
ALTER TABLE account_deletion_jobs ADD COLUMN tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub';
ALTER TABLE password_resets ADD COLUMN tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub';

INSERT OR IGNORE INTO schema_migrations (version, applied_at)
VALUES ('006_add_tenant_id_and_rebuild_profiles', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
