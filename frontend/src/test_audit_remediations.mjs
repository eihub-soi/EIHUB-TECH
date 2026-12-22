import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

// 1. CRIT-01 & AUD-01: Purchase Orders restored for Admin, redirected for Faculty
const mockEngineSrc = fs.readFileSync(path.join(root, "src/services/mockEngine.ts"), "utf8");
assert.match(mockEngineSrc, /isAdminRole = currentRole === "admin" \|\| currentRole === "super_admin"/);
assert.match(mockEngineSrc, /if \(isAdminRole\)/);
const sidebarSrc = fs.readFileSync(path.join(root, "src/components/common/Sidebar.tsx"), "utf8");
assert.match(sidebarSrc, /\/faculty\/purchases/);
assert.match(sidebarSrc, /\/admin\/purchases/);
const appRoutesSrc = fs.readFileSync(path.join(root, "src/routes/AppRoutes.tsx"), "utf8");
const facultyBlock = appRoutesSrc.match(/path="\/faculty"[\s\S]*?<\/Route>/)?.[0] ?? "";
const adminBlock = appRoutesSrc.match(/path="\/admin"[\s\S]*?<\/Route>/)?.[0] ?? "";
assert.match(facultyBlock, /path="purchases" element=\{<PurchaseOrders \/>\}/);
assert.match(adminBlock, /path="purchases" element=\{<PurchaseOrders \/>\}/);
const protectedSrc = fs.readFileSync(path.join(root, "src/components/routes/ProtectedRoute.tsx"), "utf8");
assert.match(protectedSrc, /if \(role === "faculty"\) return <Navigate to="\/faculty\/dashboard" replace \/>/);

// 1b. HIGH-03: Frontend cursor pagination helper used in mockEngine & TenantWebsiteManager
const apiSrc = fs.readFileSync(path.join(root, "src/utils/api.ts"), "utf8");
assert.match(apiSrc, /export const fetchAllPaginated/);
assert.match(mockEngineSrc, /fetchAllPaginated\("\/api\/requests"\)/);
assert.match(mockEngineSrc, /fetchAllPaginated\("\/api\/notifications"\)/);
assert.match(mockEngineSrc, /fetchAllPaginated\("\/api\/purchase-orders"\)/);
assert.match(mockEngineSrc, /fetchAllPaginated\("\/api\/activity-logs"\)/);
assert.match(mockEngineSrc, /fetchAllPaginated\(`\/api\/return-requests/);
const twmSrc = fs.readFileSync(path.join(root, "src/pages/admin/TenantWebsiteManager.tsx"), "utf8");
assert.match(twmSrc, /fetchAllPaginated\("\/api\/storage\/files"\)/);
assert.match(twmSrc, /fetchAllPaginated\("\/api\/tenant-admin\/audit-logs"\)/);
assert.match(twmSrc, /fetchAllPaginated\("\/api\/tenant-admin\/email-logs"\)/);

// 2. AUD-03: LoginPage redirects authenticated users & Navbar routes logo to role dashboard
const loginSrc = fs.readFileSync(path.join(root, "src/pages/LoginPage.tsx"), "utf8");
assert.match(loginSrc, /if\s*\(!authLoading && user\)/);
assert.doesNotMatch(loginSrc, /handleGoogleSignIn/);
const navbarSrc = fs.readFileSync(path.join(root, "src/components/common/Navbar.tsx"), "utf8");
assert.match(navbarSrc, /role === "student"[\s\S]*\/student\/dashboard/);

// 3. AUD-05: Duplicate-submission disabled guards present in all 5 audited pages
for (const [rel, pattern] of [
  ["src/pages/faculty/PurchaseOrders.tsx", /disabled=\{isSubmittingPO\}/],
  ["src/pages/student/StudentNotifications.tsx", /disabled=\{isUpdating\}/],
  ["src/pages/admin/ReportsAnalytics.tsx", /disabled=\{exportingFormat !== null\}/],
  ["src/pages/admin/TenantWebsiteManager.tsx", /disabled=\{isSubmitting\}/],
  ["src/pages/platform/PlatformDashboard.tsx", /disabled=\{isSubmitting \|\| confirmSlug\.trim\(\) !== deleteTarget\.slug\}/],
]) {
  const src = fs.readFileSync(path.join(root, rel), "utf8");
  assert.match(src, pattern, `${rel} missing duplicate-submit disabled guard`);
}

// 4. AUD-10: VerifyReceipt handles all active backend request statuses
const verifySrc = fs.readFileSync(path.join(root, "src/pages/VerifyReceipt.tsx"), "utf8");
for (const status of ["approved", "pending", "rejected", "returned", "partially-returned", "return-pending", "return-requested", "overdue"]) {
  assert.ok(verifySrc.includes(`case "${status}"`), `VerifyReceipt missing status badge for ${status}`);
}

console.log("ALL FRONTEND AUDIT REMEDIATION TESTS PASSED");
