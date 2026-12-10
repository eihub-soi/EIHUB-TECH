-- Local additive migration aligning account_deletion_jobs with Worker & FastAPI retry/lease fields
ALTER TABLE account_deletion_jobs ADD COLUMN op_id TEXT;
ALTER TABLE account_deletion_jobs ADD COLUMN firebase_uid TEXT;
ALTER TABLE account_deletion_jobs ADD COLUMN deletion_mode TEXT NOT NULL DEFAULT 'soft';
ALTER TABLE account_deletion_jobs ADD COLUMN requires_auth_cleanup INTEGER NOT NULL DEFAULT 1;
ALTER TABLE account_deletion_jobs ADD COLUMN requires_firestore_cleanup INTEGER NOT NULL DEFAULT 0;
ALTER TABLE account_deletion_jobs ADD COLUMN auth_done INTEGER NOT NULL DEFAULT 0;
ALTER TABLE account_deletion_jobs ADD COLUMN firestore_done INTEGER NOT NULL DEFAULT 0;
ALTER TABLE account_deletion_jobs ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 5;
ALTER TABLE account_deletion_jobs ADD COLUMN worker_token TEXT;
ALTER TABLE account_deletion_jobs ADD COLUMN lease_expires_at TEXT;
ALTER TABLE account_deletion_jobs ADD COLUMN next_retry_at TEXT;
ALTER TABLE account_deletion_jobs ADD COLUMN last_error_category TEXT;
CREATE INDEX IF NOT EXISTS idx_account_del_op_tenant ON account_deletion_jobs(op_id, tenant_id);
