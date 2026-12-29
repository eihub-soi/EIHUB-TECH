# EI HUB TECH — Post-Release Rate Limiting Plan & Student/Admin Acceptance Procedures

**Baseline Release:** `main` @ `b56da59cee2807fe22f741c09b55257cc2cdf6e8` | Worker: `a97ffb85-b923-4912-8972-a11561c91d5b` | Vercel: `dpl_EMktG4B8dYBSVUyANsWFxgrxTRpa`

---

## 1. General Non-Authentication API Rate Limiting Plan

### Current Implementation (`workers/track-a/src/rate_limit.ts`)
- **Pre-Auth Sensitive Paths & Auth Failures:** Persisted across isolates via `FILES_KV` (`checkPreAuthRateLimitPersistent`, `recordAuthFailure`), failing open to isolate memory on KV errors.
- **General Unauthenticated & Authenticated Tiers (`checkPreAuthRateLimit`, `checkAuthenticatedRateLimit`):** Isolate-local `Map` buckets (`minuteBuckets`, `burstBuckets`).
  - Shared Campus NAT IP Ceiling (`NAT_IP_CEILING`, default `10000/min`): High ceiling when a valid `Bearer` token is present so students behind a single campus NAT IP do not block each other.
  - Per-User Post-Auth Tiers (`standard: 100/min`, `search: 60/min`, `upload: 30/min`), keyed by `scopeKey + SHA-256(userId) + routeGroup + tier`.

### Architecture Comparison

| Criterion | Cloudflare WAF Rate Limiting Rules | Cloudflare Durable Objects (Recommended) |
|---|---|---|
| **Campus Shared-IP Handling** | Coarse IP-only matching on Free/Pro; cannot key by verified Firebase `uid` or Worker `userId` after JWT verification. | Keys **Layer 1** by campus NAT IP ceiling and **Layer 2** by `SHA-256(userId) + routeGroup + tier` atomically. |
| **Endpoint Sensitivity** | Limited URL/method matching; Free tier allows 1 rule (10s window). | Full parity with existing `upload` (30/min), `search` (60/min), `standard` (100/min), and `burstPer5s` tiers. |
| **Cost** | Requires Cloudflare-proxied custom domain + Pro/Business plan for multiple/longer-window rules. | Requires Workers Paid plan (\$5/mo base + \$0.15/M requests + DO duration). |
| **Operational Complexity** | Low (dashboard/Terraform edge rule), but requires migrating off `workers.dev` to a proxied custom zone. | Medium (add `RateLimiterDO` class, `durable_objects` binding, and SQLite/in-memory alarm cleanup in `wrangler.production.jsonc`). |

### Recommended Architecture
- **Recommended:** **Cloudflare Durable Objects (`RateLimiterDO`)** sharded by `userHash` (for Layer 2 authenticated traffic) and `ipHash` (for Layer 1 unauthenticated traffic), with a 150 ms timeout and fail-open fallback to isolate-local `Map` buckets if the DO call errors.
- **Why:** Campus users share a single institutional NAT IP. WAF IP-only rules risk blocking legitimate students during lab sessions, whereas Durable Objects preserve EI HUB TECH's exact per-user `checkAuthenticatedRateLimit` isolation without requiring a custom DNS zone migration.
- **Status:** **Not provisioned** (requires Workers Paid plan and `wrangler.production.jsonc` binding approval).

---

## 2. Safe Read-Only Browser Acceptance Procedures (Student & Admin)

> **Rule:** Execute using existing authorized test accounts on `https://ei-hub.vercel.app`. Do **not** submit requests, approve/reject requests, create/delete users, or confirm purchase bills.

### A. Student Account (`https://ei-hub.vercel.app`)
1. **Auth & Session:** Sign in on `/` as Student → verify redirect to `/student/dashboard` and `Sign Out` button works.
2. **Profile & Navigation:** Open `/student/profile` → verify institutional email, department, batch, and role (`student`); verify `/student/browse`, `/student/requests`, `/student/history`, `/student/returns`, `/student/notifications` load with 0 console/5xx errors.
3. **Inventory & Requests (Read-Only):** Search/filter components on `/student/browse`; inspect existing request quantity/duration/status on `/student/requests` and `/student/history`.
4. **Permission Boundaries:** Navigate directly to `/faculty/pending-requests` and `/admin/users` → verify frontend route guard redirects back to `/student/dashboard` and Worker rejects direct `/api/admin/profiles` calls with `403`.

### B. Admin Account (`https://ei-hub.vercel.app`)
1. **Auth & Session:** Sign in on `/` as Admin → verify redirect to `/admin/dashboard` and `Sign Out` works.
2. **Admin-Only Views (Read-Only):** Open `/admin/users` (verify Student/Faculty list loads), `/admin/system-settings` (departments, academic years, batches), `/admin/inventory`, `/admin/purchase-orders`, `/admin/import`, `/admin/stock-history`, `/admin/pending-requests`, `/admin/return-approvals`, `/admin/reports`.
3. **Permission & Audit Verification:** Verify audit history and reports load without 4xx/5xx errors; do not submit any create/edit/delete forms.
