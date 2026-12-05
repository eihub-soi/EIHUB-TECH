# EI HUB TECH — Phase A Conditional Gap Register

| ID | Severity | File & Line(s) | Status | Verification & Remaining Limitation |
|---|---|---|---|---|
| `F3-01` | **MEDIUM** | `backend/app/tenant.py` L173–429 | **REMEDIATED (LOCAL)** | Tokenizer + recursive boolean-tree AST validator blocks all 17 adversarial SQL bypasses (`test_f3_01_adversarial_sql_bypasses_all_blocked`). |
| `F3-02` | **HIGH (GATE)** | `middleware.ts`, `vercel.json`, `frontend/vite.config.ts`, `frontend/src/utils/api.ts` | **LOCAL VERIFIED / LIVE PREVIEW PENDING APPROVAL** | Safe Preview verification procedure documented in `PHASE_A_CONDITIONAL_REMEDIATION_REPORT.md`. Live Vercel Hobby execution remains unverified until owner approves Preview deploy. |
| `F3-03` | **MEDIUM (₹0 QUOTA)** | `backend/app/tenant.py` L53–84 | **MODELED & DOCUMENTED (₹0)** | Conservative safe operating threshold established at `≤ 20,000` signed `/api/*` requests/day under D1 Free's `100,000` rows written/day limit without weakening atomic replay protection. |
| `F3-04` | **LOW** | `backend/app/main.py` L5556–5635, L6045–6085, L6282–6416 | **REMEDIATED (LOCAL)** | `tenant_id` enforced across `_claim_and_run_deletion_job` and `_execute_account_deletion_cleanup`; verified by `test_f3_04_concurrent_cross_tenant_deletion_job_rejected`. |
