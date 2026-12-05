# EI HUB TECH — Final Environment Variables Reference

Never commit real secrets or API tokens to Git.

| Variable | Where Set | Purpose |
|---|---|---|
| `ENVIRONMENT` | Render | Set to `production` in production, `development` locally |
| `ALLOWED_ORIGINS` | Render | Comma-separated allowed frontend origins (e.g. `https://testcase-ei.vercel.app`) |
| `CLOUDFLARE_ACCOUNT_ID` | Render | Cloudflare account ID for D1 HTTP API |
| `CLOUDFLARE_API_TOKEN` | Render | Scoped D1 API token (never committed) |
| `CLOUDFLARE_D1_DATABASE_ID` | Render | Target D1 database ID (`ecf93e46-708d-44ca-885f-ffc169f0fce5`) |
| `FIREBASE_CREDENTIALS` | Render | Firebase Admin service account JSON |
| `JWT_SECRET_KEY` | Render | Backend signing secret |
| `BREVO_API_KEY` | Render | Brevo v3 SMTP/API key |
| `BREVO_SENDER_EMAIL` | Render | Verified Brevo sender email |
| `CRON_SECRET` | Render & Vercel | Shared secret for `/api/cron/*` endpoints |
| `EDGE_TENANT_SIGNING_KEY` | Vercel & Render | Shared HMAC-SHA256 key for `middleware.ts` <-> Render `X-Tenant-Host` |
| `EDGE_TENANT_SIGNING_KEY_PREV` | Render (optional) | Previous key during zero-downtime key rotation |
| `RENDER_BACKEND_URL` | Vercel | Render backend origin for `middleware.ts` proxy |
| `TENANT_STORAGE_ROOT` | Render (optional) | Directory for tenant file uploads (defaults to `backend/storage/tenants`) |
| `VITE_FIREBASE_*` | Vercel / `frontend/.env` | Public Firebase Web SDK config |
