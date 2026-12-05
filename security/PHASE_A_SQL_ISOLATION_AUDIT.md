# EI HUB TECH — Phase A SQL Isolation Audit

## 1. `TenantScopedDB` Adoption
- `TenantScopedDB` and `get_tenant_db` are defined in `backend/app/tenant.py` and `backend/app/main.py` (L1495–1496).
- **Finding:** **0 endpoints** in `backend/app/main.py` or `backend/app/api/routes/import_data.py` call `get_tenant_db` or `TenantScopedDB`. All endpoints call raw `db_query`, `db_execute`, or `db_batch` directly.
- **Classification:** **FAIL** (for full enforcement; `TenantScopedDB` itself is unit-tested in `test_phase_a_multi_tenant.py`).

---

## 2. Scoped SQL Queries (Verified)
Only the following queries enforce `tenant_id`:
1. `backend/app/main.py` `_resolve_tenant_for_host`: `SELECT t.id, ... FROM tenant_domains d JOIN tenants t ON t.id = d.tenant_id WHERE d.hostname = ? AND d.verified_at IS NOT NULL` (**PASS**).
2. `backend/app/main.py` `GET /api/public/tenant-config`: `SELECT ... FROM tenant_settings WHERE tenant_id = ? LIMIT 1` (**PASS**).
3. `backend/app/main.py` `GET /api/components`: `SELECT * FROM components WHERE tenant_id = ? ORDER BY created_at DESC` (**PASS**).
4. `backend/app/main.py` `GET /api/requests`: `WHERE r.tenant_id = ?` with `LEFT JOIN profiles s ON r.student_id = s.id AND s.tenant_id = r.tenant_id` (and same for `a`, `ar`, `c`) (**PASS**).
5. `backend/app/main.py` `GET /api/purchase-orders`: `SELECT * FROM purchase_orders WHERE tenant_id = ? ORDER BY created_at DESC` (**PASS**).
6. `backend/app/tenant.py` `AtomicNonceStore.consume_nonce`: `INSERT OR IGNORE INTO edge_nonces (nonce, host, expires_at) VALUES (?, ?, ?)` (**PASS** — platform table).

---

## 3. Unscoped SQL Queries (Cross-Tenant Risks)

| Area | File & Location | Unscoped SQL Pattern | Risk |
|---|---|---|---|
| Auth / Identity | `main.py` `resolve_profile_by_identity` (L1927–1961), `resolve_target_profile` (L3285–3290) | `SELECT ... FROM profiles WHERE firebase_uid = ?` / `WHERE id = ?` / `WHERE LOWER(email) = ?` | Cross-tenant profile collision & missing `tenant_id` on `current_user` (**FAIL**) |
| Password Reset & OTP | `main.py` L2255, L2338, L2343, L2363, L2408, L2425, L2430 | `profiles` & `otp_verifications` queries/inserts/updates omit `tenant_id` | Cross-tenant OTP/reset interference (**FAIL**) |
| Components Write | `main.py` L2527, L2554, L2575, L2607, L2624, L2630, L2636 | `INSERT/UPDATE/DELETE` on `components` by `id` or `LOWER(name)` without `tenant_id` | Cross-tenant IDOR & global name collision (**FAIL**) |
| Requests Write & Verify | `main.py` L2874–2930, L3011, L3094–3136, L3162–3184, L3196–3220, L3234–3272 | `SELECT/UPDATE` on `requests`, `components`, `profiles` by `id` without `tenant_id` | Cross-tenant borrow/approve/reject/return IDOR (**FAIL**) |
| Profiles CRUD & Admin | `main.py` L4629, L4805, L4807, L4819, L5867–5892 | `SELECT * FROM profiles`, `account_deletion_jobs`, `audit_logs` without `tenant_id` | Cross-tenant PII leak & account deletion IDOR (**FAIL**) |
| Audit Logs & Notifications | `main.py` L2202, L2228, L6314, L6343, L6354, L6366 | `audit_logs` and `notifications` `INSERT/SELECT/UPDATE` omit `tenant_id` | Cross-tenant log leak (**FAIL**) |
| Purchase Orders Write | `main.py` L6407, L6415, L6432, L6457, L6466, L6480, L6494, L6504, L6510, L6522 | `INSERT/UPDATE/DELETE` on `purchase_orders` and `components` by `id` without `tenant_id` | Cross-tenant PO/stock IDOR (**FAIL**) |
| Reports & Overview | `main.py` L6796–6826, L6886–6935 | `fetch_filtered_report_data` and `get_system_overview` query all `components`, `requests`, `profiles` | Cross-tenant data export (**FAIL**) |
| Cron Reminders | `main.py` L6545–6551 | `SELECT r.*, ... FROM requests r JOIN components c ... JOIN profiles s ...` | Unscoped reminder processing (**FAIL**) |
| Imports (`import_data.py`) | `import_data.py` L419, L521, L568, L592, L2179–2294, L2578, L2646–2825 | All `SELECT/INSERT/UPDATE` on `components`, `suppliers`, `purchase_invoices`, `purchase_invoice_items`, `purchase_orders` omit `tenant_id` | Cross-tenant import overwrite & duplicate collision (**FAIL**) |
