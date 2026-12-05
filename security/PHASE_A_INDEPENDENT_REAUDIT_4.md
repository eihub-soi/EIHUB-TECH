# EI HUB TECH — Phase A Independent Re-Audit 4

**Audit Date:** 2026-12-05  
**Budget Constraint:** ₹0 (Zero billing)  
**Final Verdict:** **APPROVED WITH CONDITIONS**

---

## Domain-by-Domain Independent Assessment

- **A. SQL Validator (`backend/app/tenant.py` L173–429) — PARTIAL (`R4-01`–`R4-04`):**
  The tokenizer/boolean-tree validator blocks comments, string literals, `UNION`, multi-statement `;`, `OR tenant_id = ?`, and unscoped CTEs/subqueries, **but** independent adversarial testing proved `NOT (...)`, `IS FALSE`, `CASE ... END`, `COALESCE(...)`, comma-joins `,`, and parameter mismatches (`self.tenant_id` not checked in `params`) bypass `_assert_scoped()`.
- **B. API Isolation — PASS:**
  All 54+ routes in `main.py` and `import_data.py`, `check_reminders`, and `_claim_and_run_deletion_job` enforce `tenant_id` and `verify_tenant_membership` (`231 passed, 0 xfailed`).
- **C. Vercel Routing (`middleware.ts`, `vercel.json`) — LOCAL VERIFIED / LIVE NOT VERIFIED (`R4-05`):**
  Root `middleware.ts` with `outputDirectory: "frontend/dist"` is supported by Vercel Hobby Routing Middleware, `getApiBaseUrl()` blocks `VITE_API_BASE_URL` bypass in production, and the Preview verification procedure is sound—**but** live Vercel Hobby execution cannot be proven without an approved Preview deploy.
- **D. D1 Free Limits (`₹0`) — VERIFIED WITH PROPOSED CEILING:**
  D1 Free (`100,000` rows written/day) accommodates ~2 nonce rows + ~0.8–1 app rows/request; the proposed **≤ 20,000 `/api/*` requests/day** ceiling is conservative and safe *only* as a budgeted operating assumption, not an unlimited guarantee.
- **E. Migrations (`005`–`007`) & Data — PASS:**
  178 `profiles`, `password_resets`, `requests`, `username`, idempotency, and backup-restore rollback all verified on isolated copies.
- **F. Full Verification — PASS:**
  Backend `231 passed` (`0 xfailed`), Frontend `LINT=0 TEST=0 TSC=0 BUILD=0`, `LAYERBASE_MATCHES=0`.

---

## Final Verdict: **APPROVED WITH CONDITIONS**
1. Remediate `R4-01`–`R4-04` in `TenantScopedDB` (`NOT`, `IS FALSE`, `CASE`, `COALESCE`, comma-joins, and `params` binding check) before Phase B.
2. Execute the **Vercel Preview Verification Procedure** (`R4-05`) once owner approves a Preview deploy.
3. Enforce strict rate limiting within the **≤ 20,000 `/api/*` requests/day** D1 Free (`₹0`) ceiling.
