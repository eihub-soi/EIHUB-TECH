-- Non-destructive staging schema alignment for eihub-tech-staging (NO DROP TABLE, preserves all existing rows).
-- Verified via PRAGMA/sqlite_master on 2026-12-09: ONLY `profiles` and `requests` pre-dated multi-tenant `tenant_id`.
-- All other tables (components, purchase_orders, notifications, audit_logs, otp_verifications, account_deletion_jobs)
-- already contain `tenant_id` from 0001_track_a_local_schema.sql.

ALTER TABLE profiles ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'tenant_kgisl_eihub';
ALTER TABLE profiles ADD COLUMN department TEXT DEFAULT 'SOI';
ALTER TABLE profiles ADD COLUMN roll_number TEXT;
ALTER TABLE profiles ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';

ALTER TABLE requests ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'tenant_kgisl_eihub';
ALTER TABLE requests ADD COLUMN items_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE requests ADD COLUMN purpose TEXT DEFAULT '';
ALTER TABLE requests ADD COLUMN remarks TEXT DEFAULT '';
ALTER TABLE requests ADD COLUMN approved_by TEXT;
ALTER TABLE requests ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
ALTER TABLE requests ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
