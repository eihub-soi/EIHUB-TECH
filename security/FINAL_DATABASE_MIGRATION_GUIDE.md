# EI HUB TECH — Final Database Migration Guide

**Database:** Cloudflare D1 (`ei-hub-soi`, ID `ecf93e46-708d-44ca-885f-ffc169f0fce5`)  
**Runner:** `backend/migrations/migrate.py`

---

## 1. Migration Inventory (`001`–`008`)
1. `001_add_request_verification_token.sql` — Request verification tokens & unique index.
2. `002_backfill_request_verification_tokens_d1.sql` — Backfill tokens for legacy requests.
3. `003_add_request_code_and_profile_sync_status.sql` — `request_code` & `profiles.auth_sync_status`.
4. `004_add_account_deletion_recovery.sql` — `account_deletion_jobs` durable queue.
5. `005_add_multi_tenant_platform_tables.sql` — `tenant_plans`, `tenants`, `tenant_domains`, `tenant_settings`, `tenant_usage_metrics`, `platform_admins`, `platform_audit_logs`, `edge_nonces`; seeds `tenant_kgisl_eihub`.
6. `006_add_tenant_id_and_rebuild_profiles.sql` — Rebuilds `profiles` without global email `UNIQUE` (preserving all rows under `tenant_kgisl_eihub`) and adds `tenant_id` to all domain tables.
7. `007_add_tenant_composite_indexes.sql` — Composite `(tenant_id, ...)` indexes and tenant-scoped unique indexes.
8. `008_add_phase_b_website_storage_roles.sql` — Adds `tenants.support_notes`, `tenant_websites`, `tenant_roles`, `tenant_files`, `email_logs`, `platform_settings`, and seeds default EI HUB website, roles, and free-tier platform settings.

## 2. Safe Execution Rules
- **Never** run production migrations without explicit owner approval and a verified D1 export backup.
- Test locally first on an isolated SQLite copy:
  ```powershell
  python -m pytest backend/test_migration_runner.py backend/test_phase_a_multi_tenant.py backend/test_phase_b_multi_tenant_platform.py -v
  ```
- Apply to D1 only after dry-run preflight (`preflight_d1_migrations`) and in strict ascending order `005 -> 006 -> 007 -> 008`.
