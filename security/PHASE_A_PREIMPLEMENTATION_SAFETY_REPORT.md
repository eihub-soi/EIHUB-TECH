# EI HUB TECH — Phase A Pre-Implementation Safety Report

**Date:** 2026-12-04  
**Phase A Gate Decision:** **SAFE TO BEGIN PHASE A (CONDITIONAL ON OWNER APPROVAL OF PREREQUISITES BELOW)**  
*(Zero application code, D1, Firebase/Firestore, or deployment changes were made during this safety gate.)*

---

## 1. Frontend Firestore Audit (`frontend/src/`)

- **Scan Command:** `Select-String -Pattern "firebase/firestore|getFirestore|onSnapshot|getDoc|getDocs|setDoc|updateDoc|deleteDoc|addDoc|collection\("` across `frontend/src/`.
- **Observed Result:** Only `frontend/src/firebase/client.ts:3,30` imports `getFirestore` and exports `db`. Every other `firebase/client` import (`AuthContext.tsx`, `UserManagement.tsx`, `LoginPage.tsx`, `ResetPasswordPage.tsx`, `VerifyReceipt.tsx`, `mockEngine.ts`, `api.ts`) uses `auth` / `firebaseConfig` only — **zero frontend components perform direct Firestore reads or writes**.
- **Impact of Denying All 6 Collections (`allow read, write: if false;`):** **Zero existing features will break.** All UI data flows through FastAPI + D1 (`/api/profiles/*`, `/api/components/*`, `/api/requests/*`, `/api/purchase-orders/*`, `/api/notifications/*`, `/api/activity-logs`).

---

## 2. HMAC Edge-to-Backend Verification & Multi-Instance Render Compatibility

- **Canonicalization:** Lowercase trimmed hostname (`host.strip().lower().split(":")[0]`), uppercase HTTP method, raw request path, UTC integer epoch seconds (`ts`), and UUIDv4 `nonce`:  
  `canonical = f"{method}|{path}|{host}|{ts}|{nonce}"`
- **Multi-Instance Render Nonce Replay Gap Identified:** An in-memory 60s TTL cache (`TTLMemCache`) is **per-process** and does **not** protect against replay across multiple Render worker instances.
- **Required Fix Before Phase A Cutover:** Enforce a **30-second** timestamp window (`|now - ts| <= 30`) AND use a **shared atomic nonce store** (Redis `SET edge_nonce:{nonce} 1 EX 30 NX` or D1 `INSERT OR IGNORE INTO edge_nonces ...` with `changes == 1` check) when multi-instance scaling is enabled.
- **Key Rotation & Fail-Closed:** Verify `X-Tenant-Host-Sig` using `hmac.compare_digest` against `EDGE_TENANT_SIGNING_KEY` (and `EDGE_TENANT_SIGNING_KEY_PREV` during rotation). Missing, expired, replayed, or invalid signatures, as well as client-supplied `X-Tenant-ID`, `X-Tenant-Slug`, or unsigned `X-Forwarded-Host`, **must fail closed with HTTP 403**.

---

## 3. D1 Migration `006` Isolated Simulation (`backups/eihub-d1-backup-2026-12-04.sql`)

- **Pre-Simulation State (`:memory:` SQLite after `001`–`004`):** `profiles: 178` (`16` columns including `auth_sync_status`), `requests: 1`, **`password_resets: 1`** (important discovery: 1 legacy row exists in production D1 backup!).
- **Post-Rebuild Verification (`SIM_EXIT=0`):**
  - `profiles` rebuilt into `profiles_new` (`17` columns: `tenant_id` + all `16` existing columns): **`178` rows preserved**, `0` orphaned `requests.student_id`.
  - `UNIQUE(tenant_id, LOWER(email))` and `UNIQUE(tenant_id, firebase_uid)` verified: same email succeeded across `tenant_kgisl_eihub` and `tenant_b`; duplicate email in `tenant_kgisl_eihub` raised `sqlite3.IntegrityError`.
- **`password_resets` Safety Requirement:** Because `password_resets` has **1** historical row in `ei-hub-soi`, Migration `006` must **not** blindly `DROP TABLE password_resets`; instead, add `tenant_id` (backfilling `'tenant_kgisl_eihub'`) or archive the row before dropping.
- **Rollback:** Pre-migration Wrangler export (`backups/ei_hub_pre_mt.sql`) restores cleanly in `:memory:` and via `wrangler d1 execute --file=...`.

---

## 4. Existing Application Impact & Backward Compatibility

- **Affected Backend Flows:** `get_current_user` / `resolve_profile_by_identity` / `USER_PROFILE_CACHE` (must key by `(tenant_id, uid)`), `/api/profiles/sync`, `/api/auth/me`, `/api/components*`, `/api/requests*`, `/api/purchase-orders*`, `/api/imports/*`, `/api/notifications*`, `/api/admin/reports/*`, `/api/account-deletions*`, `/api/auth/otp*`.
- **Backward Compatibility Guarantee:** During Phase A transition, `ei-hub-soi` data maps to `tenant_kgisl_eihub` (`testcase-ei.vercel.app`, `allowed_email_domains: ["kgkite.ac.in", "kgisl.com"]`), preserving all existing API paths, JSON schemas, and user workflows.

---

## 5. Measurable Acceptance Criteria & Unresolved Risks

| Prerequisite | Measurable Test | Risk if Unmet |
|---|---|---|
| Edge HMAC + shared atomic nonce replay | Forge/replay `X-Tenant-Host-Sig` across 2 app instances -> HTTP 403 | Cross-instance replay within TTL window |
| `profiles` rebuild preserves 178 rows + 16 cols | Run `006` on copy of `eihub-d1-backup-2026-12-04.sql` -> `178` rows, `0` orphans | Data loss or `IntegrityError` |
| `password_resets` 1 legacy row preserved/archived | Assert `password_resets` row archived or tenant-scoped before any drop | Loss of historical audit row |
| Zero direct frontend Firestore dependency | Static scan + E2E suite pass with `firestore.rules` `allow read, write: if false` | Broken UI if client Firestore is added later |
| Existing 210 backend + frontend tests pass | `pytest` (`210+` passed) & `npm test` (`EXIT=0`) after Phase A changes | Regression in single-tenant institution flows |

**Conclusion:** Phase A can **safely begin** once the owner approves: (1) `EDGE_TENANT_SIGNING_KEY` + shared atomic nonce strategy, (2) preserving/archiving the 1 `password_resets` row, and (3) Phase A local implementation authorization.
