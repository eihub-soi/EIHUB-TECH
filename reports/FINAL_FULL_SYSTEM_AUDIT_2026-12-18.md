# EI HUB TECH — COMPLETE SYSTEM AUDIT REPORT

**Date:** 2026-12-18  
**Project Directory:** `D:\EI HUB TECH`  
**Production URL:** `https://testcase-ei.vercel.app/`  
**Production Worker:** `https://eihub-track-a-worker-production.eihubsoi.workers.dev`  
**Audit Mode:** Strictly Read-Only (No production changes, no deployments, no source modifications, no synthetic users created)

---

## 1. Executive Summary

A complete read-only technical audit was conducted across the frontend (`frontend/src`), Cloudflare Worker backend (`workers/track-a/src`), Vercel Edge Middleware (`middleware.ts`, `vercel.json`), Cloudflare infrastructure (Worker, D1 `ei-hub-soi`, KV `eihub-track-a-files-prod`), DNS/TLS (`testcase-ei.vercel.app`), Firebase Auth/Firestore rules (`ei-hub-9a4a2`), and local build/test suites.

### Overall Health
- **Production Availability & Edge Security:** `PASS` — `https://testcase-ei.vercel.app/` serves the compiled SPA (`HTTP 200`), enforces HTTP-to-HTTPS (`308 Permanent Redirect`), presents a valid TLS 1.3 certificate (`*.vercel.app`, Google Trust Services WR1), and proxies `/api/*` via Vercel Edge Middleware (`middleware.ts`) with HMAC-SHA256 tenant host signing (`x-tenant-host*`). Direct Worker access without HMAC headers fails closed with `403 Forbidden`.
- **Frontend Build & TypeScript:** `PASS` — `tsc --noEmit` (`EXIT=0`), `npm test` (4/4 suites `EXIT=0`), and `npm run build` (`EXIT=0`, Vite PWA build) all pass. Production bundle `index-B1SDv-4y.js` matches the local build and contains zero references to the obsolete `onrender.com` backend.
- **Worker TypeScript & Unit/Compatibility Tests:** `PASS` (14/14 standalone suites `EXIT=0`, `tsc --noEmit` `EXIT=0`). **1 integration runner** (`run_track_a_worker_tests.mjs`) is `NOT TESTED` because `TEST_RSA_PRIV_PEM` is not set in the shell.
- **Key Confirmed Defects (`FAIL` / `WARNING`):**
  1. **Faculty Purchase Orders Role & Data-Sync Mismatch (`FAIL`):** Faculty can navigate to `/faculty/purchases`, but `mockEngine.syncWithD1()` (`frontend/src/services/mockEngine.ts:175`) only fetches `/api/purchase-orders` for `admin`/`super_admin`, and Worker `GET/POST/PUT/DELETE /api/purchase-orders` (`workers/track-a/src/index.ts:871,877`, `routes_workflows.ts:1397,1446`) require `isAdmin`—yet `/api/purchases/import/confirm` (`routes_workflows.ts:2032`) allows `isFacultyOrAdmin`.
  2. **Authenticated Users Dropped on Login Page (`FAIL`):** `LoginPage.tsx:39-41` does not redirect already-signed-in users, and `Navbar.tsx:81-85` logo button + `AppRoutes.tsx:203` catch-all `*` navigate authenticated users to `/`.
  3. **Production Cron Triggers Missing (`FAIL`):** `workers/track-a/wrangler.production.jsonc` omits `triggers.crons` (present in `wrangler.jsonc:28-33`), and `wrangler triggers deploy --dry-run` confirms no cron schedules are configured in production.
  4. **D1 Migration Tracking Desync (`WARNING`):** `wrangler d1 migrations list ei-hub-soi --remote` reports all 9 migrations (`0001`–`0008`) as unapplied because `d1_migrations` has `0` rows, whereas `schema_migrations` has 8 legacy entries (`001`–`008`).
  5. **Local Dev Config Stale (`WARNING`):** `frontend/.env` still sets `VITE_API_BASE_URL=https://eihub-tech.onrender.com` and `frontend/vite.config.ts:174` proxies `/api` to `http://127.0.0.1:8000` (deleted FastAPI backend).
  6. **Missing Duplicate-Submit Locks & Dead Code (`WARNING`):** `PlatformDashboard.tsx`, `TenantWebsiteManager.tsx`, `PurchaseOrders.tsx`, `ReportsAnalytics.tsx`, and `StudentNotifications.tsx` have buttons missing `disabled={isSubmitting}` locks; 7 pages contain unreachable dead handlers/modals.

---

## 2. All Pages Inventory (Phase 1)

