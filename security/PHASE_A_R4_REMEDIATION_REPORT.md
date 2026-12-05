# EI HUB TECH — Phase A R4 Remediation Report (`R4-01` through `R4-04`)

**Date:** 2026-12-05  
**Budget Compliance:** ₹0 (Zero billing — zero external/paid dependencies)  
**Production Safety:** Zero production D1 writes/migrations, zero Firebase/Firestore changes, zero deployments (including Preview), zero git commits/pushes. Migrations `005`–`007` were not modified.  
**Final Status:** **READY FOR INDEPENDENT RE-AUDIT**

---

## 1. `R4-01` — `NOT` / `IS FALSE` / Negated Predicate Bypass
- **Original Exploit:** `SELECT * FROM components WHERE NOT (tenant_id = ?)`, `WHERE NOT (tenant_id = ? AND status = 'active')`, and `WHERE (tenant_id = ?) IS FALSE` bypassed `_expr_is_tenant_scoped()`.
- **Root Cause:** `_expr_is_tenant_scoped()` did not reject unary `NOT` or postfix `IS FALSE` / `IS NOT TRUE`, and `_is_tenant_predicate_leaf()` scanned linearly across tokens inside parentheses.
- **Exact Fix (`backend/app/tenant.py` L245–305):**
  - `_expr_is_tenant_scoped()` rejects any expression starting with `not`.
  - `_is_tenant_predicate_leaf()` requires a strictly bare comparison (`len(tokens) == 3` for `[alias.]tenant_id = ?` or `[alias.]tenant_id = other.tenant_id`, or strict `IN (?, ...)`), so postfix `IS FALSE` / `IS NOT TRUE` and `!=` / `<>` are rejected.
- **Regression Test:** `test_r4_01_negated_tenant_predicates_rejected` (`test_phase_a_r4_remediation.py`) — **PASS**.

## 2. `R4-02` — `CASE` / `COALESCE` / `IFNULL` Expression Bypass
- **Original Exploit:** `WHERE CASE WHEN 1=1 THEN 1 ELSE tenant_id = ? END` and `WHERE COALESCE(tenant_id = ?, 1)` bypassed `_is_tenant_predicate_leaf()`.
- **Root Cause:** `_is_tenant_predicate_leaf()` matched `tenant_id = ?` anywhere inside a larger expression token list.
- **Exact Fix (`backend/app/tenant.py` L245–279):** Enforced strict exact-token matching on leaf predicates; any `CASE`, `COALESCE`, `IFNULL`, `IIF`, or function call wrapping `tenant_id = ?` fails the length/shape check and raises `RuntimeError`.
- **Regression Test:** `test_r4_02_case_coalesce_ifnull_bypasses_rejected` (`test_phase_a_r4_remediation.py`) — **PASS**.

## 3. `R4-03` — Comma-Join & Multi-Table Isolation
- **Original Exploit:** `SELECT * FROM components c, profiles p WHERE c.tenant_id = ?` and `FROM components c JOIN profiles p ON c.id = p.id WHERE c.tenant_id = ?` bypassed validation while leaving `profiles` unscoped.
- **Root Cause:** `_validate_select_branch()` only checked that `WHERE` had a `tenant_id` predicate without parsing `FROM` / `JOIN` table sources.
- **Exact Fix (`backend/app/tenant.py` L335–420):** Added `_parse_from_tables()` to reject comma-joins (`,`) at depth 0 and independently verify that the primary `FROM` table is scoped in `WHERE` (using its alias) and **every** explicit `JOIN` table is scoped in either its `ON` clause or `WHERE` (using its alias/table name).
- **Regression Test:** `test_r4_03_comma_joins_and_unscoped_explicit_joins_rejected` (`test_phase_a_r4_remediation.py`) — **PASS**.

## 4. `R4-04` — Parameter Binding & Placeholder Validation
- **Original Exploit:** `TenantScopedDB.query/execute` did not check `?` placeholder counts against `params` or verify that `self.tenant_id` was bound to the `tenant_id` predicates (or `INSERT` `tenant_id` column).
- **Root Cause:** `_assert_scoped()` only inspected SQL text without tracking `?` parameter indices or validating `params`.
- **Exact Fix (`backend/app/tenant.py` L187–208, L490–530):**
  - `_tokenize_sql()` assigns a 0-based parameter index to every `?` token outside comments/literals.
  - `_validate_statement_tokens()` records every `tenant_id` `?` index (across `WHERE`, `ON`, `IN (?, ...)`, subqueries, CTEs, and `INSERT INTO ... (..., tenant_id, ...) VALUES (..., ?, ...)`).
  - `TenantScopedDB._assert_scoped(..., validate_params=True)` verifies `len(params) == expected_q_count` and `params[idx] == self.tenant_id` for every required `tenant_id` placeholder (enforced in `query()`, `execute()`, and `assert_statements()`).
  - Hardcoded string literals (`tenant_id = 'tenant_beta'` or `VALUES (..., 'tenant_beta', ...)`) are rejected.
- **Regression Test:** `test_r4_04_parameter_binding_mismatches_rejected` (`test_phase_a_r4_remediation.py`) — **PASS**.
