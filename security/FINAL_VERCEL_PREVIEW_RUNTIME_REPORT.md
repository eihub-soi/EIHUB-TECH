# EI HUB TECH — Final Vercel Preview Runtime Report

**Date:** 2026-12-05T11:31:35+05:30  
**Project:** `ei-hub/testcase-ei` (`prj_yMnLZ35zY4iUS3rOVu773PKWbPVc`)  
**Preview URL:** `https://testcase-llr7gf4uy-ei-hub.vercel.app`  
**Deployment ID:** `dpl_J6ugodskv8QM9saKvpwnHPuAsjZa`  
**Environment:** `preview` (`productionUrl: null`, `target: null`, `readyState: READY`)  
**Budget:** ₹0 (Vercel Hobby)

---

## 1. Live Vercel Preview Runtime Results (`vercel curl`)
| Endpoint / Route | Observed Status | Content-Type / Response | Result |
|---|---|---|---|
| `/` | `HTTP/1.1 200 OK` | `text/html; charset=utf-8` (`<!DOCTYPE html>`) | **PASS** |
| `/site` | `HTTP/1.1 200 OK` | `text/html; charset=utf-8` (`<!DOCTYPE html>`) | **PASS** |
| `/admin/website` | `HTTP/1.1 200 OK` | `text/html; charset=utf-8` (`<!DOCTYPE html>`) | **PASS** |
| `/platform/dashboard` | `HTTP/1.1 200 OK` | `text/html; charset=utf-8` (`<!DOCTYPE html>`) | **PASS** |
| `/api/public/tenant-config` | `HTTP/1.1 503 Service Unavailable` | `{"detail":"Edge tenant signing key not configured."}` | **PASS (Fail-Closed)** |
| `/api/health` | `HTTP/1.1 503 Service Unavailable` | `{"detail":"Edge tenant signing key not configured."}` | **PASS (Fail-Closed)** |

## 2. Security & Isolation Verification
- **No Production Fallback:** Live `/api/*` requests failed closed at `middleware.ts` (`503`) and did **not** fall back to `vercel.json` rewrites or `https://eihub-tech.onrender.com`.
- **Backend Staging Verification Status:** **PENDING** — No isolated staging Render backend is deployed; therefore live Preview-to-staging HMAC forwarding, invalid signature rejection, and nonce replay on a live staging server remain pending until an isolated staging backend + Preview `EDGE_TENANT_SIGNING_KEY` + `RENDER_BACKEND_URL` are configured. (All 6 `middleware.ts` scenarios and 6 backend Preview guard scenarios passed locally in `test_preview_isolation.mjs` and `test_preview_backend.py`.)
- **Production Untouched:** `productionUrl: null`; production domain, production D1 (`ei-hub-soi`), Firebase, and Render were **not** modified.
- **Zero Billing:** Deployed on Vercel Hobby (`₹0`); no billing activated.
