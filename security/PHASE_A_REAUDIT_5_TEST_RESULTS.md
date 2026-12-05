# EI HUB TECH — Phase A Independent Re-Audit #5 Test Results

**Date:** 2026-12-05  
**Scope:** Isolated local SQLite, Node/esbuild, and Vite verification (zero production writes or deployments).

---

## 1. Backend Full Pytest Suite
**Command:** `Set-Location "d:\EI HUB TECH\backend"; python -m pytest -q --tb=short`  
**Result:** **`236 passed, 1 warning in 92.62s (0:01:32)`** (`BACKEND_EXIT=0`, `0 failed`, `0 xfailed`).

## 2. Adversarial SQL & Semantic Isolation Verification
Executed in an isolated two-tenant in-memory SQLite database (`tenant_a`, `tenant_b`):
- **R4-01..R4-04 Reproduction:** `NOT`, `IS FALSE`, `IS NOT TRUE`, `CASE`, `COALESCE`, `IFNULL`, comma-joins, unscoped explicit `JOIN`s, parameter count/order/value mismatches, and backtick-quoted `` `tenant_id` `` were all **BLOCKED** (`236 passed`).
- **Semantic Isolation (`SELECT` + `LEFT JOIN`):** `SEMANTIC_ISOLATION_SELECT=PASS` (1 row returned, strictly `tenant_a`).
- **New Bypasses Discovered:**
  - Multi-row `INSERT VALUES (...), (...)` with `tenant_b` in row 2 -> **BYPASSED** (`R5-01`).
  - `INSERT INTO ... SELECT id, ?, ... WHERE tenant_id = ?` with `['tenant_b', 'tenant_a']` -> **BYPASSED** `_assert_scoped` (`R5-02`).

## 3. Isolated Migration Repeatability (`005`–`007`)
**Result:** `MIGRATION_ISOLATED_CHECK=PASS` (178 `profiles`, 1 `password_resets`, 1 `requests` preserved; 2nd run returns `[]`).

## 4. Frontend Verification
**Command:** `Set-Location "d:\EI HUB TECH\frontend"; npm run lint; npm test; npx tsc --noEmit; npm run build`  
- `npm run lint` (`tsc --noEmit`): **PASS** (`LINT=0`)
- `npm test`: **PASS** (`TEST=0`)
- `npx tsc --noEmit`: **PASS** (`TSC=0`)
- `npm run build`: **PASS** (`BUILD=0`, 2863 modules, 55 PWA precache entries).

## 5. Layerbase Remnants Scan
- **Result:** `LAYERBASE_MATCHES=0` across all source, config, and SQL files.
