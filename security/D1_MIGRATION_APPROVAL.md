# EI HUB TECH — Cloudflare D1 Production Migration Approval Document

**Status:** **EXECUTED & VERIFIED (OWNER APPROVED)**  
**Live Production D1 Migrated:** **YES** (`001`–`004` applied on `2026-12-04T17:03:05Z–17:03:11Z` after verified backup)

---

## 1. Database Identity

- **Live Cloudflare Database Name:** `ei-hub-soi` (verified via `npx wrangler d1 list`; note `wrangler.toml` lists `database_name = "ei-hub-db"` for the same UUID)
- **Database ID:** `ecf93e46-708d-44ca-885f-ffc169f0fce5` (`ENV_ID_MATCHES_APPROVED: True`)
- **Binding:** `DB`

---

## 2. Current Production Schema Status (Read-Only Inspection)

- **Migration Ledger (`schema_migrations`):** Does **not** exist yet (`ledger_exists: False`, `recorded_versions: []`).
- **Missing Base Tables:** None (`missing_base_tables: []` — all 11 application base tables present).
- **Schema Inconsistencies:** None (`inconsistencies: []`, `safe_to_apply: True`).
- **Pending Migrations (in strict order):**
  1. `001_add_request_verification_token`
  2. `002_backfill_request_verification_tokens_d1`
  3. `003_add_request_code_and_profile_sync_status`
  4. `004_add_account_deletion_recovery`
- **Live Table Row Counts (Observed 2026-12-04):**
  - `profiles`: **178** (columns do not yet include `auth_sync_status`)
  - `requests`: **1** (columns do not yet include `verification_token`, `request_code`)
  - `components`: **18**, `purchase_orders`: **17**, `notifications`: **8**, `audit_logs`: **18**, `purchase_invoices`: **3**, `purchase_invoice_items`: **16**, `reminder_logs`: **0**, `otp_verifications`: **0**, `suppliers`: **0**

---

## 3. Backup Verification

- **Backup File:** `backups/eihub-d1-backup-2026-12-04.sql` (138,219 bytes; previous backups in `backups/` preserved untouched)
- **Export Command:** `npx wrangler d1 export ei-hub-db --remote --output="backups/eihub-d1-backup-2026-12-04.sql"` (`EXPORT_EXIT=0`)
- **Restore & Dry-Migration Verification (Isolated `:memory:` SQLite):**
  - `executescript(...)` loaded **12 tables**, `requests = 1`, `profiles = 178` (`RESTORE_OK`).
  - Executing `001 -> 002 -> 003 -> 004` + `_verify_sqlite_ledger_and_postconditions()` on the isolated `:memory:` copy succeeded: `True True 1 True True` (1 request backfilled cleanly).

---

## 4. Detailed Explanation of the Four Migrations

1. **`001_add_request_verification_token`** (`backend/migrations/001_add_request_verification_token.sql`)
   - **Tables Affected:** `schema_migrations` (created), `requests` (altered).
   - **Changes:** `ALTER TABLE requests ADD COLUMN verification_token VARCHAR(255)`, creates partial unique index `idx_requests_verification_token_unique ON requests(verification_token) WHERE verification_token IS NOT NULL AND verification_token != ''`, records `001` in `schema_migrations`.
   - **Data Impact:** Existing 1 `requests` row gets `NULL` for `verification_token`; no rows deleted or overwritten.
   - **Foreign Keys:** None added or altered.
2. **`002_backfill_request_verification_tokens_d1`** (`backend/migrations/002_backfill_request_verification_tokens_d1.sql` / `migrate.py`)
   - **Tables Affected:** `requests`, `schema_migrations`.
   - **Changes:** Generates a unique CSPRNG token for every row where `verification_token IS NULL OR verification_token = ''`, verifies zero `NULL`/empty and zero duplicate tokens remain, then records `002` in `schema_migrations`.
   - **Data Impact:** Updates **1** existing `requests` row (`verification_token` only); preserves all existing non-empty tokens and all other columns.
