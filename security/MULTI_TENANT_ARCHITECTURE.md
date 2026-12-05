# EI HUB TECH — Multi-Tenant SaaS Platform Architecture (Gap-Resolved)

**Status:** **GAP-RESOLVED DESIGN — AWAITING OWNER APPROVAL FOR PHASE A**  
**Baseline:** Single-institution EI HUB TECH (`ei-hub-soi`, `ecf93e46-708d-44ca-885f-ffc169f0fce5`, migrations `001`–`004` applied)

---

## 1. High-Level Architecture & Signed Edge Routing (`GAP-MT-01` Resolved)

```mermaid
flowchart TD
    User["Customer / Tenant User / Platform Super Admin"] --> Edge["Vercel Edge Middleware (HMAC Signs X-Tenant-Host + Ts + Nonce)"]
    Edge -->|"Static React SPA"| FE["React SPA (TenantHostResolver + Dynamic Branding)"]
    Edge -->|"/api/* + Signed Edge Headers"| API["Render FastAPI Backend"]

    subgraph PlatformCore["Shared Platform Core (FastAPI)"]
        HostMW["TenantHostMiddleware (Verify HMAC, 60s Replay Window, Reject Spoofed Headers)"]
        SuperCtrl["Platform Super Admin Control Plane (/api/platform/*)"]
        TenantAPI["Tenant-Scoped APIs (/api/*)"]
        Jobs["Tenant-Scoped Background Jobs & Cron"]
    end

    API --> HostMW
    HostMW -->|"JWT + Tenant Membership Check"| TenantAPI
    HostMW -->|"Platform super_admin Claim"| SuperCtrl
    TenantAPI --> Reg["D1ClientRegistry (Server-Resolved d1_database_id)"]
    Reg --> D1[("Cloudflare D1 (Shared DB + tenant_id, Hybrid-Ready)")]
    SuperCtrl --> Reg
    Jobs --> Reg
    HostMW --> FB["Firebase Auth (Identity + Custom Claims)"]
    TenantAPI --> R2["Cloudflare R2 (tenants/{tenant_id}/*)"]
    TenantAPI --> Brevo["Brevo (Per-Tenant Reply-To & Daily Quotas)"]
```

### Signed Vercel-to-Render Tenant-Host Assertions (`GAP-MT-01`)
Because `vercel.json` proxies `/api/:path*` to `eihub-tech.onrender.com`, Render sees `Host: eihub-tech.onrender.com`.
- **Edge Signing (Vercel Edge Middleware):** Computes `msg = "{lowercase_host}:{unix_ts}:{uuid_nonce}"` and attaches `X-Tenant-Host`, `X-Tenant-Host-Ts`, `X-Tenant-Host-Nonce`, and `X-Tenant-Host-Sig = HMAC_SHA256(EDGE_TENANT_SIGNING_KEY, msg)`.
- **Backend Verification (`TenantHostMiddleware`):**
  1. Verifies signature using `hmac.compare_digest` against `EDGE_TENANT_SIGNING_KEY` (with fallback to `EDGE_TENANT_SIGNING_KEY_PREV` during zero-downtime key rotation).
  2. Enforces `|now - ts| <= 60` seconds and rejects replayed `(host, nonce)` pairs via a 60s TTL cache.
  3. Unconditionally ignores/strips client-supplied `X-Tenant-ID`, `X-Tenant-Slug`, and unsigned `X-Forwarded-Host` (rejects forged/missing signatures with HTTP 403).

---

## 2. Firestore Tenant Isolation (`GAP-MT-03` Resolved)

All 6 existing Firestore collections (`profiles`, `components`, `requests`, `purchase_orders`, `notifications`, `activity_logs`) currently lack `tenant_id`, and `firestore.rules` keys `profiles/{request.auth.uid}` globally.
- **Selected Policy (Backend-Only Authoritative D1):** Set `allow read, write: if false;` on all 6 client-accessible collections in `firestore.rules`. All tenant reads/writes go exclusively through FastAPI + `TenantScopedDB`, eliminating any client-side cross-tenant Firestore bypass. (Admin SDK continues to operate server-side only where needed.)

---

## 3. `D1ClientRegistry` for Hybrid Multi-DB Routing (`GAP-MT-05` Resolved)

- Replace the global `CF_DB_ID` singleton (`main.py:742`) with `D1ClientRegistry`:
  - Resolves `target_db_id = tenant.d1_database_id or DEFAULT_SHARED_D1_ID` strictly from the server-verified `TenantContext` (never from request parameters/headers).
  - Caches `D1Client` instances in a bounded LRU map keyed by `d1_database_id`.
  - Applies per-DB circuit-breaker timeouts and runs versioned migrations independently per registered database ID.

---

## 4. Commercial SaaS Lifecycle (`GAP-MT-06` Resolved)

- **Platform Audit Logs (`platform_audit_logs`):** Immutable log of every `platform_super_admin` action (tenant create, suspend, reactivate, plan change, admin invite, offboarding).
- **Tenant Data Export:** `GET /api/admin/tenant/export` streams a `tenant_id`-scoped JSON/CSV archive for institution portability.
- **Suspension & Reactivation:** `POST /api/platform/tenants/{id}/suspend` sets `status = 'suspended'` (immediately returns HTTP 403 on all tenant API calls without deleting data).
- **Offboarding, Retention & Recovery:** `POST /api/platform/tenants/{id}/archive` moves tenant to `archived` for a **30-day recovery window** (exportable, restorable), followed by owner-approved hard purge (deleting `WHERE tenant_id = ?` rows in D1 and `tenants/{tenant_id}/` objects in R2).
