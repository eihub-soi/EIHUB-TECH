# EI HUB TECH — Phase A Independent Re-Audit #6 Findings

| Finding ID | Severity | Status | Affected Code | Verification Evidence |
|---|---|---|---|---|
| `R5-01` | **HIGH** | **RESOLVED** | `backend/app/tenant.py` (`_validate_statement_tokens` `INSERT VALUES`) | Multi-row `INSERT VALUES` now validates every `(...)` tuple, column count, bound `?` at `tid_col_pos`, and parameter value against `self.tenant_id`. Verified by `test_multi_row_insert_mixed_tenant_in_second_or_third_tuple_rejected_without_db_change` and `test_multi_row_insert_literal_missing_extra_mismatched_params_rejected`. |
| `R5-02` | **HIGH** | **RESOLVED** | `backend/app/tenant.py` (`_validate_insert_select_projections`) | `INSERT ... SELECT` (including `WITH` CTEs and `UNION`/`INTERSECT`/`EXCEPT`) now validates target column alignment, rejects `*` wildcards, rejects `LEFT JOIN` nullable `tenant_id` and CTE projections, and enforces bound `?` or non-outer-joined base table `tenant_id`. Verified by `test_insert_select_cross_tenant_projection_and_bypasses_rejected`. |
| `R5-03` (`F3-02` carry-over) | **HIGH (DEPLOYMENT GATE)** | **DEFERRED (No Deploy)** | `middleware.ts`, `vercel.json` | Local Node/esbuild test passes; live Vercel Hobby edge runtime requires owner-approved Preview deployment before production go-live. |
