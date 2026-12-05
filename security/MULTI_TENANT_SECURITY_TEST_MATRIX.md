# EI HUB TECH — Multi-Tenant Security Test Matrix (MT-SEC-01 to MT-SEC-13)

| Test ID | Attack / Scenario | Linked Gap | Expected Result |
|---|---|---|---|
| **MT-SEC-01** | Cross-tenant IDOR on `requests`, `components`, `profiles`, `purchase_orders`, `notifications`, `account_deletion_jobs` | Core | **HTTP 403/404**; zero cross-tenant data access. |
| **MT-SEC-02** | Client sends `X-Tenant-ID`, `?tenant_id=`, or JSON `tenant_id` for another tenant | `GAP-MT-01` | **HTTP 403**; ignored/rejected. |
| **MT-SEC-03** | Unsigned/forged `X-Tenant-Host`, expired timestamp (`>60s`), or replayed nonce | `GAP-MT-01` | **HTTP 403**; rejected by `TenantHostMiddleware`. |
| **MT-SEC-04** | Tenant Admin calls `/api/platform/*` Super Admin endpoint | `GAP-MT-06` | **HTTP 403**; requires `platform_super_admin`. |
| **MT-SEC-05** | `USER_PROFILE_CACHE` queried across Tenant A & Tenant B | Core | Strict `(tenant_id, uid)` key isolation. |
| **MT-SEC-06** | OTP generated on Tenant A verified on Tenant B | Core | **HTTP 400**; scoped by `(tenant_id, email)`. |
| **MT-SEC-07** | Request to `suspended` or `archived` tenant | `GAP-MT-06` | **HTTP 403**; Tenant B unaffected. |
| **MT-SEC-08** | Tenant A export (`GET /api/admin/tenant/export`) & `account_deletion_jobs` cron | `GAP-MT-05`, `GAP-MT-06` | Strictly scoped to `tenant_id`. |
| **MT-SEC-09** | R2 upload path traversal `../../tenant_b/logo.png` | Core | **HTTP 400**; prefix `tenants/{tenant_id}/` enforced. |
| **MT-SEC-10** | Unverified `tenant_domains` hostname | Core | **HTTP 403/404** until DNS `TXT` verified. |
| **MT-SEC-11** | Tenant A exceeds daily Brevo email quota | Core | **HTTP 429** for Tenant A; Tenant B unaffected. |
| **MT-SEC-12** | Client attempts read/write to any of the 6 Firestore collections | `GAP-MT-03` | **`PERMISSION_DENIED`** (`allow read, write: if false`). |
| **MT-SEC-13** | Client sends `d1_database_id` or `X-DB-Target` header to manipulate Hybrid routing | `GAP-MT-05` | Ignored; `D1ClientRegistry` uses server `tenants.d1_database_id`. |