| # | Page Name | Source File | Frontend Route(s) | Role Allowed | API Dependencies | Test Result | Errors / Notes Found |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `LoginPage` | `frontend/src/pages/LoginPage.tsx` | `/` | Public | `GET /api/public/academic-options`, `POST /api/auth/otp`, `POST /api/auth/otp/verify`, `POST /api/profiles/sync`, Firebase Auth | `WARNING` | No redirect if already authenticated (`:39-41`); dead `handleGoogleSignIn` (`:207-227`); `regRollNumber` required (`:911`) omitted from `isRegFormInvalid` (`:99-109`). |
| 2 | `ForgotPasswordPage` | `frontend/src/pages/ForgotPasswordPage.tsx` | `/forgot-password` | Public | `POST /api/auth/reset-link` | `PASS` | Loading/sent/error states handled. |
| 3 | `ResetPasswordPage` | `frontend/src/pages/ResetPasswordPage.tsx` | `/reset-password` | Public (`?oobCode=`) | Firebase `verifyPasswordResetCode`, `confirmPasswordReset` | `PASS` | Validates reset code and handles expiry/errors. |
| 4 | `VerifyReceipt` | `frontend/src/pages/VerifyReceipt.tsx` | `/verify-receipt/:requestCode` | Public | `GET /api/requests/verify/:requestCode` | `WARNING` | `renderStatusBadge` (`:137-174`) maps `partially-returned`, `return-pending`, `return-requested`, `overdue` to `"Unknown"`. |
| 5 | `PublicWebsitePage` | `frontend/src/pages/PublicWebsitePage.tsx` | `/site`, `/website` | Public (Admin for `?preview=1`) | `GET /api/public/website`, `GET /api/tenant-admin/website/preview` | `PASS` | Live `/api/public/website` returns `200 OK`. |
| 6 | `StudentDashboard` | `frontend/src/pages/student/StudentDashboard.tsx` | `/student/dashboard` | `student` | `syncWithD1(false)` (`/api/profiles`, `/api/components`, `/api/requests`, `/api/notifications`) | `WARNING` | Dead `handleDownloadLatestReceipt` (`:138-153`). |
| 7 | `BrowseComponents` | `frontend/src/pages/student/BrowseComponents.tsx` | `/student/browse` | `student` | `syncWithD1(true)` (`/api/components`) | `WARNING` | Dead modal checkout state/handler (`:59-149`). |
| 8 | `CartPage` | `frontend/src/pages/student/CartPage.tsx` | `/student/cart` | `student` | `syncWithD1(true)`, `POST /api/requests/submit` | `PASS` | `isSubmitting` lock and empty state verified. |
| 9 | `MyRequests` | `frontend/src/pages/student/MyRequests.tsx` | `/student/requests`, `/student/history` | `student` | `syncWithD1(true)`, `GET /api/requests/:id` | `WARNING` | Dead `selectedReq` modal (`:114, :358-566`); duplicate `/student/history` route. |
| 10 | `ReturnPortal` | `frontend/src/pages/student/ReturnPortal.tsx` | `/student/return` | `student` | `syncWithD1(true)`, `POST /api/requests/:id/return-request` | `PASS` | `isSubmitting` lock and empty state verified. |
| 11 | `StudentNotifications` | `frontend/src/pages/student/StudentNotifications.tsx` | `/student/notifications` | `student` | `syncWithD1(true)`, `PUT /api/notifications/:id/read`, `PUT /api/notifications/read-all` | `WARNING` | Mark-read buttons (`:107-112, :165-170`) lack `disabled` loading lock. |
| 12 | `StudentProfile` | `frontend/src/pages/student/StudentProfile.tsx` | `/student/profile`, `/faculty/profile`, `/admin/profile` | `student`, `faculty`, `admin` | `useAuth().user` | `PASS` | Read-only institutional profile view. |
| 13 | `FacultyDashboard` | `frontend/src/pages/faculty/FacultyDashboard.tsx` | `/faculty/dashboard` | `faculty` | `syncWithD1(false)`, `ReturnRequestsPanel` | `WARNING` | Dead `handleApprove`/`handleReject`/`ConfirmDialog` (`:161-195, :444-464`). |
| 14 | `PendingRequests` | `frontend/src/pages/faculty/PendingRequests.tsx` | `/faculty/pending-requests`, `/admin/pending-requests`, `/admin/requests` | `faculty`, `admin` | `syncWithD1(true)`, `POST /api/requests/:id/approve`, `POST /api/requests/:id/reject`, `GET /api/requests/:id` | `PASS` | `isProcessing` lock and empty state verified. |
| 15 | `ReturnApprovals` | `frontend/src/pages/faculty/ReturnApprovals.tsx` | `/faculty/return-approvals`, `/admin/return-approvals` | `faculty`, `admin` | `ReturnRequestsPanel` (`/api/return-requests`, `/api/requests/:id/return-*`, `/api/return-requests/:id/*`) | `PASS` | Loading/error/submit locks handled in `ReturnRequestsPanel`. |
| 16 | `ApprovalHistory` | `frontend/src/pages/faculty/ApprovalHistory.tsx` | `/faculty/approval-history`, `/admin/approval-history` | `faculty`, `admin` | `syncWithD1(true)`, `GET /api/requests/:id` | `WARNING` | Dead `selectedReq` modal (`:159, :451-690`). |
| 17 | `InventoryManagement` | `frontend/src/pages/faculty/InventoryManagement.tsx` | `/faculty/inventory`, `/admin/inventory` | `faculty`, `admin` | `syncWithD1(true)`, `POST /api/components`, `PUT /api/components/:id`, `DELETE /api/components/:id` | `WARNING` | Dead `showImportModal` (`:46, :575-584`). |
| 18 | `PurchaseOrders` | `frontend/src/pages/faculty/PurchaseOrders.tsx` | `/faculty/purchases`, `/admin/purchases` | `faculty`, `admin` | `syncWithD1(true)`, `GET/POST/PUT/DELETE /api/purchase-orders` | `FAIL` | Faculty denied `/api/purchase-orders` (`403`) and omitted in `mockEngine.ts:175`; submit buttons (`:551, :845`) lack `disabled={isSubmittingPO}`. |
| 19 | `AdminDashboard` | `frontend/src/pages/admin/AdminDashboard.tsx` | `/admin/dashboard` | `admin` | `GET /api/admin/system-overview`, `syncWithD1(false)`, `ReturnRequestsPanel` | `PASS` | Loading/retry/empty chart states handled. |
| 20 | `UserManagement` | `frontend/src/pages/admin/UserManagement.tsx` | `/admin/users` | `admin` | `GET /api/departments?active_only=true`, `GET /api/admin/profiles`, `PUT /api/profiles/:id`, `POST /api/profiles/sync`, `POST /api/auth/reset-link`, `DELETE /api/profiles/:id`, Firebase Auth | `PASS` | Loading, retry, pagination, and locks verified. |
| 21 | `ReportsAnalytics` | `frontend/src/pages/admin/ReportsAnalytics.tsx` | `/faculty/reports`, `/admin/reports` | `faculty`, `admin` | `GET /api/admin/reports/{preview-pdf,download-csv,download-sql}`, `syncWithD1(true)` | `WARNING` | Download buttons (`:440-457`) lack loading/disabled state during blob fetch. |
| 22 | `EmailSendingPage` | `frontend/src/pages/admin/EmailSendingPage.tsx` | `/faculty/reports/email`, `/admin/reports/email` | `faculty`, `admin` | `GET /api/admin/reports/preview-pdf`, `POST /api/admin/reports/email-pdf` | `PASS` | Note: Production Worker has `DISABLE_EMAIL_SENDING="true"`. |
| 23 | `SystemSettings` | `frontend/src/pages/admin/SystemSettings.tsx` | `/faculty/settings`, `/admin/settings` | `faculty`, `admin` | `GET/PUT /api/system-settings`, `AcademicSettingsPanels` (`/api/departments`, `/api/academic-years`) | `PASS` | Save button disabled for non-admin (`!isAdmin`, `:214`). |
| 24 | `ImportManager` | `frontend/src/pages/admin/ImportManager.tsx` | `/faculty/imports`, `/admin/imports` | `faculty`, `admin` | `ComponentImport`, `PurchaseBillImport` | `WARNING` | Not linked in `Sidebar.tsx` (reachable only via Inventory/PO buttons). |
| 25 | `TenantWebsiteManager` | `frontend/src/pages/admin/TenantWebsiteManager.tsx` | `/admin/website` | `admin` | `/api/tenant-admin/*`, `/api/storage/*` | `WARNING` | Submit/action buttons (`:263, 389, 401-421, 512, 552, 584`) lack `disabled={isSubmitting}`. |
| 26 | `PlatformDashboard` | `frontend/src/pages/platform/PlatformDashboard.tsx` | `/platform/dashboard` | `admin` + `is_platform_admin` | `/api/platform/*` | `WARNING` | Mutation buttons (`:427-458, 549, 652, 704, 734`) lack `isSubmitting` and `disabled` guards; permanent delete lacks slug match disable. |

