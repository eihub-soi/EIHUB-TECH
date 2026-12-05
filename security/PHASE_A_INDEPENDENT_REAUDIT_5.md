# EI HUB TECH — Phase A Independent Security Re-Audit #5

**Audit Date:** 2026-12-05  
**Budget Constraint:** ₹0 (Zero billing)  
**Final Verdict:** **APPROVED WITH CONDITIONS**

---

## Executive Summary
Independent verification confirms that **`R4-01` through `R4-04` are fixed**: `NOT`/`IS FALSE` negation, `CASE`/`COALESCE`/`IFNULL` wrappers, comma-joins, unscoped explicit `JOIN`s, and parameter count/order/value mismatches are all rejected by `TenantScopedDB`, and all `236` backend tests, frontend checks, isolated migrations (`005`–`007`), and Layerbase scans (`0` matches) pass.

However, expanded adversarial testing uncovered **2 new `TenantScopedDB` `INSERT` bypasses** (`R5-01` multi-row `INSERT VALUES` and `R5-02` `INSERT ... SELECT` projection tenant override), and live Vercel Hobby runtime execution (`R5-03`) remains unverified without a Preview deploy.

---

## Audit Verification Summary
1. **SQL Validator & Semantic Isolation:**
   - Verified `R4-01`..`R4-04` fixes and two-tenant semantic `SELECT` isolation (`SEMANTIC_ISOLATION_SELECT=PASS`).
   - Discovered `R5-01` (multi-row `INSERT VALUES` checks only the 1st tuple) and `R5-02` (`INSERT ... SELECT` does not validate `SELECT` projection `tenant_id` value).
2. **API & Background Integration:**
   - All routes in `main.py` and `import_data.py`, `check_reminders`, `AtomicNonceStore`, `COMPONENTS_CACHE` / `REQUESTS_CACHE`, and `_claim_and_run_deletion_job` enforce `tenant_id` and `verify_tenant_membership`.
3. **Vercel Routing (`middleware.ts`, `vercel.json`):**
   - Local Node test passes (`MIDDLEWARE_LOCAL_TEST=PASS`); live Vercel Hobby execution remains **NOT VERIFIED** (`R5-03`).
4. **D1 Free Capacity (`₹0`):**
   - Conservative operating ceiling `≤ 20,000` signed `/api/*` requests/day remains a budgeted ceiling under D1 Free's `100,000` rows written/day limit.
5. **Migrations (`005`–`007`) & Full Verification:**
   - `MIGRATION_ISOLATED_CHECK=PASS`, `236 passed` (`0 xfailed`), Frontend `LINT=0 TEST=0 TSC=0 BUILD=0`, `LAYERBASE_MATCHES=0`.

---

## Final Verdict: **APPROVED WITH CONDITIONS**
Phase A may proceed to owner-approved remediation of `R5-01`/`R5-02` and Preview verification under these conditions:
1. Fix `R5-01` (validate every tuple in multi-row `INSERT VALUES`) and `R5-02` (validate `SELECT` projection `tenant_id` in `INSERT ... SELECT`) in `backend/app/tenant.py`.
2. Execute the **Vercel Preview Verification Procedure** (`R5-03`) once owner approves an isolated Preview deploy.
3. Enforce rate limiting within the `≤ 20,000` `/api/*` requests/day D1 Free (`₹0`) ceiling.
