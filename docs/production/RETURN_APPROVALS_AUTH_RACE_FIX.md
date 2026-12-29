# EI HUB TECH — Return Approvals Hard-Navigation Auth Race Fix

**Date:** `2026-12-29`  
**Affected Routes:** `/faculty/return-approvals` & `/admin/return-approvals` (shared `ReturnRequestsPanel.tsx`)  
**Status:** **FIXED AND LOCALLY VERIFIED** *(Not yet committed, pushed, or deployed.)*

---

## 1. Root Cause Analysis

On a browser hard refresh / direct URL navigation to `/faculty/return-approvals` or `/admin/return-approvals`:
1. `AuthContext.tsx` initialized `user` synchronously from `localStorage.getItem("ei_hub_active_user_profile")` (`getSavedUser()`), setting `isLoading = false` immediately while Firebase Auth (`onAuthStateChanged` / `firebaseAuth.currentUser`) was **still restoring asynchronously**.
2. `ProtectedRoute.tsx` saw `isLoading === false && user !== null` and rendered `<ReturnApprovals />` → `<ReturnRequestsPanel />` immediately.
3. `ReturnRequestsPanel.tsx` ran `useEffect(() => { void refreshFromServer(false); }, ...)` on mount, calling `mockEngine.fetchReturnRequests()`.
4. `mockEngine.fetchReturnRequests()` called `this.requireAuthSession()` synchronously, which checked `Boolean(firebaseAuth?.currentUser)`. Because `firebaseAuth.currentUser` was still `null` during initial Firebase hydration, `requireAuthSession()` threw `"Authentication required. Changes must be saved to the database."` before Firebase finished restoring.
5. Clicking **Retry** worked because Firebase Auth had finished hydrating by then.

---

## 2. Exact Fix Implemented (No Arbitrary Delays)

1. **`frontend/src/contexts/AuthContext.tsx`:**
   - Added `isAuthReady: boolean` to `AuthContextType` (starts `false` whenever `firebaseAuth` or `isD1Configured` is active; flips to `true` only once the auth listener/session initialization resolves).
2. **`frontend/src/services/mockEngine.ts`:**
   - Added `private async ensureAuthSession()`, which awaits `firebaseAuth.authStateReady()` if `firebaseAuth.currentUser` is not yet populated before enforcing `this.requireAuthSession()`.
   - Updated `fetchReturnRequests()` and `fetchRequestDetail()` to `await this.ensureAuthSession()`.
3. **`frontend/src/components/common/ReturnRequestsPanel.tsx`:**
   - Reads `{ user, isAuthReady, isLoading: isAuthLoading }` from `useAuth()`.
   - Keeps `isRefreshing = true` (loading state) and defers `refreshFromServer()` until `isAuthReady && !isAuthLoading && user`.
   - Guards `window.focus` and `useRealtimeSubscription` callbacks on `isAuthReady && !isAuthLoading && user`, and deduplicates concurrent calls via `refreshInFlightRef` so no duplicate API requests fire during auth initialization.

*(Works uniformly for both **Faculty** (`/faculty/return-approvals`) and **Admin** (`/admin/return-approvals`), both of which render `ReturnApprovals` → `ReturnRequestsPanel`.)*

---

## 3. Verification & Regression Test Results

- **New Regression Test (`frontend/src/test_return_approvals_auth_race.mjs`):** **PASS (`9/9` scenarios)** — covers Faculty hard refresh, Admin hard refresh, in-app navigation, unauthenticated access, expired session, slow Firebase initialization, genuine API network failure, Student RBAC redirect, and duplicate-request prevention.
- **Frontend Production Build (`npm run build` / `tsc && vite build` in `frontend/`):** **PASS (`FRONTEND_BUILD=0`, `3091` modules, `13.86s`)**.
- **Worker Regression Suite (`workers/track-a/tests/test_*.mjs`):** **PASS (`55/55`, `0` failures)**.
- **Safety:** Zero Production D1 writes, zero commits/pushes/deployments, Track B and `scripts/load/local_concurrency_bench.mjs` preserved untouched.