---

## 3. All Buttons & Interactive Controls Inventory (Phase 2)

All `<button>`, `onClick`, `onSubmit`, `<form>`, `<Link>`, `navigate()`, dropdowns, tabs, modals, search inputs, pagination, and upload controls across `frontend/src/pages` and `frontend/src/components` were inspected.

### Controls with Confirmed Issues
| Control / Location | Source File & Line | Issue | Classification |
| :--- | :--- | :--- | :--- |
| Brand logo button (`navigate("/")`) | `frontend/src/components/common/Navbar.tsx:81-85` | Navigates authenticated user to `/` (`LoginPage`) instead of role dashboard | `FAIL` |
| Create PO / Edit PO submit buttons | `frontend/src/pages/faculty/PurchaseOrders.tsx:551-556, 845-850` | Missing `disabled={isSubmittingPO}` on button element | `WARNING` |
| Save Settings / Save Website / Create Role / Publish / Delete File / Export | `frontend/src/pages/admin/TenantWebsiteManager.tsx:263, 389, 401-421, 512, 552, 584` | Buttons omit `disabled={isSubmitting}`; status/delete/export lack `isSubmitting` state | `WARNING` |
| Create Tenant / Lifecycle Actions / Save Settings / Save Notes / Permanent Delete | `frontend/src/pages/platform/PlatformDashboard.tsx:427-458, 549, 652, 704, 734` | No `isSubmitting` or `disabled` duplicate-submit protection; permanent delete not disabled on slug mismatch | `WARNING` |
| Download PDF / CSV / SQL buttons | `frontend/src/pages/admin/ReportsAnalytics.tsx:440-457` | No loading/disabled state during blob fetch | `WARNING` |
| Mark as read / Mark all as read | `frontend/src/pages/student/StudentNotifications.tsx:107-112, 165-170` | No `isUpdating` disabled guard against rapid double-clicks | `WARNING` |
| Download CSV Template button | `frontend/src/components/admin/CSVImportModal.tsx:159` | No loading state during template fetch | `WARNING` |
| `handleGoogleSignIn` | `frontend/src/pages/LoginPage.tsx:207-227` | Dead handler — no Google Sign-In button in JSX | `WARNING` |
| `handleDownloadLatestReceipt` | `frontend/src/pages/student/StudentDashboard.tsx:138-153` | Dead handler — never wired to UI | `WARNING` |
| `handleConfirmCartRequest` & modal state | `frontend/src/pages/student/BrowseComponents.tsx:59-149` | Dead modal checkout code | `WARNING` |
| `selectedReq` detail modal | `frontend/src/pages/student/MyRequests.tsx:114, 358-566` | Dead modal — `View` opens `detailReq` (`RequestDetailsModal`) | `WARNING` |
| `handleApprove` / `handleReject` / `ConfirmDialog` | `frontend/src/pages/faculty/FacultyDashboard.tsx:161-195, 444-464` | Dead handlers/modal — no pending table rendered | `WARNING` |
| `selectedReq` detail modal | `frontend/src/pages/faculty/ApprovalHistory.tsx:159, 451-690` | Dead modal — `View` opens `detailReq` | `WARNING` |
| `showImportModal` / `<CSVImportModal>` | `frontend/src/pages/faculty/InventoryManagement.tsx:46, 575-584` | Dead modal — "Import CSV" navigates to `/*/imports` | `WARNING` |

### Verified Properly Guarded Controls (`PASS`)
- Auth & Public: `LoginPage` (`isLoading`, OTP timer), `ForgotPasswordPage` (`isLoading`), `ResetPasswordPage` (`isResetting`), `VerifyReceipt` (`downloading`).
- Student: `CartPage` (`isSubmitting`), `ReturnPortal` (`isSubmitting`).
- Faculty/Admin: `PendingRequests` (`isProcessing`), `ReturnRequestsPanel` (`isSubmitting`, `isRefreshing`), `RequestDetailsModal` (`isSubmitting`), `ConfirmDialog` (`isSubmitting`), `InventoryManagement` (`isSavingComp`, `deletingCompId`, `isRestocking`), `UserManagement` (`isSaving`, `isResettingPassword`, `deletingUserId`), `SystemSettings` (`isSaving`, `!isAdmin`), `AcademicSettingsPanels` (`addingDept`, `savingDeptId`, `addingYear`, `savingYearId`), `EmailSendingPage` (`isSending || preparingFiles`), `ComponentImport` (`isAnalyzing`, `isVerifying`, `isCommitting`), `PurchaseBillImport` (`isVerifying`, `isConfirming`).

---

## 4. All Frontend Routes Inventory (Phase 3)

Source: `frontend/src/routes/AppRoutes.tsx` & `frontend/src/components/routes/ProtectedRoute.tsx`

