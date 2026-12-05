# EI HUB TECH — Tenant Isolation Threat Model (Gap-Resolved)

**Status:** **GAP-RESOLVED DESIGN**  
**Baseline:** OWASP ASVS 5.0 Level 2 + Multi-Tenant SaaS Isolation Controls

| Threat ID | Attack Vector | Impact | Required Control / Mitigation | Verification Test |
|---|---|---|---|---|
| **T-01** | **Cross-Tenant IDOR** | Critical | Every D1 query (`SELECT`, `UPDATE`, `DELETE`) MUST include `AND tenant_id = ?` bound from server-resolved `TenantContext.tenant_id`. | `MT-SEC-01` |
| **T-02** | **Client `tenant_id` / `X-Tenant-Host` Spoofing (`GAP-MT-01`)** | Critical | Reject unsigned/forged `X-Tenant-Host`, expired timestamps (`>60s`), and replayed nonces; ignore client `X-Tenant-ID`/`X-Tenant-Slug`. | `MT-SEC-02`, `MT-SEC-03` |
| **T-03** | **Unscoped SQL / Missing `tenant_id` in Helper** | Critical | `TenantScopedDB` requires explicit `tenant_id` (or `platform_bypass=True` strictly on `/api/platform/*`). | `MT-SEC-01`, `MT-SEC-04` |
| **T-04** | **Cross-Tenant Cache Poisoning (`USER_PROFILE_CACHE`)** | High | Key all in-memory caches by `(tenant_id, uid)` instead of `uid` alone. | `MT-SEC-05` |
| **T-05** | **Background Job / Cron Cross-Tenant Leakage (`GAP-MT-05`)** | High | Add `tenant_id` to `account_deletion_jobs` and `reminder_logs`; update unique index to `(tenant_id, profile_id)`. | `MT-SEC-08` |
| **T-06** | **Custom Domain Hijacking** | High | Verify DNS `TXT` challenge (`_eihub-verify.{domain}`) before activating `tenant_domains.verified_at`. | `MT-SEC-10` |
| **T-07** | **Brevo Quota Exhaustion / Cross-Tenant OTP Replay** | Medium | Enforce per-tenant rate limits & daily email quotas; scope `otp_verifications` by `(tenant_id, email)`. | `MT-SEC-06`, `MT-SEC-11` |
| **T-08** | **Cross-Tenant File/OCR/Export Leakage** | High | Prefix R2 keys with `tenants/{tenant_id}/`; require `AND tenant_id = ?` in all report/export queries. | `MT-SEC-08`, `MT-SEC-09` |
| **T-09** | **Client-Side Firestore Cross-Tenant Bypass (`GAP-MT-03`)** | High | Set `allow read, write: if false;` on all 6 client-accessible Firestore collections; D1 via FastAPI is authoritative. | `MT-SEC-12` |
| **T-10** | **Client-Manipulated Hybrid DB Routing (`GAP-MT-05`)** | Critical | `D1ClientRegistry` resolves `d1_database_id` strictly from server-side `tenants` table, never from client input. | `MT-SEC-13` |