3. **`003_add_request_code_and_profile_sync_status`** (`backend/migrations/003_add_request_code_and_profile_sync_status.sql`)
   - **Tables Affected:** `requests`, `profiles`, `schema_migrations`.
   - **Changes:** `ALTER TABLE requests ADD COLUMN request_code VARCHAR(255)`, creates partial unique index `idx_requests_request_code_unique ON requests(request_code) WHERE request_code IS NOT NULL AND request_code != ''`, `ALTER TABLE profiles ADD COLUMN auth_sync_status TEXT`, records `003` in `schema_migrations`.
   - **Data Impact:** Existing 1 `requests` row (`request_code = NULL`) and 178 `profiles` rows (`auth_sync_status = NULL`) are preserved untouched.
4. **`004_add_account_deletion_recovery`** (`backend/migrations/004_add_account_deletion_recovery.sql`)
   - **Tables Affected:** `account_deletion_jobs` (new table), `schema_migrations`.
   - **Changes:** Creates `account_deletion_jobs` (`op_id` PK, `CHECK` constraints on `deletion_mode` and `status`), creates 3 indexes (`idx_account_deletion_jobs_status_next_retry`, `idx_account_deletion_jobs_profile_id`, `idx_account_deletion_jobs_active_profile`), records `004` in `schema_migrations`.
   - **Data Impact:** Zero impact on existing tables or rows (additive table only).

---

## 5. Pre-Migration & Post-Migration Verification SQL

### Pre-Migration Checks (Read-Only)
```sql
SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;
PRAGMA table_info(requests);
PRAGMA table_info(profiles);
```

### Post-Migration Checks (Read-Only)
```sql
SELECT version, applied_at FROM schema_migrations ORDER BY version;
SELECT COUNT(*) AS missing_tokens FROM requests WHERE verification_token IS NULL OR verification_token = '';
SELECT COUNT(*) AS dup_tokens FROM (SELECT verification_token FROM requests WHERE verification_token IS NOT NULL AND verification_token != '' GROUP BY verification_token HAVING COUNT(*) > 1);
SELECT COUNT(*) AS dup_codes FROM (SELECT request_code FROM requests WHERE request_code IS NOT NULL AND request_code != '' GROUP BY request_code HAVING COUNT(*) > 1);
PRAGMA table_info(account_deletion_jobs);
SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name IN ('requests', 'account_deletion_jobs');
```

---

## 6. Rollback Plan

- **Migration 004 (Reversible without restore):** `DROP TABLE IF EXISTS account_deletion_jobs;` and `DELETE FROM schema_migrations WHERE version = '004_add_account_deletion_recovery';` (provided no new deletion-recovery jobs have been written).
- **Migrations 001–003 (Indexes/data vs `ALTER TABLE`):**
  - Indexes (`idx_requests_verification_token_unique`, `idx_requests_request_code_unique`) can be dropped via `DROP INDEX IF EXISTS ...`.
  - If a full structural rollback of added columns (`verification_token`, `request_code`, `auth_sync_status`) or backfilled tokens is required, **restore from the verified backup** `backups/eihub-d1-backup-2026-12-04.sql` via `npx wrangler d1 execute ei-hub-db --remote --file=backups/eihub-d1-backup-2026-12-04.sql` (requires explicit owner approval).

---

## 7. Execution & Post-Migration Verification Evidence

- **Command:** `apply_d1_migrations(client, expected_database_id='ecf93e46-708d-44ca-885f-ffc169f0fce5', dry_run=False)` (`D1_APPLY_EXIT=0`)
- **Applied Migrations:**
  - `001_add_request_verification_token` (`2026-12-04T17:03:05.029958+00:00`)
  - `002_backfill_request_verification_tokens_d1` (`2026-12-04T17:03:07.909879+00:00`)
  - `003_add_request_code_and_profile_sync_status` (`2026-12-04T17:03:09.667569+00:00`)
  - `004_add_account_deletion_recovery` (`2026-12-04T17:03:11.622202+00:00`)
- **Post-Migration Counts:** `profiles: 178`, `requests: 1`, `missing_tokens: 0`, `account_deletion_jobs: 0`
- **Startup Schema Compatibility (`verify_schema_compatibility()`):** `{'compatible': True, 'tables': 15, 'migrations': ['001_add_request_verification_token', '002_backfill_request_verification_tokens_d1', '003_add_request_code_and_profile_sync_status', '004_add_account_deletion_recovery']}`
- **Next Gate:** Awaiting separate owner approval before Render/Vercel deployment.
