-- Migration: 004_add_account_deletion_recovery
-- Target:      Cloudflare D1 (production/staging) & local SQLite
-- Description: Ensure schema_migrations ledger exists, add durable account_deletion_jobs
--              table with CHECK constraints and indexes for recoverable cross-service
--              account deletion cleanup (Firebase Auth + Firestore) after D1 deletion.

CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(255) PRIMARY KEY,
    applied_at VARCHAR(255) NOT NULL
);

CREATE TABLE IF NOT EXISTS account_deletion_jobs (
    op_id VARCHAR(255) PRIMARY KEY,
    profile_id VARCHAR(255) NOT NULL,
    firebase_uid VARCHAR(255) NOT NULL DEFAULT '',
    deletion_mode VARCHAR(32) NOT NULL DEFAULT 'delete' CHECK (deletion_mode IN ('delete', 'deactivate')),
    requires_auth_cleanup INTEGER NOT NULL DEFAULT 1,
    requires_firestore_cleanup INTEGER NOT NULL DEFAULT 1,
    auth_done INTEGER NOT NULL DEFAULT 0,
    firestore_done INTEGER NOT NULL DEFAULT 0,
    status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'exhausted')),
    worker_token VARCHAR(255),
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    next_retry_at VARCHAR(255),
    lease_expires_at VARCHAR(255),
    last_error_category VARCHAR(128),
    created_at VARCHAR(255) NOT NULL,
    updated_at VARCHAR(255) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_account_deletion_jobs_status_next_retry
    ON account_deletion_jobs(status, next_retry_at);

CREATE INDEX IF NOT EXISTS idx_account_deletion_jobs_profile_id
    ON account_deletion_jobs(profile_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_account_deletion_jobs_active_profile
    ON account_deletion_jobs(profile_id)
    WHERE status IN ('pending', 'in_progress');

INSERT OR IGNORE INTO schema_migrations (version, applied_at)
VALUES ('004_add_account_deletion_recovery', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
