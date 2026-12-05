-- Migration: 001_add_request_verification_token
-- Target:      Cloudflare D1 (production/staging)
-- Description: Create schema_migrations tracking table, add verification_token column
--              to requests, create partial unique index (excluding NULL and ''), and
--              record migration version 001_add_request_verification_token.
--
-- IMPORTANT (Cloudflare D1 - NOT conditionally idempotent on its own):
--   Cloudflare D1 / SQLite does NOT support `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`.
--   Do NOT run this file blindly if a previous run was interrupted. Run these preflight
--   checks first:
--     1. Check recorded migrations:
--          SELECT version, applied_at FROM schema_migrations;
--     2. Check existing columns on requests:
--          PRAGMA table_info(requests);
--     3. Check existing index definition:
--          SELECT name, sql FROM sqlite_master
--          WHERE type = 'index' AND tbl_name = 'requests'
--            AND name = 'idx_requests_verification_token_unique';
--     4. Check for duplicate non-empty tokens BEFORE creating the unique index:
--          SELECT verification_token, COUNT(*) AS cnt
--          FROM requests
--          WHERE verification_token IS NOT NULL AND verification_token != ''
--          GROUP BY verification_token
--          HAVING cnt > 1;
--
--   Only execute this full file if `verification_token` is NOT in `PRAGMA table_info(requests)`
--   and no duplicate non-empty tokens exist. Otherwise follow the partial-state recovery
--   procedure in the Round 7 migration runbook.

CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(255) PRIMARY KEY,
    applied_at VARCHAR(255) NOT NULL
);

ALTER TABLE requests ADD COLUMN verification_token VARCHAR(255);

CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_verification_token_unique
    ON requests(verification_token)
    WHERE verification_token IS NOT NULL
      AND verification_token != '';

INSERT OR IGNORE INTO schema_migrations (version, applied_at)
VALUES ('001_add_request_verification_token', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
