-- Migration: 002_backfill_request_verification_tokens_d1
-- Target:      Cloudflare D1 (production/staging)
-- Description: Safely and repeatably backfill cryptographically random verification_token
--              values for legacy requests lacking one (NULL or ''), without modifying
--              any existing valid tokens or other request columns.
--
-- Pre-checks on D1 before running:
--   1. Confirm 001_add_request_verification_token is applied (`PRAGMA table_info(requests);`).
--   2. Check for any pre-existing duplicate non-empty tokens:
--        SELECT verification_token, COUNT(*) AS cnt
--        FROM requests
--        WHERE verification_token IS NOT NULL AND verification_token != ''
--        GROUP BY verification_token
--        HAVING cnt > 1;
--      If any duplicates are returned, STOP and resolve them before proceeding.
--
-- Safe & Repeatable:
--   - Only updates rows where verification_token IS NULL OR verification_token = ''.
--   - Existing valid non-empty tokens, request IDs, student IDs, quantities, statuses,
--     and dates are untouched.
--   - `lower(hex(randomblob(24)))` generates a 48-char (192-bit) CSPRNG hex token per row.
--
-- Post-check after running:
--   SELECT COUNT(*) AS missing_or_empty_tokens
--   FROM requests
--   WHERE verification_token IS NULL OR verification_token = '';

UPDATE requests
SET verification_token = lower(hex(randomblob(24)))
WHERE verification_token IS NULL OR verification_token = '';

INSERT OR IGNORE INTO schema_migrations (version, applied_at)
VALUES ('002_backfill_request_verification_tokens', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
