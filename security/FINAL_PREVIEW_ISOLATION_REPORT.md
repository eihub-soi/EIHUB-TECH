# EI HUB TECH — Final Preview Isolation Safety Report

**Audit Date:** 2026-12-05  
**Budget Constraint:** ₹0 (Zero billing)  
**Final Verdict:** **SAFE FOR CONTROLLED PREVIEW**

---

## 1. Preview Isolation Controls Implemented & Verified

1. **`middleware.ts` — No Production Fallback in Preview:**
   - Detects `VERCEL_ENV === "preview"` or `ENVIRONMENT === "preview"`.
   - If `RENDER_BACKEND_URL` is missing, malformed, uses an unsafe protocol (non-`https:` outside `localhost`/`127.0.0.1`), or points to `eihub-tech.onrender.com`, `middleware.ts` **fails closed with HTTP `503`** and never routes Preview traffic to production.
2. **Dedicated `EDGE_TENANT_SIGNING_KEY`:**
   - Preview must use a dedicated Preview-only `EDGE_TENANT_SIGNING_KEY` distinct from production. Missing key fails closed with HTTP `503`.
3. **Firebase Project Isolation:**
   - `frontend/src/firebase/client.ts` disables client Firebase initialization if `VITE_VERCEL_ENV === "preview"` (or `VITE_ENVIRONMENT === "preview"`) and `VITE_FIREBASE_PROJECT_ID === "ei-hub-9a4a2"`.
   - `backend/app/main.py` (`ensure_firebase_initialized`) blocks initializing Firebase Admin against `ei-hub-9a4a2` when `ENVIRONMENT == "preview"` or `VERCEL_ENV == "preview"`.
4. **Brevo Email Sending Disabled in Preview:**
   - `backend/app/services/email_service.py` (`_is_email_disabled`) short-circuits `send_brevo_email` and `send_brevo_email_advanced` (`return False` without network calls) whenever `ENVIRONMENT == "preview"`, `VERCEL_ENV == "preview"`, or `DISABLE_EMAIL_SENDING == "true"`.
5. **Preview Crons & Production D1 Protection:**
   - `/api/cron/check-reminders` and `/api/cron/process-account-deletions` return `{"status": "skipped", "reason": "Cron jobs disabled in Preview mode."}` in Preview.
   - `backend/app/main.py` (`get_db_client`) blocks connecting to production D1 (`ecf93e46-708d-44ca-885f-ffc169f0fce5`) in Preview mode (`503`).
6. **Zero-Billing (₹0) Confirmation:**
   - Vercel Preview deployments are included in the free Hobby tier; `vercel.json` crons (`0 9 * * *`, `0 10 * * *`) and `render.yaml` (`plan: free`) require ₹0.

---

## 2. Observed Test Results (All 12 Isolation Probes Passed)

### A. `middleware.ts` (esbuild + Node, `PREVIEW_MIDDLEWARE_TESTS=PASS (6/6)`)
- Missing `EDGE_TENANT_SIGNING_KEY` → **HTTP `503`**
- Missing `RENDER_BACKEND_URL` in Preview → **HTTP `503`** (never falls back to `eihub-tech.onrender.com`)
- `RENDER_BACKEND_URL=https://eihub-tech.onrender.com` in Preview → **HTTP `503`**
- Invalid/non-HTTPS staging URLs (`not-a-url`, `http://...`, `ftp://...`) → **HTTP `503`**
- Oversized POST body (`4,500,001` bytes) → **HTTP `413`**
- Valid staging Preview request → strips `X-Tenant-ID` / `X-Tenant-Slug` and attaches HMAC `X-Tenant-Host-Sig`

### B. Backend Preview Guards (`PREVIEW_BACKEND_GUARDS=PASS (6/6)`)
- Production Firebase project (`ei-hub-9a4a2`) blocked in Preview (`firebase_initialized is False`)
- Invalid HMAC signature → **HTTP `403`**
- Spoofed `X-Tenant-ID` header → **HTTP `403`**
- Replayed nonce → **HTTP `403`**
- Brevo `send_brevo_email` in Preview → **`False`** (no outbound API call)
- `/api/cron/check-reminders` & `/api/cron/process-account-deletions` in Preview → **`200 {"status": "skipped"}`**

---

## 3. Final Verdict
**`SAFE FOR CONTROLLED PREVIEW`** — No deployment was performed; awaiting explicit owner authorization.
