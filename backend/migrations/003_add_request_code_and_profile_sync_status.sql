-- Migration: 003_add_request_code_and_profile_sync_status
-- Target:      Cloudflare D1 (production/staging)
-- Description: Add concurrency-safe sequential request_code column + unique partial index
--              on requests, and auth_sync_status TEXT column on profiles for durable
--              Firebase Auth + Firestore synchronization state.
--
-- IMPORTANT (Cloudflare D1 - NOT conditionally idempotent on its own):
--   Run these preflight checks before executing:
--     1. `PRAGMA table_info(requests);` (verify `request_code` presence)
--     2. `PRAGMA table_info(profiles);` (verify `auth_sync_status` presence)
--     3. `SELECT version, applied_at FROM schema_migrations;`
--     4. `SELECT request_code, COUNT(*) AS cnt FROM requests WHERE request_code IS NOT NULL AND request_code != '' GROUP BY request_code HAVING cnt > 1;`
--
--   Partial-state recovery:
--     - If `request_code` exists but index is missing: run only CREATE UNIQUE INDEX + remaining statements.
--     - If `requests.request_code` + index exist, `profiles.auth_sync_status` missing: run only `ALTER TABLE profiles ADD COLUMN auth_sync_status TEXT;` + INSERT INTO schema_migrations.
--     - If all columns/index exist but `003` is not in schema_migrations: run only INSERT OR IGNORE INTO schema_migrations.

ALTER TABLE requests ADD COLUMN request_code VARCHAR(255);

CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_request_code_unique
    ON requests(request_code)
    WHERE request_code IS NOT NULL
      AND request_code != '';

ALTER TABLE profiles ADD COLUMN auth_sync_status TEXT;

INSERT OR IGNORE INTO schema_migrations (version, applied_at)
VALUES ('003_add_request_code_and_profile_sync_status', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