| Route Path | Component | Guard / Allowed Roles | Deep-Link / Refresh (`curl`) | Status | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `/` | `LoginPage` | Public | `200 text/html` | `WARNING` | Does not redirect authenticated users to dashboard (`LoginPage.tsx:39-41`). |
| `/forgot-password` | `ForgotPasswordPage` | Public | `200 text/html` | `PASS` | — |
| `/reset-password` | `ResetPasswordPage` | Public | `200 text/html` | `PASS` | — |
| `/verify-receipt/:requestCode` | `VerifyReceipt` | Public | `200 text/html` | `PASS` | — |
| `/site`, `/website` | `PublicWebsitePage` | Public | `200 text/html` | `PASS` | Duplicate alias routes. |
| `/student/dashboard` | `StudentDashboard` | `student` | `200 text/html` | `PASS` | — |
| `/student/browse` | `BrowseComponents` | `student` | `200 text/html` | `PASS` | — |
| `/student/cart` | `CartPage` | `student` | `200 text/html` | `PASS` | — |
| `/student/requests` | `MyRequests` | `student` | `200 text/html` | `PASS` | — |
| `/student/history` | `MyRequests` | `student` | `200 text/html` | `WARNING` | Duplicate of `/student/requests`. |
| `/student/return` | `ReturnPortal` | `student` | `200 text/html` | `PASS` | — |
| `/student/notifications` | `StudentNotifications` | `student` | `200 text/html` | `PASS` | — |
| `/student/profile` | `StudentProfile` | `student` | `200 text/html` | `PASS` | — |
| `/faculty/dashboard` | `FacultyDashboard` | `faculty` | `200 text/html` | `PASS` | — |
| `/faculty/pending-requests` | `PendingRequests` | `faculty` | `200 text/html` | `PASS` | — |
| `/faculty/return-approvals` | `ReturnApprovals` | `faculty` | `200 text/html` | `PASS` | — |
| `/faculty/approval-history` | `ApprovalHistory` | `faculty` | `200 text/html` | `PASS` | — |
| `/faculty/inventory` | `InventoryManagement` | `faculty` | `200 text/html` | `PASS` | — |
| `/faculty/purchases` | `PurchaseOrders` | `faculty` | `200 text/html` | `FAIL` | Backend `/api/purchase-orders` rejects `faculty` with `403`. |
| `/faculty/reports` | `ReportsAnalytics` | `faculty` | `200 text/html` | `PASS` | — |
| `/faculty/reports/email` | `EmailSendingPage` | `faculty` | `200 text/html` | `PASS` | — |
| `/faculty/imports` | `ImportManager` | `faculty` | `200 text/html` | `PASS` | — |
| `/faculty/settings` | `SystemSettings` | `faculty` | `200 text/html` | `PASS` | — |
| `/faculty/profile` | `StudentProfile` | `faculty` | `200 text/html` | `PASS` | — |
| `/admin/dashboard` | `AdminDashboard` | `admin` | `200 text/html` | `PASS` | — |
| `/admin/users` | `UserManagement` | `admin` | `200 text/html` | `PASS` | — |
| `/admin/pending-requests`, `/admin/requests` | `PendingRequests` | `admin` | `200 text/html` | `WARNING` | Duplicate alias routes. |
| `/admin/return-approvals` | `ReturnApprovals` | `admin` | `200 text/html` | `PASS` | — |
| `/admin/approval-history` | `ApprovalHistory` | `admin` | `200 text/html` | `PASS` | — |
| `/admin/inventory` | `InventoryManagement` | `admin` | `200 text/html` | `PASS` | — |
| `/admin/purchases` | `PurchaseOrders` | `admin` | `200 text/html` | `PASS` | — |
| `/admin/reports` | `ReportsAnalytics` | `admin` | `200 text/html` | `PASS` | — |
| `/admin/reports/email` | `EmailSendingPage` | `admin` | `200 text/html` | `PASS` | — |
| `/admin/settings` | `SystemSettings` | `admin` | `200 text/html` | `PASS` | — |
| `/admin/website` | `TenantWebsiteManager` | `admin` | `200 text/html` | `PASS` | — |
| `/admin/imports` | `ImportManager` | `admin` | `200 text/html` | `PASS` | — |
| `/admin/profile` | `StudentProfile` | `admin` | `200 text/html` | `PASS` | — |
| `/platform/dashboard` | `PlatformDashboard` | `admin` + `is_platform_admin` | `200 text/html` | `PASS` | — |
| `*` (404 fallback) | `<Navigate to="/" replace />` | Any | `200 text/html` | `WARNING` | Silently redirects unknown URLs to `/` (LoginPage) instead of a 404 page or role dashboard. |

---

## 5. Backend API Routes Inventory (Phase 4)

All routes in `workers/track-a/src/index.ts`, `routes_workflows.ts`, and `routes_platform_and_tenant.ts` require valid Edge HMAC headers (`x-tenant-host*`, except `OPTIONS`) and enforce server-side tenant resolution (`resolveTenantByHost`).

