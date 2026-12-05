# EI HUB TECH — Final Tenant Isolation Report

**Date:** 2026-12-05

---

## 1. Tenant Resolution & Edge Trust
- Client-supplied `X-Tenant-ID` and `X-Tenant-Slug` headers are unconditionally rejected with HTTP `403` by `verify_edge_tenant_signature` (`backend/app/tenant.py`) and stripped by `middleware.ts`.
- Verified hostnames are resolved server-side against `tenant_domains` (`verified_at IS NOT NULL`) joined with `tenants` (`status NOT IN ('suspended', 'archived')`).
- Replay attacks are blocked across instances by `AtomicNonceStore` (`INSERT OR IGNORE INTO edge_nonces`) with a 30-second window.

## 2. Authentication & Membership Isolation
- Firebase ID tokens are verified server-side; `verify_tenant_membership(user, tenant_ctx)` rejects any cross-tenant user (`user.tenant_id != tenant_ctx.tenant_id`) with HTTP `403`.
- Central Super Admin (`/api/platform/*`) requires an active row in `platform_admins`, completely separate from tenant `admin` roles.

## 3. SQL Isolation (`TenantScopedDB`)
- Every tenant-owned query runs through `TenantScopedDB`, which validates tokenized SQL before execution:
  - **SELECT / JOIN / CTE / Set Ops (`UNION`/`INTERSECT`/`EXCEPT`):** Enforces `[alias.]tenant_id = ?` on primary and all joined tables; rejects `NOT`, `IS FALSE`, `CASE`, `COALESCE`, `IFNULL`, comma-joins, and unscoped subqueries.
  - **INSERT VALUES (`R5-01` Fixed):** Validates **every** tuple in multi-row `INSERT`s, enforces column count parity, and verifies `tenant_id` is a bound `?` matching `self.tenant_id`.
  - **INSERT ... SELECT (`R5-02` Fixed):** Validates every `SELECT` branch, rejects `*` wildcards, rejects `LEFT JOIN` nullable `tenant_id` and CTE projections, and verifies `tenant_id` projection binds `?` matching `self.tenant_id` or a non-outer-joined base table's `tenant_id`.
  - **UPDATE / DELETE:** Enforces `tenant_id` in `WHERE`; rejects `UPDATE ... FROM`.

## 4. Storage, Cache, & Background Jobs
- `COMPONENTS_CACHE` and `REQUESTS_CACHE` are keyed by `(tenant_id, ...)`.
- `tenant_files` and disk paths under `storage/tenants/{tenant_id}/` enforce `realpath` containment and tenant ownership.
- `check_reminders`, `account_deletion_jobs`, and `email_logs` are strictly partitioned by `tenant_id`.
