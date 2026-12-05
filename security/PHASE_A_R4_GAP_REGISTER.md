# EI HUB TECH — Phase A R4 Gap Register

| Finding ID | Severity | File & Line(s) | Status | Verification & Remaining Condition |
|---|---|---|---|---|
| `R4-01` | **HIGH** | `backend/app/tenant.py` L245–305 | **FIXED (LOCAL)** | `NOT`, `IS FALSE`, `IS NOT TRUE`, `!=`, `<>` negated tenant predicates rejected (`test_r4_01_negated_tenant_predicates_rejected`). |
| `R4-02` | **HIGH** | `backend/app/tenant.py` L245–279 | **FIXED (LOCAL)** | `CASE`, `COALESCE`, `IFNULL`, `IIF` conditional wrappers rejected (`test_r4_02_case_coalesce_ifnull_bypasses_rejected`). |
| `R4-03` | **MEDIUM** | `backend/app/tenant.py` L335–420 | **FIXED (LOCAL)** | Comma-joins rejected; every `FROM` and `JOIN` table independently validated (`test_r4_03_comma_joins_and_unscoped_explicit_joins_rejected`). |
| `R4-04` | **MEDIUM** | `backend/app/tenant.py` L187–208, L490–530 | **FIXED (LOCAL)** | Placeholder count and bound `self.tenant_id` parameter verified in `query()`, `execute()`, and `assert_statements()` (`test_r4_04_parameter_binding_mismatches_rejected`). |
| `R4-05` | **HIGH (GATE)** | `middleware.ts`, `vercel.json` | **PENDING PREVIEW DEPLOY APPROVAL** | Local Node test passes; live Vercel Hobby execution requires owner-approved Preview verification. |