| Method | Path | Source & Line | Auth | Role | Tenant Isolation | Tables / KV | Pagination | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `OPTIONS` | `*` | `index.ts:125` | Public | Any | CORS allowlist | — | — | `PASS` |
| `GET` | `/api/health` | `index.ts:163` | Public (HMAC) | Any | `resolveTenantByHost` | `edge_nonces`, `tenants`, `tenant_domains` | — | `PASS` (Live `200`) |
| `GET` | `/api/public/tenant-config` | `index.ts:178` | Public (HMAC) | Any | `tdb` | `tenant_settings` | — | `PASS` (Live `200`) |
| `GET` | `/api/public/website` | `index.ts:186` | Public (HMAC) | Any | `tdb` | `tenant_websites` | — | `PASS` (Live `200`) |
| `GET` | `/api/public/academic-options` | `index.ts:195` | Public (HMAC) | Any | `tdb` | `departments`, `academic_years` | None | `PASS` (Live `200`) |
| `GET` | `/api/requests/verify/:code` | `index.ts:220` | Public (HMAC) | Any | `tdb` | `requests` | — | `PASS` |
| `GET` | `/api/storage/public/:fid` | `index.ts:230` | Public (HMAC) | Any | `tdb` + KV prefix | `tenant_websites`, `tenant_files`, `FILES_KV` | — | `PASS` |
| `POST` | `/api/auth/reset-link` | `routes_workflows.ts:252` | Public (HMAC) | Any | `tdb` | `profiles`, `email_logs` | — | `PASS` |
| `POST` | `/api/auth/otp` | `routes_workflows.ts:307` | Public (HMAC) | Any | Manual `tenantId` (bypasses `tdb`) | `tenant_settings`, `otp_verifications`, `email_logs` | — | `WARNING` |
| `POST` | `/api/auth/otp/verify` | `routes_workflows.ts:386` | Public (HMAC) | Any | `tdb` | `otp_verifications` | — | `PASS` |
| `ANY` | `/api/cron/check-reminders` | `index.ts:283` | `CRON_SECRET` | Cron | Global | — (no-op) | — | `WARNING` (No method check) |
| `ANY` | `/api/cron/process-account-deletions` | `index.ts:283` | `CRON_SECRET` | Cron | Global | `account_deletion_jobs` | Batch 20 | `WARNING` (No method check) |
| `GET` | `/api/auth/me` | `index.ts:325` | JWT | All | `tdb` | `profiles` / `platform_admins` | — | `PASS` |
| `GET` | `/api/profiles` | `index.ts:331` | JWT | All (self) | `tdb` | `profiles` | — | `PASS` |
| `GET` | `/api/profiles/:id` | `index.ts:363` | JWT | Self / Fac / Adm | `tdb` | `profiles` | — | `PASS` |
| `GET` | `/api/admin/profiles` | `routes_workflows.ts:585` | JWT | Admin | `tdb` | `profiles` | Keyset + offset (max 500) | `PASS` |
| `POST` | `/api/profiles/sync` | `routes_workflows.ts:755` | JWT (`allowUnprovisionedSync`) | All (self) / Adm | Manual `tenantId` (bypasses `tdb`) | `profiles`, `departments`, `academic_years` | — | `WARNING` (Trusts `body.email` on create) |
| `POST` | `/api/profiles/:id/retry-sync` | `routes_workflows.ts:900` | JWT | Admin | `tdb` | `profiles` | — | `PASS` |
| `PUT` | `/api/profiles/:id` | `routes_workflows.ts:920` | JWT | Self / Admin | `tdb` | `profiles`, `departments`, `academic_years` | — | `PASS` |
| `DELETE` | `/api/profiles/:id` | `routes_workflows.ts:1051` | JWT | Admin | Manual `tenantId` (bypasses `tdb`) | `profiles`, `requests`, `return_requests`, `audit_logs`, `purchase_orders`, `account_deletion_jobs` | — | `WARNING` |
| `GET` | `/api/account-deletions` | `routes_workflows.ts:1113` | JWT | Admin | `tdb` | `account_deletion_jobs` | `LIMIT 50` | `PASS` |
| `POST` | `/api/account-deletions/:opId/retry` | `routes_workflows.ts:1119` | JWT | Admin | `tdb` | `account_deletion_jobs` | — | `PASS` |
| `POST` | `/api/account-deletions/process-pending` | `routes_workflows.ts:1126` | JWT | Admin | `tdb` | `account_deletion_jobs` | Batch 20 | `PASS` |
| `GET` | `/api/components` | `index.ts:426` | JWT | All | `tdb` | `components` | **None** | `WARNING` (Unbounded) |
| `POST` | `/api/components` | `index.ts:440` | JWT | Fac / Admin | `tdb` | `components`, `audit_logs` | — | `PASS` |
| `PUT` | `/api/components/:id` | `index.ts:499` | JWT | Fac / Admin | `tdb` | `components`, `audit_logs` | — | `PASS` |
| `DELETE` | `/api/components/:id` | `index.ts:582` | JWT | Fac / Admin | `tdb` | `components`, `requests`, `request_items`, `return_request_items`, `purchase_orders`, `audit_logs` | — | `PASS` |
| `GET` | `/api/requests` | `index.ts:627` | JWT | Stu (own) / Fac / Adm | `tdb` | `requests`, `request_items`, `return_requests`, `return_request_items`, `profiles`, `components` | Signed cursor (200/500) | `PASS` |
| `POST` | `/api/requests/submit` | `index.ts:677` | JWT | All | Manual `tenantId` (bypasses `tdb`) | `components`, `requests`, `request_items`, `audit_logs` | — | `WARNING` |
| `POST` | `/api/requests/:id/approve` | `index.ts:742` | JWT | Fac / Admin | Manual `tenantId` (bypasses `tdb`) | `requests`, `request_items`, `components`, `audit_logs` | — | `WARNING` |
| `POST` | `/api/requests/:id/reject` | `index.ts:835` | JWT | Fac / Admin | `tdb` | `requests`, `request_items`, `audit_logs` | — | `PASS` |
| `GET` | `/api/requests/:id` | `index.ts:859` | JWT | Stu (own) / Fac / Adm | `tdb` | Same as `GET /api/requests` | — | `PASS` |
| `GET` | `/api/return-requests` | `routes_workflows.ts:1133` | JWT | Stu (own) / Fac / Adm | `tdb` | `return_requests` | Signed cursor (200/500) | `PASS` |
| `POST` | `/api/return-requests/:id/approve` | `routes_workflows.ts:1233` | JWT | Fac / Admin | `tdb` | `return_requests`, `return_request_items`, `request_items`, `components`, `requests` | — | `WARNING` (Sequential loop) |
| `POST` | `/api/return-requests/:id/reject` | `routes_workflows.ts:1243` | JWT | Fac / Admin | `tdb` | `return_requests` | — | `PASS` |
| `POST` | `/api/requests/:id/return-request` | `routes_workflows.ts:1260` | JWT | Stu (own) / Fac / Adm | `tdb` | `requests`, `request_items`, `return_requests`, `return_request_items` | — | `PASS` |
| `POST` | `/api/requests/:id/return-approve` | `routes_workflows.ts:1332` | JWT | Fac / Admin | `tdb` | `requests` | — | `PASS` |
| `POST` | `/api/requests/:id/return-reject` | `routes_workflows.ts:1350` | JWT | Fac / Admin | `tdb` | `requests` | — | `PASS` |
| `POST` | `/api/requests/:id/return-process` | `routes_workflows.ts:1368` | JWT | Fac / Admin | `tdb` | `requests`, `components` | — | `PASS` |
| `GET` | `/api/purchase-orders` | `index.ts:871` | JWT | **Admin only** | `tdb` | `purchase_orders` | `LIMIT 100` | `FAIL` (Blocks Faculty UI) |
| `POST` | `/api/purchase-orders` | `index.ts:877` | JWT | **Admin only** | Manual `tenantId` (bypasses `tdb`) | `purchase_orders`, `components`, `audit_logs` | — | `FAIL` (Role mismatch) |
| `PUT` | `/api/purchase-orders/:id` | `routes_workflows.ts:1397` | JWT | **Admin only** | `tdb` | `purchase_orders`, `components` | — | `FAIL` (Role mismatch) |
| `DELETE` | `/api/purchase-orders/:id` | `routes_workflows.ts:1446` | JWT | **Admin only** | `tdb` | `purchase_orders`, `components` | — | `FAIL` (Role mismatch) |
| `GET` | `/api/notifications` | `index.ts:945` | JWT | All (own) | `tdb` | `notifications` | Signed cursor (50/500) | `PASS` |
| `POST\|PUT` | `/api/notifications/read-all` | `routes_workflows.ts:1764` | JWT | All (own) | `tdb` | `notifications` | — | `PASS` |
| `POST\|PUT` | `/api/notifications/:id/read` | `routes_workflows.ts:1769` | JWT | All (own) | `tdb` | `notifications` | — | `PASS` |
| `GET` | `/api/activity-logs` | `index.ts:989` | JWT | Admin | `tdb` | `audit_logs` | `LIMIT 100` | `PASS` |
| `POST` | `/api/activity-logs` | `routes_workflows.ts:1750` | JWT | All | `tdb` | `audit_logs` | — | `PASS` |
| `GET` | `/api/admin/system-overview` | `index.ts:996` | JWT | Admin | `tdb` | `components`, `requests`, `profiles` | — | `PASS` |
| `GET` | `/api/system-settings` | `routes_workflows.ts:1471` | JWT | Fac / Admin | `tdb` | `platform_settings` | — | `PASS` |
| `PUT` | `/api/system-settings` | `routes_workflows.ts:1494` | JWT | Admin | Manual `tenantId` (bypasses `tdb`) | `platform_settings` | — | `WARNING` |
| `GET\|POST\|PUT\|DELETE` | `/api/departments(/*)` | `routes_workflows.ts:1519-1612` | JWT | Fac / Admin | Manual `tenantId` on write | `departments`, `profiles` | None | `WARNING` (In-memory count) |
| `GET\|POST\|PUT\|DELETE` | `/api/academic-years(/*)` | `routes_workflows.ts:1636-1726` | JWT | Fac / Admin | Manual `tenantId` on write | `academic_years`, `profiles` | None | `WARNING` (In-memory count) |
| `GET` | `/api/admin/reports/{preview-pdf,download-csv,download-sql}` | `routes_workflows.ts:1776,1801,1821` | JWT | Fac / Admin | `tdb` | `components`, `requests` | `LIMIT 500` | `WARNING` (Missing CORS headers) |
| `POST` | `/api/admin/reports/email-pdf` | `routes_workflows.ts:1849` | JWT | Fac / Admin | `tdb` | `components`, `requests`, `email_logs` | `LIMIT 500` | `PASS` |
| `GET` | `/api/admin/components/import/template` | `routes_workflows.ts:1911` | JWT | Fac / Admin | — | — | — | `WARNING` (Missing CORS headers) |
| `POST` | `/api/admin/components/import/preview` (+ aliases) | `routes_workflows.ts:1919` | JWT | Fac / Admin | `tdb` | `components` | Preview 100 / CSV 5000 | `PASS` |
| `POST` | `/api/admin/components/import/confirm` (+ aliases) | `routes_workflows.ts:1992` | JWT | Fac / Admin | Manual `tenantId` | `components` | Capped 100 | `PASS` |
| `POST` | `/api/imports/purchase/ocr`, `/api/purchases/import/preview` | `routes_workflows.ts:2027` | JWT | Fac / Admin | — | — | — | `WARNING` (`501 Not Implemented`) |
| `POST` | `/api/purchases/import/confirm` (+ aliases) | `routes_workflows.ts:2032` | JWT | Fac / Admin | Manual `tenantId` | `components`, `purchase_orders` | Capped 100 | `WARNING` (Role mismatch vs `/api/purchase-orders`) |
| `GET\|POST\|DELETE` | `/api/storage/*` (5 routes) | `index.ts:1018-1107` | JWT | Owner / Adm / Fac | `tdb` + KV prefix | `tenant_files`, `tenants`, `tenant_plans`, `FILES_KV`, `audit_logs` | Cursor (100/500) | `PASS` |
| `GET\|PUT\|POST\|DELETE` | `/api/tenant-admin/*` (12 routes) | `routes_platform_and_tenant.ts:205-312` | JWT | Admin / Platform Admin | `tdb` | `components`, `requests`, `profiles`, `tenant_settings`, `tenant_websites`, `tenant_roles`, `audit_logs`, `email_logs` | `LIMIT 50` on logs | `PASS` |
| `GET\|POST\|PATCH\|DELETE` | `/api/platform/*` (12 routes) | `routes_platform_and_tenant.ts:4-203` | JWT | Platform Admin | Global | `tenants`, `tenant_domains`, `tenant_plans`, `tenant_settings`, `tenant_websites`, `platform_settings`, `platform_audit_logs`, `account_deletion_jobs`, `email_logs` | `LIMIT 100/50` | `PASS` |

