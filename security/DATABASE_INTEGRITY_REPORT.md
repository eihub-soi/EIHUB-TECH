# EI HUB TECH — Database Integrity & SQLite Tracking Report

**Database:** Cloudflare D1 **`ei-hub-soi`** (`ecf93e46-708d-44ca-885f-ffc169f0fce5`)  
**Inspection Mode:** **100% Read-Only**

## 1. Identity, Ledger & Integrity (`PASS`)

- `wrangler.toml:6` reconciled to `database_name = "ei-hub-soi"`.
- `schema_migrations` has all 4 migrations (`001`–`004`), `verify_schema_compatibility()` returns `{'compatible': True, 'tables': 15}`.
- Live read-only checks (`D1_AUDIT_EXIT=0`): `DUPS: {email: 0, firebase_uid: 0, verification_token: 0, request_code: 0}`, `ORPHANS: {req_student: 0, req_component: 0, invoice_items: 0}`, `profiles: 178`, `requests: 1`, `missing_tokens: 0`.

## 2. Tracked Local SQLite Files Proposal (`PENDING OWNER APPROVAL`)

| Tracked File | Required in Production? | Proposed Safe Removal Command |
|---|---|---|
| `database/database.db` | **No** (local dev SQLite; Render uses Cloudflare D1) | `git rm --cached database/database.db` |
| `.wrangler/state/v3/d1/miniflare-D1DatabaseObject/5602aeb37374e5f05be713bc301c6ecb7e23ed8462e56ad7a86990b8aad8c179.sqlite` | **No** (local Wrangler miniflare dev state) | `git rm --cached .wrangler/state/v3/d1/miniflare-D1DatabaseObject/5602aeb37374e5f05be713bc301c6ecb7e23ed8462e56ad7a86990b8aad8c179.sqlite` |

*Note:* Both files remain untouched until explicit owner approval; `.gitignore` and `.dockerignore` already exclude `*.db` and `*.sqlite`.
