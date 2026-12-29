# EI HUB TECH — Complete Button Performance, API Latency & Action Reliability Audit

**Baseline Commit:** `d1f9a9e545f8f4e3d4ee4b9c20f88f34135bcd45` (`main`)  
**Status:** **OPTIMIZED & LOCALLY VERIFIED** *(Not yet committed, pushed, or deployed to Vercel Production.)*

---

## 1. Interactive Control & Action Inventory Audited

Audited interactive buttons/actions across all 28 pages in `frontend/src/pages/` and shared components (`ReturnRequestsPanel.tsx`, `RequestDetailsModal.tsx`, `CommandPalette.tsx`, `Navbar.tsx`, `Sidebar.tsx`):
- **Authentication:** Sign In, Sign Out, Forgot/Reset Password, Session Restoration, Retry Auth.
- **Student Actions:** Browse/Search/Filter, Add to Cart, Submit Request (`CartPage.tsx`), Return Request (`ReturnPortal.tsx`), View History, Mark Notifications Read.
- **Faculty & Admin Approvals:** Approve, Bulk Approve, Reject (`PendingRequests.tsx`), Approve Return, Reject Return, Inspect & Complete (`ReturnRequestsPanel.tsx`).
- **Inventory & Purchases:** Add/Edit/Delete/Toggle Component (`InventoryManagement.tsx`), Stock Entry (`StockEntryHistory.tsx`), Create/Update/Receive PO (`PurchaseOrders.tsx`), Import/Verify/Confirm Purchase Bill (`ImportManager.tsx`, `PurchaseBillImport.tsx`, `ComponentImport.tsx`).
- **Admin Operations:** User Management (`UserManagement.tsx`), Department/Academic-Year/Batch settings (`SystemSettings.tsx`), Reports/PDF/Email (`ReportsAnalytics.tsx`, `EmailSendingPage.tsx`), Profile (`StudentProfile.tsx`).

---

## 2. Slow Operations & Root Causes Discovered

1. **Blocking PDF Generation on Every Borrow Request Approval (`mockEngine.ts:862-885`):**
   - `approveBorrowRequest()` synchronously ran `await generateStudentReceiptPdf(req, false)` + `doc.output("datauristring")` and attached `pdf_base64` to `POST /api/requests/:id/approve`—even though the Cloudflare Worker **never reads `pdf_base64`**. This blocked the main thread for ~500–2000ms and bloated the main `index-*.js` entry bundle (`299.94 kB` → `183.06 kB` after removal!).
2. **Missing Synchronous Re-Entry Guards on Core Submit/Approve Handlers:**
   - `PendingRequests.tsx` (`handleConfirmReject`, `handleConfirmApprovalDialog`), `CartPage.tsx` (`handleSubmitRequest`), `ReturnPortal.tsx` (`handleProcessReturn`), and `ReturnRequestsPanel.tsx` (`handleConfirmReviewAction`, `handleConfirmInspectComplete`) relied only on React state `disabled` props, allowing same-frame rapid double-clicks before React re-rendered.
3. **Duplicate Concurrent `GET` Requests & Unretried Network Drops (`api.ts`):**
   - Simultaneous component mounts calling `apiRequest("/api/...")` fired duplicate HTTP requests and duplicate Worker D1 `edge_nonces` writes.
   - Transient `TypeError` network drops on idempotent `GET`s were not retried (only `AbortError` and `502/503/504`).
   - Mutations lacked automatic `X-Idempotency-Key` headers.

---

## 3. Files Modified & Created

- [`frontend/src/utils/api.ts`](file:///d:/EI%20HUB%20TECH/frontend/src/utils/api.ts) — Added `inFlightGetRequests` deduplication (with `structuredClone` isolation), `TypeError` transient `GET` retry with jitter (`250ms + 0–150ms`), and automatic `X-Idempotency-Key` on mutations (never auto-retried).
- [`frontend/src/services/mockEngine.ts`](file:///d:/EI%20HUB%20TECH/frontend/src/services/mockEngine.ts) — Removed unused `generateStudentReceiptPdf` import and blocking `pdf_base64` generation from `approveBorrowRequest()`.
- [`frontend/src/pages/faculty/PendingRequests.tsx`](file:///d:/EI%20HUB%20TECH/frontend/src/pages/faculty/PendingRequests.tsx) — Added synchronous `isProcessing` re-entry guards to `handleConfirmReject` and `handleConfirmApprovalDialog`.
- [`frontend/src/pages/student/CartPage.tsx`](file:///d:/EI%20HUB%20TECH/frontend/src/pages/student/CartPage.tsx) — Added synchronous `isSubmitting` guard to `handleSubmitRequest`.
- [`frontend/src/pages/student/ReturnPortal.tsx`](file:///d:/EI%20HUB%20TECH/frontend/src/pages/student/ReturnPortal.tsx) — Added synchronous `isSubmitting` guard to `handleProcessReturn`.
- [`frontend/src/components/common/ReturnRequestsPanel.tsx`](file:///d:/EI%20HUB%20TECH/frontend/src/components/common/ReturnRequestsPanel.tsx) — Added synchronous `isSubmitting` guards to `handleConfirmReviewAction` and `handleConfirmInspectComplete` (in addition to `isAuthReady` + `refreshInFlightRef` from `9867dc8`).
- [`frontend/src/test_api_action_reliability.mjs`](file:///d:/EI%20HUB%20TECH/frontend/src/test_api_action_reliability.mjs) — New 7-case regression test suite.

---

## 4. Measured Impact & Test Results

- **Main Entry Bundle (`frontend/dist/assets/index-*.js`):** Reduced from **`299.94 kB` (gzip `120.83 kB`)** to **`183.06 kB` (gzip `45.94 kB`)** (**-39% raw / -62% gzip**), with `pdfGenerator` split into an on-demand `116.60 kB` chunk.
- **API & Button Action Reliability (`node frontend/src/test_api_action_reliability.mjs`):** **PASS (`7/7`)**
- **Frontend TypeScript (`tsc --noEmit`) & Production Build (`vite build`):** **PASS (`TSC=0`, `BUILD=0`, `3091` modules)**
- **Frontend Unit Suite (`src/test_*.mjs`, excluding browser/CLI):** **19/19 PASS** (`18/18` in batch + `test_api_action_reliability.mjs` `7/7` after define fix)
- **Worker Regression Suite (`workers/track-a/tests/test_*.mjs`):** **PASS (`55/55`)**

---

## 5. Remaining Limitations & Deployment Status

- **Single-D1 `edge_nonces` Write Path:** Still performs 1 D1 write per unique HTTP request (mitigated on concurrent `GET`s by `inFlightGetRequests` deduplication).
- **Bulk Approval (`PendingRequests.tsx`):** Intentionally remains sequential (`for ... await`) so stock decrements remain deterministic, but is now much faster without per-item `jsPDF` generation.
- **Deployment Status:** Changes are **local only** (not yet committed, pushed to `main`, or deployed to Vercel Production). Worker & D1 require **no** changes.