---

## 6. Student, Faculty, and Admin Workflow Results (Phase 5)

Live authenticated browser workflows were **NOT TESTED** (safety rule: no synthetic users or production mutations). Code-path verification:
- **Student Workflow:** `PASS` (with minor UI warnings) — Login, registration (OTP + `POST /api/profiles/sync`), dashboard, browse, cart submission (`POST /api/requests/submit`), request tracking (`GET /api/requests`), return submission (`POST /api/requests/:id/return-request`), notifications, and profile all align between frontend and Worker.
- **Faculty Workflow:** `FAIL` on Purchase Orders — Dashboard, pending request approvals, return approvals, approval history, inventory CRUD, reports, imports, and academic settings align. However, `/faculty/purchases` (`PurchaseOrders.tsx`) is broken for Faculty because `mockEngine.ts:175` skips `/api/purchase-orders` and Worker `GET/POST/PUT/DELETE /api/purchase-orders` (`index.ts:871,877`) require `isAdmin`.
- **Admin Workflow:** `PASS` (with duplicate-submit warnings) — Dashboard, user management, component management, request/return approvals, purchase orders, imports, departments, academic years, notifications, system settings, tenant website manager, and platform dashboard all map to matching Worker endpoints.

---

## 7. Authentication & Authorization (Phase 4 & Phase 9)

- **Edge HMAC (`workers/track-a/src/tenant.ts:58-118`):** Enforces `x-tenant-host`, `x-tenant-host-ts`, `x-tenant-host-nonce`, `x-tenant-host-sig` with 30s replay window and `edge_nonces` table; rejects client `x-tenant-id`/`x-tenant-slug` with `403`.
- **Firebase JWT (`workers/track-a/src/auth.ts:138-329`):** Verifies `RS256`, `kid` against Google JWKS, `exp`, `iat`, `aud === "ei-hub-9a4a2"`, `iss === "https://securetoken.google.com/ei-hub-9a4a2"`, and revocation via `identitytoolkit.googleapis.com/v1/accounts:lookup`.
- **Gap:** `auth_time` claim is not validated (`auth.ts:166-200`).
- **Firestore Rules (`firestore.rules:1-343`):** Default-deny, official domain regex `@(kgkite\.ac\.in|kgisl\.com)$`, active profile check, immutable `role`/`is_active`/`firebase_uid`/`id`/`email` on client updates, client profile creation/deletion denied.

---

## 8. Cloudflare, DNS, Vercel & Firebase Configuration (Phases 6–9)

### Cloudflare (Phase 6)
- **Account:** `Eihubsoi@gmail.com's Account` (`8b560d649a4b30ce52bac42cba269182`).
- **Worker:** `eihub-track-a-worker-production` (`wrangler.production.jsonc`), latest deployment `25b895a0-ac87-4a13-86e1-340c86d83bdd` (`2026-12-18T12:09:05Z`), `workers.dev` enabled.
- **D1 Binding:** `DB` -> `ei-hub-soi` (`ecf93e46-708d-44ca-885f-ffc169f0fce5`), `651,264` bytes.
- **KV Binding:** `FILES_KV` -> `eihub-track-a-files-prod` (`7073212fd6c74fdbbb8d3a7b27cc0b48`), currently empty (`0` keys).
- **Vars:** `ENVIRONMENT="production"`, `FIREBASE_PROJECT_ID="ei-hub-9a4a2"`, `ALLOWED_ORIGINS="https://testcase-ei.vercel.app"`, `EDGE_REQUIRE_SIGNATURE="true"`, `DISABLE_EMAIL_SENDING="true"`, `R2_ENABLED="false"`.
- **Secrets (Names Only):** `CRON_SECRET`, `EDGE_TENANT_SIGNING_KEY`, `FIREBASE_API_KEY`, `FIREBASE_SERVICE_ACCOUNT_JSON`, `OTP_HMAC_SECRET`.
- **Findings:** `triggers.crons` missing from `wrangler.production.jsonc` (`FAIL`); no `observability` block configured (`WARNING`).

