# EI HUB TECH — Track B: Commercial Multi-Tenant SaaS Architecture

**Date:** 2026-12-09  
**Location:** `experiments/commercial-saas/` (Completely isolated from Track A production)  
**Policy:** Permanent ₹0 billing, no payment card, no Workers for Platforms, R2 disabled (`R2_ENABLED=false`).

---

## 1. Two-Track Separation Boundary

- **Track A (Institutional):** `frontend/` (`https://testcase-ei.vercel.app/`) + `backend/` (Render) + Production D1 (`ecf93e46-708d-44ca-885f-ffc169f0fce5`) + Production Firebase (`ei-hub-9a4a2`). **Untouched.**
- **Track B (Commercial SaaS):** `experiments/commercial-saas/` (`frontend/` for Cloudflare Pages + `worker/` for Cloudflare Workers + isolated D1 `eihub-saas-dev-db` + synthetic test tenants `tenant_alpha`, `tenant_beta`, `tenant_suspended`). **Zero shared credentials or database bindings.**

---

## 2. Track B Runtime Comparison (Python Workers vs. TypeScript Workers vs. Hybrid)

| Dimension | Python Workers (Pyodide) | TypeScript Workers (Track B Prototype) | Hybrid (Workers + Render/Container) |
|---|---|---|---|
| **Local Windows Dev** | **Blocked** (`pywrangler sync` `pyodide-3.14.2` bug; requires WSL2/Linux) | **Working** (`npx wrangler dev --local` + `workerd` + Miniflare D1) | Partial (Workers local + Docker local) |
| **CPU Budget (10 ms Free)** | High risk (CPython baseline already 6.25 ms/req on `/api/health`) | Low CPU (Web Crypto + D1 binding; 23.93 ms/req wall incl. D1) | Edge 10 ms + container heavy jobs |
| **OCR (`pytesseract`, Poppler)** | **Incompatible** | **Incompatible** | **Supported** (via container) |
| **PDF (`reportlab`)** | **Incompatible / High Risk** | **Incompatible** (use client `jspdf`) | **Supported** (client `jspdf` or container) |
| **Excel (`openpyxl`)** | Pure Python (heavy memory) | Use JS/TS SheetJS/CSV or client | **Supported** |
| **Storage (`storage.py`)** | Needs R2 (requires card) | Needs R2 (requires card); kept disabled (`501`) | Needs durable object store |
| **Zero-Billing Commercial** | Workers/D1 Free: Yes | Workers/D1/Pages Free: Yes | Render Free: "Not for production" |

**Decision:** Track B uses **Cloudflare Pages + Cloudflare TypeScript Workers + D1 Free + Firebase Spark + Brevo Free + client-side `jspdf`** for core multi-tenant SaaS, while **explicitly preserving** that server-side OCR (`pytesseract` + Poppler) and durable object storage (R2) require either a separate container/microservice or owner approval for R2 card activation.

---

## 3. Multi-Tenant Data, Auth & Isolation Design

- **Database Schema (`migrations/0001_saas_schema.sql`):** `tenant_plans`, `tenants`, `tenant_domains`, `tenant_settings`, `tenant_websites`, `profiles`, `components`, `requests`, `edge_nonces`, `tenant_files`, `audit_logs`.
- **Edge Tenant Assertion (`worker/src/tenant.ts`):** HMAC-SHA256 `X-Tenant-Host*` verification with 30s replay window, atomic `INSERT OR IGNORE INTO edge_nonces` (`consumeNonceAtomic`), and unconditional `403` rejection of `X-Tenant-ID` / `X-Tenant-Slug`.
- **SQL Isolation (`TenantScopedDB`):** Rejects multi-statement SQL, requires `tenant_id` in SQL and bound parameters, and blocks unbounded `UPDATE`/`DELETE`.
- **Auth (`worker/src/auth.ts`):** Web Crypto RS256 JWT verification + fail-closed D1 `profiles` lookup scoped to `tenant_id` + `is_active = 1`.
- **Website Builder & Public/Private Separation:** `/api/public/website` returns `status = 'published'` only; draft/suspended tenants return `404`/`403`.
- **Storage Isolation:** `tenant_files` enforces `tenant_id` scoping; `/api/storage/upload` returns `501` while `R2_ENABLED=false`.
- **Future Track A Onboarding:** EI HUB (`tenant_kgisl_eihub`) can be onboarded later only via an explicit, owner-approved migration script—never by pointing Track B dev at production D1.
