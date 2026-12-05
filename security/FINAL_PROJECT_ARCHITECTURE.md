# EI HUB TECH — Final Project Architecture

**Date:** 2026-12-05  
**Budget Constraint:** ₹0 (Zero billing — free tiers & open-source only)

---

## 1. High-Level Multi-Tenant Topology

1. **Edge Layer (Vercel Hobby + `middleware.ts`):**
   - Serves the React + Vite SPA (`frontend/dist`) and proxies `/api/*` to Render (`RENDER_BACKEND_URL`).
   - Strips any client-supplied `X-Tenant-ID` / `X-Tenant-Slug` headers.
   - Signs `X-Tenant-Host`, `X-Tenant-Host-Ts`, `X-Tenant-Host-Nonce`, and `X-Tenant-Host-Sig` using HMAC-SHA256 (`EDGE_TENANT_SIGNING_KEY`).
   - Enforces a 4.5 MB Edge request body limit.

2. **Application Layer (Python 3.13 + FastAPI on Render Free):**
   - `backend/app/tenant.py`: `verify_edge_tenant_signature`, `AtomicNonceStore` (30s replay window), `TenantContext`, `TenantScopedDB` (SQL AST/token validator), `D1ClientRegistry`.
   - `backend/app/main.py`: Existing EI HUB institutional APIs (auth, profiles, components, requests, purchase orders, imports, reports, notifications, crons).
   - `backend/app/api/routes/platform.py`: Central Super Admin Control Plane (`/api/platform/*`), strictly gated by `platform_admins` table.
   - `backend/app/api/routes/tenant_admin.py`: Tenant Admin Dashboard, Website Provisioning, Roles, Audit/Email Logs, Export (`/api/tenant-admin/*`), and Public Website Renderer (`/api/public/website`).
   - `backend/app/api/routes/storage.py`: Tenant-isolated file storage (`/api/storage/*`) with MIME, magic-byte, size, quota, and path-traversal enforcement.

3. **Data & Auth Layer:**
   - **Cloudflare D1 (`ei-hub-soi`):** Authoritative multi-tenant relational database (migrations `001`–`008`). `tenant_kgisl_eihub` is preserved as the first tenant.
   - **Firebase Authentication (Spark Free):** Identity provider; backend verifies ID tokens and enforces D1 `profiles` tenant membership (`verify_tenant_membership`).
   - **Brevo (Free Tier):** Transactional email delivery (`email_service.py`) with per-tenant sender name and reply-to support.

4. **Frontend Layer (React 18 + TypeScript + Vite 5):**
   - `TenantContext.tsx`: Fetches `/api/public/tenant-config` and clears tenant-sensitive storage/cache on tenant change.
   - **Portals:** Student (`/student/*`), Faculty (`/faculty/*`), Tenant Admin (`/admin/*`, `/admin/website`), Central Super Admin (`/platform/dashboard`), Public Tenant Website (`/site`).
