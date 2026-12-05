# EI HUB TECH — Performance Audit Report

**Audit Date:** 2026-12-04  
**Status:** **PASS** (Local startup, API, D1 HTTP latency, and frontend bundle metrics verified; live Render cold-start latency `NOT VERIFIED` until deploy)

## 1. Backend Startup & Endpoint Latency (`TestClient`, 5 requests/endpoint)

| Metric / Endpoint | Avg Latency | Max Latency | Target | Status |
|---|---|---|---|---|
| App Import & Firebase Init (`TESTING=True`) | `1051.2 ms` | `1051.2 ms` | `< 3000 ms` | **PASS** |
| `GET /api/health` (Tesseract + Poppler checks) | `40.26 ms` | `53.11 ms` | `< 200 ms` | **PASS** |
| `GET /api/components` (cold SQLite `43.9 ms`, warm `~0.7 ms`) | `11.52 ms` | `47.26 ms` | `< 100 ms` | **PASS** |
| `GET /api/requests` | `3.38 ms` | `5.06 ms` | `< 100 ms` | **PASS** |
| `GET /api/auth/me` | `2.84 ms` | `3.54 ms` | `< 100 ms` | **PASS** |

## 2. Live Cloudflare D1 HTTP API Latency (`ei-hub-soi`)

- Ledger query: `1062.4 ms` (includes initial TLS handshake)
- 7 sequential integrity queries: `1313.3 ms` (~`187.6 ms`/query)
- Caching & middleware: `USER_PROFILE_CACHE`, `GZipMiddleware(minimum_size=1000)`, O(1) `Content-Length` check in `request_size_limit_middleware`.

## 3. Frontend Production Bundle (`vite build`, 2862 modules)

- Main entry (`index-*.js`): `188.65 kB` (`89.75 kB` gzip)
- Lazy-loaded routes: 18 modules (`1.44 kB` – `111.26 kB`)
- Precached PWA entries: `55` (`6227.77 KiB` total)