### DNS & Domain (Phase 7)
- `Resolve-DnsName testcase-ei.vercel.app`: A records `64.29.17.131`, `216.198.79.131` (Vercel anycast); authoritative NS `ns1..ns4.vercel-dns-3.com`.
- `http://testcase-ei.vercel.app/` -> `308 Permanent Redirect` to `https://testcase-ei.vercel.app/`.
- TLS 1.3 valid certificate (`CN=*.vercel.app`, `Issuer=CN=WR1, O=Google Trust Services, C=US`, valid `2026-10-31` to `2027-01-29`).

### Vercel (Phase 8)
- `vercel.json` sets `outputDirectory: "frontend/dist"`, rewrites `/api/:path*` to `eihub-track-a-worker-production.eihubsoi.workers.dev`, and SPA fallback to `/index.html`.
- `middleware.ts` intercepts `/api/:path*`, signs `x-tenant-host*` with `EDGE_TENANT_SIGNING_KEY`, strips client `x-tenant-id`/`x-tenant-slug`, enforces 4.5 MB body cap, and proxies to Worker (`200 OK` verified on `/api/health`).
- **Note:** `vercel` CLI is not installed in the local shell, so Vercel Dashboard env var names (`EDGE_TENANT_SIGNING_KEY`, `WORKER_BACKEND_URL`) were not directly listed via CLI (`NOT TESTED`), though live `/api/health` returning `200 OK` proves `EDGE_TENANT_SIGNING_KEY` is configured and matching in Vercel production.

### Firebase (Phase 9)
- `.firebaserc` default project: `ei-hub-9a4a2`.
- `frontend/.env` `VITE_FIREBASE_PROJECT_ID=ei-hub-9a4a2`, `VITE_FIREBASE_AUTH_DOMAIN=ei-hub-9a4a2.firebaseapp.com`.
- Matches Worker `FIREBASE_PROJECT_ID="ei-hub-9a4a2"` and production JS bundle (`ei-hub-9a4a2` present 3 times).

---

## 9. D1 and KV Integrity Checks (Phase 10)

### Production D1 (`ei-hub-soi`) Row Counts vs Pre-0008 Backup
| Table | Production D1 Count | `ei-hub-soi-pre-0008-backup.sql` | Notes |
| :--- | :---: | :---: | :--- |
| `tenants` | 1 | — | `tenant_kgisl_eihub` (`kgisl`, `active`) |
| `tenant_domains` | 1 | — | `testcase-ei.vercel.app` (`verified_at: 2026-12-05T06:13:33Z`) |
| `profiles` | 178 | 178 | `admin`: 4 active; `faculty`: 1 active, 1 inactive; `student`: 172 active |
| `components` | 18 | 18 | 7 with external `image_url` (Bing/Unsplash/imgto.link) |
| `requests` | 4 | 4 | 3 `returned`, 1 `return-pending` |
| `request_items` | 1 | — | 3 legacy single-item requests + 1 multi-item |
| `return_requests` | 3 | — | — |
| `purchase_orders` | 17 | 17 | — |
| `purchase_invoices` | 3 | — | — |
| `departments` | 10 | 10 | — |
| `academic_years` | 4 | 4 | — |
| `notifications` | 8 | — | — |
| `tenant_files` | 0 | — | Matches empty KV namespace (`0` keys) |
| `audit_logs` | 88 | — | — |
| `d1_migrations` | 0 | — | `WARNING`: `wrangler d1 migrations list` sees all 9 migrations as pending; `schema_migrations` has 8 legacy rows (`001`–`008`). |

---

## 10. TypeScript, Lint, Unit & Integration Tests (Phase 11)

| Check | Command | Result | Details |
| :--- | :--- | :---: | :--- |
| Frontend TypeScript | `cd frontend && npx tsc --noEmit` | `PASS` | `EXIT=0` |
| Frontend Unit Tests | `cd frontend && npm test` | `PASS` | 4/4 suites passed (`test_email_validation.js`, `test_auth_profile.mjs`, `test_api_response_compat.mjs`, `test_admin_profiles_prefetch.mjs`) |
| Frontend Prod Build | `cd frontend && npm run build` | `PASS` | `EXIT=0` (`vite build` + PWA `generateSW`, 70 precache entries) |
| Worker TypeScript | `frontend/node_modules/.bin/tsc.cmd -p workers/track-a/tsconfig.json --noEmit` | `PASS` | `EXIT=0` (`workers/track-a` lacks local `typescript` binary) |
| Worker Standalone Tests | 14 `node tests/test_*.mjs` scripts | `PASS` | 14/14 passed (`EXIT=0`) |
| Worker Miniflare Harness | `node tests/run_track_a_worker_tests.mjs` | `NOT TESTED` | Failed preflight: `TEST_RSA_PRIV_PEM required` |

---

## 11. Consolidated Findings Register (Phases 1–11)

