# EI HUB TECH — Phase 7: Backup and Recovery Verification

**Baseline Release:** `eababd0` (`main`)  
**Inspected Files:**
- `scripts/ops/d1_backup_and_verify.mjs`
- `scripts/ops/test_backup_restore_verification.mjs` (new isolated verification test)
- `.github/workflows/d1-daily-backup.yml`
- `.github/workflows/deploy-and-verify.yml`

---

## 1. Backup & Verification Findings

1. **Backup Generation & Integrity:** `scripts/ops/d1_backup_and_verify.mjs` exports `ei-hub-soi` via `wrangler d1 export --remote`, strips `sqlite_sequence` statements for `:memory:` compatibility, verifies `PRAGMA foreign_key_check;` (`0` violations), checks 17+ required tables, and validates Worker `/api/health` (`database_connected: true`) and `/api/public/academic-options` (`200`).
2. **Improvements Applied Locally:**
   - Added explicit `PRAGMA integrity_check;` (`=== "ok"`) to `verifySqlDumpInIsolatedDb()`.
   - Guarded `sendFailureAlert()` so `--dry-run` never sends Brevo emails.
3. **Artifact Naming & Retention:** `.github/workflows/d1-daily-backup.yml` uploads `backups/daily/*.sql` as `ei-hub-soi-d1-backup-${{ github.run_id }}` with `retention-days: 14`, matching `D1_BACKUP_RETENTION_COUNT = 14` in `d1_backup_and_verify.mjs`.
4. **Gap Identified (`backups/daily/` staleness):** Running `node scripts/ops/d1_backup_and_verify.mjs --verify-latest` failed on `backups/daily/ei-hub-soi-2026-12-24T21-18-31.sql` (`Missing required table in restored DB: stock_transactions`) because `backups/daily/` does not yet contain a post-`0018` dump, whereas `backups/ei-hub-soi-2026-12-29-pre-release.sql` (304,521 bytes) is complete and passes all checks.

---

## 2. Isolated Local Recovery Verification Results

Executed `node scripts/ops/test_backup_restore_verification.mjs` against `backups/ei-hub-soi-2026-12-29-pre-release.sql` in both `:memory:` and a disposable temp SQLite file (cleaned up immediately; zero Production changes):

- **Status:** `PASS`
- **File:** `ei-hub-soi-2026-12-29-pre-release.sql` (`304,521` bytes)
- **Tables Restored:** `27`
- **`PRAGMA integrity_check`:** `ok`
- **`PRAGMA foreign_key_check`:** `0` violations
- **Sample Record Counts:** `profiles: 177`, `components: 14`, `purchase_orders: 1`, `purchase_order_items: 10`, `audit_logs: 276`, `d1_migrations: 25`
- **Worker Runtime Compatibility:** `/api/health` -> `200` (`database_connected: true`), `/api/public/academic-options` -> `200`
- **Read-Only Inventory Audit on Restored Snapshot:** `reconciliation_status: "clean"` (`0` issues across `14` components).

---

## 3. Required Approvals

- Running `d1-daily-backup.yml` via `workflow_dispatch` on GitHub Actions requires explicit approval to verify `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `BREVO_API_KEY` in GitHub Secrets and refresh `backups/daily/`.
