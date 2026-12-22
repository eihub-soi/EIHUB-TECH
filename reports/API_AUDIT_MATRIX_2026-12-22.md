# EI HUB — Complete API Audit Matrix

**Date:** 2026-12-22  
**Frontend:** `https://testcase-ei.vercel.app` (`frontend/src`)  
**Edge Proxy:** `middleware.ts` (Vercel Edge HMAC-SHA256 signing + 15s timeout + idempotent GET/HEAD retry)  
**Backend:** `eihub-track-a-worker-production` (`workers/track-a/src`)  
**Database:** Cloudflare D1 (`ei-hub-soi`)  

---

## 1. Summary

- **Total Active Frontend API Endpoints:** 56 unique `(METHOD, path)` operations across 17 frontend files
- **Total Backend Route Handlers:** 72 unique `(METHOD, path)` handlers across `index.ts`, `routes_workflows.ts`, and `stock_entries.ts` (includes cron, storage, import aliases, and backward-compatible return aliases)
- **Matched Frontend → Backend Routes:** 56 / 56 (100%)
- **Missing or Mismatched Routes:** 0
- **Removed/Obsolete Endpoints Still Referenced in Active Code:** 0 (`/api/public/tenant-config` was previously eliminated; PWA updated to `autoUpdate` to purge stale client caches)

---

## 2. Complete Frontend-to-Backend API Inventory

