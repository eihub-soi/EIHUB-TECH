# EI HUB TECH — Multi-Tenant Gap Register (Resolved in Design)

| Gap ID | Severity | Resolution Summary | Design Status | Acceptance Test |
|---|---|---|---|---|
| **GAP-MT-01** | **High** | Signed Vercel Edge `X-Tenant-Host` + timestamp + nonce HMAC verification + key rotation + spoofed-header rejection. | **RESOLVED IN DESIGN** | `MT-SEC-02`, `MT-SEC-03` |
| **GAP-MT-02** | **High** | Full transactional `profiles` table rebuild preserving all 16 columns and `178` rows, replacing inline `email UNIQUE` with `UNIQUE(tenant_id, email)`. | **RESOLVED IN DESIGN** | `MULTI_TENANT_TEST_PLAN.md` §2 |
| **GAP-MT-03** | **High** | Lock down all 6 client Firestore collections (`allow read, write: if false;`); FastAPI + `TenantScopedDB` is sole authority. | **RESOLVED IN DESIGN** | `MT-SEC-12` |
| **GAP-MT-04** | **Medium** | Confirmed `password_resets` is obsolete (`0` active refs); verify `COUNT(*) == 0` and archive/drop in Migration `006`. | **RESOLVED IN DESIGN** | `TENANT_MIGRATION_PLAN.md` §2 |
| **GAP-MT-05** | **Medium** | `D1ClientRegistry` driven solely by server `tenants.d1_database_id` + `(tenant_id, profile_id)` on `account_deletion_jobs`. | **RESOLVED IN DESIGN** | `MT-SEC-08`, `MT-SEC-13` |
| **GAP-MT-06** | **Medium** | Added `platform_audit_logs`, `GET /api/admin/tenant/export`, suspension, 30-day archive retention, and hard purge. | **RESOLVED IN DESIGN** | `MT-SEC-04`, `MT-SEC-07`, `MT-SEC-08` |
