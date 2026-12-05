# EI HUB TECH — Multi-Tenant Verification & Test Plan (Gap-Resolved)

**Status:** **GAP-RESOLVED DESIGN**

## 1. Mandatory Security & Isolation Tests (`MT-SEC-01` through `MT-SEC-13`)
- **`MT-SEC-01`–`MT-SEC-10`:** Cross-tenant IDOR, client `tenant_id` spoofing, spoofed `Host` / unsigned `X-Tenant-Host`, Tenant Admin -> Super Admin escalation, `USER_PROFILE_CACHE` bleed, cross-tenant OTP replay, suspended tenant blocking, cron/export isolation, R2 path traversal, and unverified custom domain blocking.
- **`MT-SEC-11` (Per-Tenant Brevo Quota):** Exceed Tenant A daily email quota; assert HTTP 429 for Tenant A while Tenant B emails succeed.
- **`MT-SEC-12` (Firestore Client Lockdown — `GAP-MT-03`):** Firebase Emulator test verifying all client reads/writes to `profiles`, `components`, `requests`, `purchase_orders`, `notifications`, `activity_logs` return `PERMISSION_DENIED`.
- **`MT-SEC-13` (`D1ClientRegistry` Routing Tampering — `GAP-MT-05`):** Client sends `d1_database_id` or `X-DB-Target` header; assert `D1ClientRegistry` ignores it and routes strictly via server `tenants.d1_database_id`.

## 2. `profiles` Rebuild & Backward-Compatibility Gate (`GAP-MT-02`)
- Clone `backups/eihub-d1-backup-2026-12-04.sql` into isolated SQLite, execute `005`–`007`, verify all `178` profiles and `1` request belong to `tenant_kgisl_eihub`, insert two profiles with the *same* email in `tenant_a` and `tenant_b` (succeeds), insert duplicate email in `tenant_a` (fails `IntegrityError`), and pass all `210` existing backend tests.
