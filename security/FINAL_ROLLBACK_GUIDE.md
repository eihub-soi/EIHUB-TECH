# EI HUB TECH — Final Rollback Guide

---

## 1. Application Rollback
- **Vercel:** Revert to the previous production deployment in the Vercel Dashboard (zero downtime).
- **Render:** Roll back to the previous Docker image/commit in the Render Dashboard.

## 2. Tenant Website / Lifecycle Rollback
- If a tenant website update causes issues, suspend or edit it in `/admin/website` (`POST /api/tenant-admin/website/suspend`).
- If a tenant was archived in error, click **Restore** in `/platform/dashboard` (`POST /api/platform/tenants/{id}/restore`).

## 3. Database Migration Rollback
- Migrations `005`–`008` are additive/non-destructive (`006` preserves all `profiles` rows under `tenant_kgisl_eihub`).
- If an emergency database rollback is required, restore from the pre-migration `wrangler d1 export` SQL snapshot on an isolated test DB first, verify row counts, and only then restore production D1 with owner authorization.
