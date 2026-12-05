# EI HUB TECH — Multi-Tenant SaaS Implementation Roadmap (Gap-Resolved)

**Status:** **GAP-RESOLVED DESIGN — AWAITING OWNER APPROVAL FOR PHASE A**

---

## 1. Phased Implementation Plan

| Phase | Scope | Key Deliverables |
|---|---|---|
| **Phase A: Platform Schema, `profiles` Rebuild & Edge Security** | Migrations `005`–`007` (`tenant_kgisl_eihub` + `profiles` rebuild + `password_resets` cleanup); `TenantHostMiddleware` with HMAC-signed `X-Tenant-Host` + 60s replay protection (`GAP-MT-01`); `TenantScopedDB`; `(tenant_id, uid)` cache key; lock down client Firestore (`GAP-MT-03`) | Zero-trust tenant resolution, `platform_audit_logs` (`GAP-MT-06`), all `MT-SEC-01`..`MT-SEC-13` tests passing |
| **Phase B: Super Admin Control Plane** | `/api/platform/*` endpoints + Super Admin UI | Create/suspend/archive/reactivate tenants, assign plans, invite tenant admins, view platform health & audit logs |
| **Phase C: Website Provisioning & Custom Domains** | `/api/public/tenant-config`, dynamic React theming, DNS `TXT` verification, Vercel Domains API SSL, R2 `tenants/{tenant_id}/` | Multi-template SPA, Tenant Website Settings, Tenant Data Export (`GET /api/admin/tenant/export`), 30-day archive -> hard purge |
| **Phase D: Dynamic Auth, Email & Quotas** | Per-tenant `allowed_email_domains_json`, Brevo `Reply-To` & daily quotas, per-tenant rate limits | Dynamic domain validation in `emailValidation.ts` & backend |
| **Phase E: Billing & Hybrid `D1ClientRegistry`** | Stripe/Razorpay webhooks, automated daily D1 backups, `D1ClientRegistry` routing `tenants.d1_database_id` (`GAP-MT-05`) | Enterprise physical D1 DB isolation & self-serve billing |

---

## 2. Performance Targets & Infrastructure Cost Considerations
- **Performance Targets:** Edge HMAC verification `< 1 ms`, tenant config LRU lookup `< 5 ms`, D1 tenant-scoped query `< 150 ms` warm, SPA entry bundle `< 220 kB` gzip.
- **Cost Considerations:** Cloudflare Workers Paid ($5/mo base, 10 GB/DB) + Render Standard ($25/mo) + Vercel Pro ($20/mo for custom domains) + Cloudflare R2 ($0.015/GB-mo).