| ID | Severity | Affected Page / Route / Component | Source File & Line | Evidence | Recommended Fix | Prod Approval Required |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `AUD-01` | **High** | Faculty Purchase Orders (`/faculty/purchases`, `/api/purchase-orders`) | `frontend/src/services/mockEngine.ts:175`; `workers/track-a/src/index.ts:871,877`; `workers/track-a/src/routes_workflows.ts:1397,1446,2032` | Faculty can access `/faculty/purchases` and `/api/purchases/import/confirm`, but `mockEngine` skips `/api/purchase-orders` and Worker PO endpoints require `isAdmin` (`403`). | Align role policy: either restrict `/faculty/purchases` and `/api/purchases/import/confirm` to `admin`, or allow `isFacultyOrAdmin` in `mockEngine` and `/api/purchase-orders`. | Yes (Worker deploy) |
| `AUD-02` | **High** | Production Worker Cron Triggers | `workers/track-a/wrangler.production.jsonc` | No `triggers.crons` block; `wrangler triggers deploy --dry-run` confirms no crons are active in production (`account_deletion_jobs` cron won't run automatically). | Add `"triggers": { "crons": ["0 9 * * *", "0 10 * * *"] }` to `wrangler.production.jsonc` if automated cron execution is desired. | Yes (Cloudflare deploy) |
| `AUD-03` | **Medium** | Login Page / Navbar Logo / 404 Catch-all | `frontend/src/pages/LoginPage.tsx:39-41`; `frontend/src/components/common/Navbar.tsx:81-85`; `frontend/src/routes/AppRoutes.tsx:203` | Authenticated users clicking the navbar logo or hitting `/` or an unknown URL are shown `LoginPage` instead of their dashboard. | Redirect authenticated users in `LoginPage` (or via a public route guard) to their role dashboard; make `Navbar` logo route to role dashboard. | Yes (Frontend deploy) |
| `AUD-04` | **Medium** | D1 Migration History Desync | `workers/track-a/migrations/`; D1 `d1_migrations` | `d1_migrations` has `0` rows; `wrangler d1 migrations list` flags all 9 migrations as unapplied despite schema already being live. | Record applied baseline migrations in `d1_migrations` during a controlled maintenance window so `wrangler d1 migrations apply` does not re-run `0001`+. | Yes (D1 write) |
| `AUD-05` | **Medium** | Duplicate-Submit UI Locks Missing | `PlatformDashboard.tsx:427-458,549,652,704,734`; `TenantWebsiteManager.tsx:263,389,401-421,512,552,584`; `PurchaseOrders.tsx:551,845`; `ReportsAnalytics.tsx:440-457`; `StudentNotifications.tsx:107,165` | Buttons lack `disabled={isSubmitting}` / loading lock, allowing rapid double-clicks. | Wire `isSubmitting` / `disabled` state to all mutation and download buttons. | Yes (Frontend deploy) |
| `AUD-06` | **Medium** | Direct `env.DB` Queries Bypassing `TenantScopedDB` | `workers/track-a/src/index.ts:721-737,786-827,933-938`; `routes_workflows.ts:345-369,470-481,860-886,1095-1109,1513,1567-1632,1680-1746,2015-2108` | Handlers call `db.prepare()`/`db.batch()` directly instead of `tdb`, bypassing `assertScopedSql` runtime checks (though `tenantId` is manually bound). | Route queries through `tdb` or add a `tdb.batch()` helper that enforces `assertScopedSql`. | Yes (Worker deploy) |
| `AUD-07` | **Medium** | Profile Sync Email Trust & Missing `auth_time` Check | `workers/track-a/src/routes_workflows.ts:859`; `workers/track-a/src/auth.ts:166-200` | `POST /api/profiles/sync` uses `body.email` on creation; `verifyFirebaseIdToken` does not inspect `auth_time`. | Enforce verified JWT `user.email` for non-admin profile sync; validate `auth_time` if present. | Yes (Worker deploy) |
| `AUD-08` | **Medium** | Local Dev Config Points to Deleted FastAPI/Render | `frontend/.env`; `frontend/vite.config.ts:174` | `VITE_API_BASE_URL=https://eihub-tech.onrender.com` and Vite proxy targets `127.0.0.1:8000`. | Update local `.env` and `vite.config.ts` proxy to local Wrangler (`http://127.0.0.1:8787`) when developing locally. | No |
| `AUD-09` | **Low** | Missing CORS Headers on Report/Template Downloads | `workers/track-a/src/routes_workflows.ts:1790,1810,1838,1913` | Raw `new Response(...)` omits `...cors` headers. | Spread `...cors` into response headers. | Yes (Worker deploy) |
| `AUD-10` | **Low** | `VerifyReceipt` Status Badge Incomplete | `frontend/src/pages/VerifyReceipt.tsx:137-174` | `partially-returned`, `return-pending`, `return-requested`, `overdue` render as `"Unknown"`. | Add badge mappings for all active request statuses. | Yes (Frontend deploy) |
| `AUD-11` | **Low** | Unbounded/Inefficient Queries & Sequential Loops | `index.ts:426` (`/api/components`); `routes_workflows.ts:1208-1218,1532-1550,1640-1658,2092-2106` | `GET /api/components` has no pagination; `departments`/`academic-years` count profiles in JS; `approvePartialReturnById` loops sequential SQL calls. | Add cursor/limit pagination, SQL `GROUP BY` counts, and `db.batch()`. | Yes (Worker deploy) |
| `AUD-12` | **Low** | Dead Code, Duplicate Routes & Stray Git File | `LoginPage.tsx:207`; `StudentDashboard.tsx:138`; `BrowseComponents.tsx:59`; `MyRequests.tsx:114`; `FacultyDashboard.tsx:161`; `ApprovalHistory.tsx:159`; `InventoryManagement.tsx:46`; `AppRoutes.tsx:135,182`; root stray file `t ...` | Unreachable modals/handlers and duplicate route aliases; stray PowerShell artifact file in repo root. | Remove dead code and stray root file; consolidate or document alias routes. | No |

---

## 12. Recommended Remediation Priority

1. **Immediate (P1 — High):** Fix `AUD-01` (Faculty Purchase Orders role/sync mismatch) and `AUD-02` (add `triggers.crons` to `wrangler.production.jsonc` if automated account-deletion cron is required).
2. **Short-Term (P2 — Medium):** Fix `AUD-03` (authenticated `/` redirect & Navbar logo target), `AUD-04` (reconcile `d1_migrations` baseline), `AUD-05` (duplicate-submit locks), `AUD-06` (`tdb` batch enforcement), `AUD-07` (`profiles/sync` email & `auth_time`), and `AUD-08` (local dev `.env` / `vite.config.ts`).
3. **Cleanup & Hardening (P3 — Low):** Fix `AUD-09` through `AUD-12` (CORS on downloads, `VerifyReceipt` badges, SQL `GROUP BY` / `db.batch()`, dead code cleanup).

---

## 13. Final Audit Summary Metrics

- **Total Pages Discovered & Audited:** 26
- **Total Interactive Controls Discovered & Audited:** All forms, buttons, links, tabs, modals, and uploads across 26 pages & shared components (14 control groups flagged for missing locks or dead code; all remaining core workflows verified guarded)
- **Total Frontend Routes Discovered & Checked:** 39 route definitions (including 3 alias pairs and `*` fallback)
- **Total Backend Routes Discovered & Checked:** 68+ route handlers across `index.ts`, `routes_workflows.ts`, and `routes_platform_and_tenant.ts`
- **Total Tests Passed & Failed:**
  - Frontend `tsc --noEmit`: `PASS`
  - Frontend `npm test`: `PASS` (4/4 suites)
  - Frontend `npm run build`: `PASS`
  - Worker `tsc --noEmit`: `PASS`
  - Worker standalone tests: `PASS` (14/14 suites)
  - Worker Miniflare integration harness (`run_track_a_worker_tests.mjs`): `NOT TESTED` (requires `TEST_RSA_PRIV_PEM`)
- **Total Issues by Severity:** 0 Critical, 2 High, 6 Medium, 4 Low (12 total findings)
- **Production Infrastructure Status:** Healthy (`https://testcase-ei.vercel.app/` HTTP `200`, TLS 1.3 valid, `/api/health` HTTP `200`, D1 `ei-hub-soi` connected, KV `eihub-track-a-files-prod` bound, R2 disabled, HMAC edge signing enforced).
- **Overall Readiness Assessment:** **CONDITIONALLY READY** — Core student, admin, and infrastructure paths are healthy and secure in production; resolve `AUD-01` (Faculty PO role mismatch) and `AUD-02` (production cron triggers) before considering the system defect-free.
