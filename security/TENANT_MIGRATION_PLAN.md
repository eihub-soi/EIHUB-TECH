# EI HUB TECH — Existing Institution Tenant Migration Plan (Gap-Resolved)

**Status:** **GAP-RESOLVED DESIGN — DO NOT EXECUTE ON PRODUCTION `ei-hub-soi`**  
**Goal:** Migrate all existing `ei-hub-soi` data (`178` profiles, `1` request, `18` components, `17` purchase orders, `3` invoices, `16` invoice items, `8` notifications, `18` audit logs) into `tenant_kgisl_eihub` with zero data loss.

---

## 1. Pre-Migration Backup & Prerequisites
1. Export production D1 via `npx wrangler d1 export ei-hub-soi --remote --output=backups/ei_hub_pre_mt.sql` and test restore in `:memory:` SQLite.
2. Deploy backward-compatible code supporting `tenant_id` with temporary `DEFAULT_TENANT_ID = "tenant_kgisl_eihub"` fallback during cutover.

## 2. Migration Sequence (`005`–`007`)
- **Migration `005` (Platform Tables & Seed):** Create `tenants`, `tenant_domains`, `tenant_settings`, `tenant_plans`, `tenant_usage_metrics`, `platform_admins`, `platform_audit_logs`. Seed `tenant_kgisl_eihub` (`slug: "kgisl"`, `hostname: "testcase-ei.vercel.app"`, `allowed_email_domains: ["kgkite.ac.in", "kgisl.com"]`).
- **Migration `006` (`profiles` Rebuild, `tenant_id` Backfill & `password_resets` Cleanup):**
  1. **Rebuild `profiles` (`GAP-MT-02`):** Create `profiles_new` with `tenant_id VARCHAR(64) NOT NULL` and all 16 existing columns (`email` without global inline `UNIQUE`), copy all `178` rows with `tenant_id = 'tenant_kgisl_eihub'`, verify `COUNT(*) == 178` and zero orphaned `requests.student_id`, drop `profiles`, rename `profiles_new` -> `profiles`, and create `UNIQUE(tenant_id, email)` and `UNIQUE(tenant_id, firebase_uid)`.
  2. Add `tenant_id VARCHAR(64)` and backfill `'tenant_kgisl_eihub'` across `components`, `requests`, `purchase_orders`, `notifications`, `reminder_logs`, `audit_logs`, `otp_verifications`, `suppliers`, `purchase_invoices`, `purchase_invoice_items`, `account_deletion_jobs`.
  3. **Obsolete `password_resets` (`GAP-MT-04`):** Assert `SELECT COUNT(*) FROM password_resets` == `0` (or archive) and `DROP TABLE IF EXISTS password_resets`.
- **Migration `007` (Composite Indexes & Constraints):** Create `(tenant_id, ...)` composite indexes (including `idx_account_deletion_jobs_active_profile ON account_deletion_jobs(tenant_id, profile_id)`), drop old global-only indexes, and verify zero `NULL` `tenant_id` rows.

## 3. Rollback Plan
- **Pre-`007`:** Revert application code to single-tenant release.
- **Post-`006`/`007`:** Restore `backups/ei_hub_pre_mt.sql` via `npx wrangler d1 execute ei-hub-soi --remote --file=backups/ei_hub_pre_mt.sql` (requires owner approval) and redeploy previous single-tenant code.