| # | Frontend File & Function | Method | API Endpoint | Backend Handler | Auth | Required Role | Expected Response | Status |
|---|---|---|---|---|---|---|---|---|
| 1 | `utils/api.ts` / Edge health | `GET` | `/api/health` | `index.ts:184` | Public + HMAC | Any | `200 { status, healthy, database_connected, db_latency_ms }` (`503` if D1 down) | MATCHED |
| 2 | `LoginPage.tsx` (`useEffect`) | `GET` | `/api/public/academic-options` | `index.ts:211` | Public + HMAC | Any | `200 { departments, academic_years, batches }` | MATCHED |
| 3 | `VerifyReceipt.tsx` (`loadVerification`) | `GET` | `/api/requests/verify/:code` | `index.ts:249` | Public (opt. Bearer) + HMAC | Any (staff sees actions) | `200 { request, items, can_update_status }` | MATCHED |
| 4 | `VerifyReceipt.tsx` (`loadVerification`) | `GET` | `/api/components/verify/:code` | `index.ts:249` | Public (opt. Bearer) + HMAC | Any | `200 { component, can_update_status }` | MATCHED |
| 5 | `ForgotPasswordPage.tsx`, `UserManagement.tsx`, `brevoService.ts` | `POST` | `/api/auth/reset-link` | `routes_workflows.ts:260` | Public + HMAC (rate-limited) | Any | `200 { sent, message }` | MATCHED |
| 6 | `brevoService.ts` (`sendOtp`) | `POST` | `/api/auth/otp` | `routes_workflows.ts:374` | Public + HMAC (rate-limited) | Any | `200 { sent, expires_in }` | MATCHED |
| 7 | `brevoService.ts` (`verifyOtp`) | `POST` | `/api/auth/otp/verify` | `routes_workflows.ts:443` | Public + HMAC (rate-limited) | Any | `200 { verified: true }` | MATCHED |
| 8 | `d1_client.ts` (`getCurrentUser`) | `GET` | `/api/auth/me` | `index.ts:411` | Firebase Bearer + HMAC | Authenticated | `200 { ...user, is_active, user }` | MATCHED |
| 9 | `AuthContext.tsx`, `mockEngine.ts` (`syncWithD1`) | `GET` | `/api/profiles` | `index.ts:417` | Firebase Bearer + HMAC | Authenticated | `200` caller profile object | MATCHED |
| 10 | `AuthContext.tsx`, `LoginPage.tsx`, `mockEngine.ts` | `POST` | `/api/profiles/sync` | `routes_workflows.ts:812` | Firebase Bearer + HMAC | Authenticated / Admin | `200`/`201` synced profile | MATCHED |
| 11 | `UserManagement.tsx`, `adminProfilesCache.ts` | `GET` | `/api/admin/profiles` | `routes_workflows.ts:645` | Firebase Bearer + HMAC | Faculty / Admin | `200 { items, next_cursor, has_more, limit }` | MATCHED |
| 12 | `UserManagement.tsx`, `mockEngine.ts` | `PUT` | `/api/profiles/:id` | `routes_workflows.ts:1044` | Firebase Bearer + HMAC | Admin (or self-safe fields) | `200` updated profile | MATCHED |
| 13 | `mockEngine.ts` (`deleteProfile`) | `DELETE` | `/api/profiles/:id` | `routes_workflows.ts:1230` | Firebase Bearer + HMAC | Admin | `200 { deleted: true }` | MATCHED |
| 14 | `AdminDashboard.tsx` | `GET` | `/api/admin/system-overview` | `index.ts:1758` | Firebase Bearer + HMAC | Admin | `200 { counts: { components, requests, profiles } }` | MATCHED |
| 15 | `mockEngine.ts`, `ReportsAnalytics.tsx`, `PurchaseBillImport.tsx` | `GET` | `/api/components` | `index.ts:506` | Firebase Bearer + HMAC | Authenticated (disabled hidden for Student) | `200` component list / paginated | MATCHED |
| 16 | `mockEngine.ts` (`addComponent`) | `POST` | `/api/components` | `index.ts:640` | Firebase Bearer + HMAC | Faculty / Admin | `201` created component + stock entry | MATCHED |
| 17 | `mockEngine.ts` (`updateComponent`) | `PUT` | `/api/components/:id` | `index.ts:774` | Firebase Bearer + HMAC | Faculty / Admin | `200` updated component | MATCHED |
| 18 | `mockEngine.ts` (`toggleComponentStatus`) | `PATCH` | `/api/components/:id/status` | `index.ts:742` | Firebase Bearer + HMAC | Faculty / Admin | `200` updated status | MATCHED |
| 19 | `mockEngine.ts` (`deleteComponent`) | `DELETE` | `/api/components/:id` | `index.ts:897` | Firebase Bearer + HMAC | Faculty / Admin | `200 { deleted: true }` | MATCHED |
| 20 | `mockEngine.ts` (`syncWithD1`) | `GET` | `/api/requests` | `index.ts:939` | Firebase Bearer + HMAC | Authenticated (scoped for Student) | `200 { items, next_cursor, has_more }` | MATCHED |
| 21 | `mockEngine.ts` (`getRequestById`) | `GET` | `/api/requests/:id` | `index.ts:1361` | Firebase Bearer + HMAC | Owner / Faculty / Admin | `200` request details | MATCHED |
| 22 | `mockEngine.ts` (`submitRequest`) | `POST` | `/api/requests/submit` | `index.ts:1024` | Firebase Bearer + HMAC | Authenticated | `201` created request + items | MATCHED |
| 23 | `mockEngine.ts`, `VerifyReceipt.tsx` | `POST` | `/api/requests/:id/approve` | `index.ts:1130` | Firebase Bearer + HMAC | Faculty / Admin | `200` approved & stock decremented | MATCHED |
| 24 | `mockEngine.ts`, `VerifyReceipt.tsx` | `POST` | `/api/requests/:id/reject` | `index.ts:1315` | Firebase Bearer + HMAC | Faculty / Admin | `200` rejected | MATCHED |
| 25 | `mockEngine.ts` (`submitReturnRequest`) | `POST` | `/api/requests/:id/return-request` | `routes_workflows.ts:1762` | Firebase Bearer + HMAC | Owner / Faculty / Admin | `200`/`201` created return request | MATCHED |
| 26 | `mockEngine.ts` (`fetchReturnRequests`) | `GET` | `/api/return-requests` | `routes_workflows.ts:1336` | Firebase Bearer + HMAC | Authenticated (scoped for Student) | `200 { items, next_cursor, has_more }` | MATCHED |
| 27 | `mockEngine.ts` (`approveReturnRequest`) | `POST` | `/api/return-requests/:id/approve` | `routes_workflows.ts:1703` | Firebase Bearer + HMAC | Faculty / Admin | `200` return approved & stock restocked | MATCHED |
| 28 | `mockEngine.ts` (`rejectReturnRequest`) | `POST` | `/api/return-requests/:id/reject` | `routes_workflows.ts:1713` | Firebase Bearer + HMAC | Faculty / Admin | `200` return rejected | MATCHED |
| 29 | `mockEngine.ts` (legacy alias) | `POST` | `/api/requests/:id/return-approve` | `routes_workflows.ts:1883` | Firebase Bearer + HMAC | Faculty / Admin | `200` return approved | MATCHED |
| 30 | `mockEngine.ts` (legacy alias) | `POST` | `/api/requests/:id/return-reject` | `routes_workflows.ts:1901` | Firebase Bearer + HMAC | Faculty / Admin | `200` return rejected | MATCHED |
| 31 | `mockEngine.ts`, `VerifyReceipt.tsx` | `POST` | `/api/requests/:id/return-process` | `routes_workflows.ts:1919` | Firebase Bearer + HMAC | Faculty / Admin | `200` return processed | MATCHED |
| 32 | `mockEngine.ts` (`syncWithD1`) | `GET` | `/api/purchase-orders` | `index.ts:1373` | Firebase Bearer + HMAC | Faculty / Admin | `200 { items, next_cursor, has_more }` | MATCHED |
| 33 | `mockEngine.ts` (`addPurchaseOrder`) | `POST` | `/api/purchase-orders` | `index.ts:1435` | Firebase Bearer + HMAC | Faculty / Admin | `201` created PO + stock entry | MATCHED |
| 34 | `mockEngine.ts` (`updatePurchaseOrder`) | `PUT` | `/api/purchase-orders/:id` | `routes_workflows.ts:1948` | Firebase Bearer + HMAC | Faculty / Admin | `200` updated PO | MATCHED |
| 35 | `mockEngine.ts` (`deletePurchaseOrder`) | `DELETE` | `/api/purchase-orders/:id` | `routes_workflows.ts:2035` | Firebase Bearer + HMAC | Faculty / Admin | `200 { deleted: true }` | MATCHED |
| 36 | `StockEntryHistory.tsx` | `GET` | `/api/stock-entries` | `stock_entries.ts:529` | Firebase Bearer + HMAC | Faculty / Admin | `200 { items, next_cursor, has_more }` | MATCHED |
| 37 | `StockEntryHistory.tsx` | `GET` | `/api/stock-entries/:id` | `stock_entries.ts:640` | Firebase Bearer + HMAC | Faculty / Admin | `200` grouped entry details | MATCHED |
| 38 | `mockEngine.ts` (`syncWithD1`) | `GET` | `/api/notifications` | `index.ts:1639` | Firebase Bearer + HMAC | Authenticated (own) | `200 { items, unread_count, next_cursor }` | MATCHED |
| 39 | `mockEngine.ts` (`markNotificationRead`) | `POST` | `/api/notifications/:id/read` | `routes_workflows.ts:2585` | Firebase Bearer + HMAC | Authenticated (own) | `200 { id, is_read: true }` | MATCHED |
| 40 | `mockEngine.ts` (`markAllNotificationsRead`) | `POST` | `/api/notifications/read-all` | `routes_workflows.ts:2580` | Firebase Bearer + HMAC | Authenticated (own) | `200 { updated }` | MATCHED |
| 41 | `pushNotifications.ts` | `GET` | `/api/notifications/vapid-public-key` | `index.ts:1558` | Firebase Bearer + HMAC | Authenticated | `200 { publicKey }` | MATCHED |
| 42 | `pushNotifications.ts` | `GET`/`PUT` | `/api/notifications/preferences` | `index.ts:1571,1576` | Firebase Bearer + HMAC | Authenticated | `200` preferences object | MATCHED |
| 43 | `pushNotifications.ts` | `POST` | `/api/notifications/push-subscribe` | `index.ts:1599` | Firebase Bearer + HMAC | Authenticated | `200 { subscribed: true }` | MATCHED |
| 44 | `pushNotifications.ts` | `POST` | `/api/notifications/push-unsubscribe` | `index.ts:1627` | Firebase Bearer + HMAC | Authenticated | `200 { unsubscribed: true }` | MATCHED |
| 45 | `mockEngine.ts` (`syncWithD1`, `addLog`) | `GET`/`POST` | `/api/activity-logs` | `index.ts:1727`, `routes_workflows.ts:2566` | Firebase Bearer + HMAC | Faculty / Admin | `200`/`201` activity logs | MATCHED |
| 46 | `SystemSettings.tsx` | `GET`/`PUT` | `/api/system-settings` | `routes_workflows.ts:2068,2092` | Firebase Bearer + HMAC | GET: Faculty/Admin, PUT: Admin | `200` lab settings | MATCHED |
| 47 | `AcademicSettingsPanels.tsx`, `UserManagement.tsx` | `GET`/`POST`/`PUT`/`DELETE` | `/api/departments`, `/api/departments/:id` | `routes_workflows.ts:2120-2215` | Firebase Bearer + HMAC | Faculty / Admin | `200`/`201` department CRUD | MATCHED |
| 48 | `AcademicSettingsPanels.tsx` | `GET`/`POST`/`PUT`/`DELETE` | `/api/academic-years`, `/api/academic-years/:id` | `routes_workflows.ts:2239-2330` | Firebase Bearer + HMAC | Faculty / Admin | `200`/`201` academic year CRUD | MATCHED |
| 49 | `AcademicSettingsPanels.tsx`, `UserManagement.tsx` | `GET`/`POST`/`PUT`/`DELETE` | `/api/batches`, `/api/batches/:id`, `/api/batches/:id/details` | `routes_workflows.ts:2354-2549` | Firebase Bearer + HMAC | Faculty / Admin | `200`/`201` batch CRUD & details | MATCHED |
| 50 | `reportService.ts` | `GET` | `/api/admin/reports/preview-pdf` | `routes_workflows.ts:2592` | Firebase Bearer + HMAC | Faculty / Admin | `200 application/pdf` | MATCHED |
| 51 | `reportService.ts` | `GET` | `/api/admin/reports/download-csv` | `routes_workflows.ts:2618` | Firebase Bearer + HMAC | Faculty / Admin | `200 text/csv` | MATCHED |
| 52 | `reportService.ts` | `GET` | `/api/admin/reports/download-sql` | `routes_workflows.ts:2639` | Firebase Bearer + HMAC | Faculty / Admin | `200 application/sql` | MATCHED |
| 53 | `reportService.ts`, `brevoService.ts` | `POST` | `/api/admin/reports/email-pdf` | `routes_workflows.ts:2668` | Firebase Bearer + HMAC | Faculty / Admin | `200` email status | MATCHED |
| 54 | `ComponentImport.tsx` | `POST` | `/api/imports/components/analyze`, `/verify`, `/commit` | `routes_workflows.ts:2738,2811` | Firebase Bearer + HMAC | Faculty / Admin | `200` import preview/commit | MATCHED |
| 55 | `PurchaseBillImport.tsx` | `POST` | `/api/imports/purchase/ocr`, `/verify`, `/confirm` | `routes_workflows.ts:2877,2882` | Firebase Bearer + HMAC | Faculty / Admin | `200` OCR/purchase import | MATCHED |

---

## 3. Additional Backend-Only Routes (Cron, Storage, Profile Recovery)

- `GET /api/cron/check-reminders` (`index.ts:369`, `CRON_SECRET`)
- `GET /api/cron/process-account-deletions` (`index.ts:369`, `CRON_SECRET`)
- `POST /api/storage/upload` & `GET /api/storage/files/:key` (`index.ts:164,435`)
- `POST /api/profiles/:id/retry-sync` (`routes_workflows.ts:1025`, Admin)
- `GET /api/account-deletions`, `POST /api/account-deletions/:id/retry`, `POST /api/account-deletions/process-pending` (`routes_workflows.ts:1291-1329`, Admin)
- `GET /api/notifications/push-subscriptions` (`index.ts:1582`, Authenticated)
- `GET /api/admin/components/import/template`, `POST /api/admin/components/import/preview`, `POST /api/admin/components/import/confirm` (`routes_workflows.ts:2730-2811`, Faculty/Admin)
