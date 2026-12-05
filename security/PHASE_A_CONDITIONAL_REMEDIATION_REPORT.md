# EI HUB TECH — Phase A Conditional Remediation Report (`F3-01` through `F3-04`)

**Date:** 2026-12-05  
**Budget Compliance:** ₹0 (Zero billing — free tiers & open-source only)  
**Production Safety:** Zero production D1 writes/migrations, zero Firebase/Firestore changes, zero deployments (including Preview), zero secret changes, zero git commits/pushes.  
**Final Decision:** **READY FOR INDEPENDENT RE-AUDIT**

---

## 1. `F3-01` — SQL Isolation (Tokenizer & Recursive Boolean-Tree AST Validator)
- **File & Lines:** `backend/app/tenant.py` L173–429 (`_tokenize_sql`, `_expr_is_tenant_scoped`, `_validate_statement_tokens`, `TenantScopedDB._assert_scoped`).
- **Root Cause:** Regex-only substring/clause checks could be bypassed by `UNION SELECT`, multi-statement `;`, `OR tenant_id = ?` tautologies, unscoped `WITH` CTEs, and unscoped subqueries.
- **Remediation:** Implemented a zero-dependency SQL lexical tokenizer and recursive parenthesis-aware AST/boolean-tree validator:
  - Strips `--` / `/* ... */` comments and replaces `'...'` string literals with `__STR__`.
  - Rejects multi-statement `;` anywhere except optional trailing `;`.
  - Validates every `WITH` CTE, `UNION`/`INTERSECT`/`EXCEPT` branch, `INSERT...SELECT`, and nested `(SELECT ...)` subquery independently.
  - Evaluates `WHERE` as an `AND`/`OR` boolean tree (`OR(A, B)` is scoped iff **both** `A` and `B` are scoped; `AND(A, B)` is scoped if either is scoped; rejects `tenant_id = tenant_id` and `tenant_id IS NOT NULL`).
  - Rejects `UPDATE ... FROM` and unsupported statements (`DROP`, `ALTER`, `PRAGMA`, `ATTACH`).
- **Verification:** `test_f3_01_adversarial_sql_bypasses_all_blocked` proves all 17 SQL bypass attacks raise `RuntimeError`, while valid tenant-scoped queries succeed.

---

## 2. `F3-02` — Vercel Runtime & Safe Preview Verification Procedure
- **Files Inspected:** `vercel.json` (L1–28, `outputDirectory: "frontend/dist"`), `middleware.ts` (L1–80, repository root, `matcher: ["/api/:path*"]`, `arrayBuffer()` body buffering, 4.5 MB limit), `frontend/vite.config.ts` (`NetworkOnly` for `/api/*`), `frontend/src/utils/api.ts` (forces same-origin `/api/*` in production).
- **What Remains Unverified:** Live Vercel Hobby edge execution of root `middleware.ts` has **not** been tested against a deployed Vercel environment (deployment—including Preview—is prohibited without explicit owner approval).
- **Safe Preview Verification Procedure (Execute Only After Owner Approves Preview Deploy):**
  1. Deploy an isolated **Vercel Preview** branch with `EDGE_TENANT_SIGNING_KEY` set in Preview env vars (pointing to a non-production staging Render URL or isolated test endpoint, never production D1).
  2. Verify `GET <preview-url>/api/public/tenant-config` returns `200` and Render logs confirm `X-Tenant-Host`, `X-Tenant-Host-Ts`, `X-Tenant-Host-Nonce`, and `X-Tenant-Host-Sig` arrived.
  3. Verify `POST` with JSON body, `PUT`, and `DELETE` preserve method, query string, and body.
  4. Verify >4.5 MB payload returns HTTP `413` cleanly, and direct `curl` to Render without signed headers returns HTTP `403`.

---

## 3. `F3-03` — Cloudflare D1 Free-Tier Capacity Model (`₹0`)
- **Cloudflare D1 Free Limits (₹0):** `100,000` rows written/day, `5,000,000` rows read/day, `5 GB` storage.
- **Per-Request Write Accounting (`rows_written`):**
  - `AtomicNonceStore.consume_nonce`: `1` row inserted per `/api/*` request + `~1` row deleted amortized from probabilistic `prune_expired()` (1% of requests deleting ~100 expired rows) = **`~2` rows written/request** for replay protection.
  - Application writes: `GET` = `0` app rows; `POST /api/requests/submit` = `~4–8` app rows (`requests` + `notifications` + `audit_logs`); `approve`/`return` = `~4` app rows; retries/imports add `1–100+` rows.
  - Weighted average across typical 80% read / 20% write traffic: **`~2` nonce rows + `~0.8` app rows = `~2.8–3.0` rows written/request**.
- **Conservative Operating Threshold:**
  - `100,000 rows/day ÷ 3.0 rows/req ≈ 33,333 requests/day` theoretical max.
  - Applying a **35–40% safety headroom** for bursts, retries, and CSV/OCR imports yields a **conservative safe operating threshold of `≤ 20,000` signed `/api/*` requests/day** across all tenants on D1 Free (`₹0`).
- **Maximum Safe Operating Assumptions:** Strict per-IP rate limiting on public endpoints, small/moderate tenant count within ₹0, and CSV/OCR imports batched ≤4.5 MB on Vercel Hobby.

---

## 4. `F3-04` — Deletion Job Tenant Scoping
- **File & Lines:** `backend/app/main.py` L5556–5635 (`_execute_account_deletion_cleanup`), L6045–6085 (`_claim_and_run_deletion_job`), L6282–6305 (`_run_due_deletion_jobs`), L6361 (`retry_account_deletion_job`), L6416 (`retry_profile_auth_sync`).
- **Code Change:** Added `tenant_id: Optional[str] = None` to `_claim_and_run_deletion_job` and `_execute_account_deletion_cleanup`, enforced `AND tenant_id = ?` on every `account_deletion_jobs` and `profiles` query/update, and passed `tenant_id` from all API callers and `_run_due_deletion_jobs`.
- **Negative Test Evidence:** `test_f3_04_concurrent_cross_tenant_deletion_job_rejected` confirms 5 concurrent cross-tenant `_claim_and_run_deletion_job` calls and `POST /api/account-deletions/op-beta-conc/retry` all return HTTP `404`.
