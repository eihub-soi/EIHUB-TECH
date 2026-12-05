# EI HUB TECH — Final Phase A Verification (Post-Remediation)

**Audit Date:** 2026-12-05  
**Scope:** `backend/app/tenant.py`, `middleware.ts`, `AtomicNonceStore`, `verify_edge_tenant_signature`, `verify_tenant_membership`, and background/import/deletion isolation.

---

## 1. Verified Controls
- **R4-01..R4-04 (`backend/app/tenant.py`):** `NOT`, `IS FALSE`, `IS NOT TRUE`, `CASE`, `COALESCE`, `IFNULL`, comma-joins, unscoped explicit `JOIN`s, and parameter count/order/value mismatches rejected.
- **R5-01 (`_validate_statement_tokens` `INSERT VALUES`):** Every tuple validated; mixed-tenant inserts rejected.
- **R5-02 (`_validate_insert_select_projections`):** Every `SELECT` branch validated; `*` wildcards, `LEFT JOIN` nullable `tenant_id`, and CTE `tenant_id` projections rejected.
- **HMAC & Replay Protection:** `verify_edge_tenant_signature` + `AtomicNonceStore` verified locally.

## 2. Finding `AUDIT-02` — **RESOLVED**

| Field | Detail |
|---|---|
| **ID** | `AUDIT-02` |
| **Severity** | **HIGH** |
| **Affected File & Function** | `backend/app/tenant.py` — `_validate_statement_tokens` (`if head == "insert":`, L739–L749) |
| **Reproduction Steps** | Execute `INSERT OR REPLACE INTO components (id, tenant_id, name) VALUES ('c_b1', 'tenant_a', 'Overwritten')` on two-tenant SQLite DB containing `('c_b1', 'tenant_b', 'Victim B')`. |
| **Security Impact** | Previously deleted/overwrote `tenant_b`'s row on colliding global `PRIMARY KEY (id)`. |
| **Evidence (Post-Fix)** | Probe output: `AUDIT-02_INSERT_OR_REPLACE_ALLOWED: False Security invariant violation: only INSERT INTO or INSERT OR IGNORE INTO is permitted in TenantScopedDB.` Regression test `test_insert_or_replace_and_conflict_modifiers_rejected_preserving_other_tenant` **PASSED** (`REPLACE`, `ABORT`, `FAIL`, `ROLLBACK` rejected; `tenant_b` row preserved; `INSERT OR IGNORE` preserved). |
| **Recommended Remediation** | Restrict `INSERT` modifiers to `INSERT INTO` or `INSERT OR IGNORE INTO` only. *(Applied)* |
| **Retest Result** | **RESOLVED & VERIFIED** (`255 passed`). |
