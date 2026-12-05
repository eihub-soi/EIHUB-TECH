# EI HUB TECH — Final Deployment Guide & Vercel Preview Verification

**Status:** **DEPLOYMENT READY (NOT DEPLOYED)** — Requires explicit owner approval before any Preview or production deployment.

---

## 1. Pre-Deployment Prerequisites
1. Verify `render.yaml` uses `plan: free` (₹0).
2. Confirm all required secrets are configured in Render and Vercel dashboards (`FINAL_ENVIRONMENT_VARIABLES.md`).
3. Back up production D1 (`ei-hub-soi`) before running migrations `005`–`008`.
4. Bootstrap at least one active Super Admin row in `platform_admins` for your Firebase UID/email.

## 2. Safe Vercel Preview Verification Procedure (`R5-03`)
Once the owner authorizes an isolated Preview deploy:
1. Deploy a Vercel Preview build (do **not** promote to production).
2. Send a signed request through the Preview URL to `/api/public/tenant-config`:
   - Verify `middleware.ts` attaches `X-Tenant-Host`, `X-Tenant-Host-Ts`, `X-Tenant-Host-Nonce`, and `X-Tenant-Host-Sig`.
   - Verify Render accepts the request and returns `tenant_kgisl_eihub`.
3. Replay the exact same `X-Tenant-Host-Nonce` within 30 seconds -> verify HTTP `403` (`Replayed tenant-host nonce`).
4. Send a request with a spoofed `X-Tenant-ID: tenant_other` header -> verify `middleware.ts` strips it and Render rejects direct spoofed headers with `403`.
5. Send a `> 4.5 MB` payload -> verify HTTP `413` from `middleware.ts`.

## 3. Production Go-Live (Only After Owner Approval)
1. Apply D1 migrations `005` -> `006` -> `007` -> `008` after D1 export backup.
2. Deploy Render backend (`plan: free`) and verify `/api/health`.
3. Promote Vercel Preview to production and verify `/site`, `/`, `/admin/website`, and `/platform/dashboard`.
