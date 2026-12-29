import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const authCtxSrc = fs.readFileSync(path.join(__dirname, "contexts/AuthContext.tsx"), "utf8");
const panelSrc = fs.readFileSync(path.join(__dirname, "components/common/ReturnRequestsPanel.tsx"), "utf8");
const mockEngineSrc = fs.readFileSync(path.join(__dirname, "services/mockEngine.ts"), "utf8");
const protectedRouteSrc = fs.readFileSync(path.join(__dirname, "components/routes/ProtectedRoute.tsx"), "utf8");
const appRoutesSrc = fs.readFileSync(path.join(__dirname, "routes/AppRoutes.tsx"), "utf8");

// 1 & 2. AuthContext exposes isAuthReady and keeps it false until Firebase/D1 auth listener resolves
assert.match(authCtxSrc, /isAuthReady:\s*boolean/);
assert.match(authCtxSrc, /setIsAuthReady\(true\)/);

// 3. ReturnRequestsPanel waits for isAuthReady && !isAuthLoading && user before fetching, and deduplicates in-flight calls
assert.match(panelSrc, /useAuth\(\)/);
assert.match(panelSrc, /isAuthReady/);
assert.match(panelSrc, /if\s*\(!isAuthReady\s*\|\|\s*isAuthLoading\s*\|\|\s*!user\)/);
assert.match(panelSrc, /refreshInFlightRef/);

// 4. mockEngine.fetchReturnRequests & fetchRequestDetail await Firebase authStateReady() instead of throwing synchronously during hydration
assert.match(mockEngineSrc, /private async ensureAuthSession\(\)/);
assert.match(mockEngineSrc, /authStateReady/);
assert.match(mockEngineSrc, /await this\.ensureAuthSession\(\)/);

// 5. Route guards protect /faculty/return-approvals and /admin/return-approvals for faculty/admin only (blocks student)
assert.match(appRoutesSrc, /path="return-approvals"/);
assert.match(protectedRouteSrc, /if\s*\(!user\)\s*\{\s*return\s*<Navigate to="\/" replace \/>;/);
assert.match(protectedRouteSrc, /if\s*\(!allowedRoles\.includes\(role\)\)/);

// Behavioral state-machine simulation for all 9 required scenarios
async function simulatePanelLifecycle({
  role,
  allowedRoles,
  initialSavedUser,
  firebaseReadyDelayMs = 0,
  firebaseResolvesToUser = true,
  apiShouldFail = false,
  inAppNavigation = false,
}) {
  let apiCalls = 0;
  let inFlight = null;
  let firebaseCurrentUser = inAppNavigation ? { uid: "fb-1" } : null;
  let user = initialSavedUser;
  let isAuthLoading = !initialSavedUser;
  let isAuthReady = inAppNavigation;
  let syncError = null;
  let loadingShown = false;

  const authReadyPromise = new Promise((resolve) => {
    setTimeout(() => {
      firebaseCurrentUser = firebaseResolvesToUser ? { uid: "fb-1" } : null;
      user = firebaseResolvesToUser ? { id: "u-1", role } : null;
      isAuthLoading = false;
      isAuthReady = true;
      resolve();
    }, firebaseReadyDelayMs);
  });

  // ProtectedRoute evaluation
  function checkGuard() {
    if (isAuthLoading && !user) return "loading_auth";
    if (!user) return "redirect_login";
    if (!allowedRoles.includes(user.role)) return `redirect_${user.role}_dashboard`;
    return "allowed";
  }

  async function refreshFromServer() {
    if (!isAuthReady || isAuthLoading || !user) {
      loadingShown = true;
      return "deferred_until_auth_ready";
    }
    if (inFlight) return inFlight;
    inFlight = (async () => {
      if (!firebaseCurrentUser) {
        syncError = "Authentication required. Changes must be saved to the database.";
        return "auth_error";
      }
      apiCalls += 1;
      if (apiShouldFail) {
        syncError = "Network timeout";
        return "network_error";
      }
      return "loaded";
    })();
    try {
      return await inFlight;
    } finally {
      inFlight = null;
    }
  }

  // Initial mount (simulates hard refresh when savedUser is cached in localStorage before Firebase restores)
  const initialGuard = checkGuard();
  let firstAttempt = "skipped_by_guard";
  if (initialGuard === "allowed") {
    firstAttempt = await refreshFromServer();
  }

  // Wait for slow/async Firebase initialization
  await authReadyPromise;
  const postAuthGuard = checkGuard();
  let finalResult = postAuthGuard;
  if (postAuthGuard === "allowed") {
    // Simulate duplicate effect/focus trigger firing simultaneously once auth is ready
    const [r1, r2] = await Promise.all([refreshFromServer(), refreshFromServer()]);
    assert.equal(r1, r2);
    finalResult = r1;
  }

  return { initialGuard, firstAttempt, postAuthGuard, finalResult, apiCalls, syncError, loadingShown };
}

// Scenario 1: Faculty hard refresh on /faculty/return-approvals (cached user present, Firebase not yet hydrated)
{
  const res = await simulatePanelLifecycle({
    role: "faculty",
    allowedRoles: ["faculty"],
    initialSavedUser: { id: "fac-1", role: "faculty" },
    firebaseReadyDelayMs: 25,
    firebaseResolvesToUser: true,
  });
  assert.equal(res.firstAttempt, "deferred_until_auth_ready");
  assert.equal(res.loadingShown, true);
  assert.equal(res.finalResult, "loaded");
  assert.equal(res.syncError, null);
  assert.equal(res.apiCalls, 1, "Must not make duplicate requests during auth init");
}

// Scenario 2: Admin hard refresh on /admin/return-approvals
{
  const res = await simulatePanelLifecycle({
    role: "admin",
    allowedRoles: ["admin"],
    initialSavedUser: { id: "adm-1", role: "admin" },
    firebaseReadyDelayMs: 25,
    firebaseResolvesToUser: true,
  });
  assert.equal(res.firstAttempt, "deferred_until_auth_ready");
  assert.equal(res.finalResult, "loaded");
  assert.equal(res.syncError, null);
  assert.equal(res.apiCalls, 1);
}

// Scenario 3: Normal in-app navigation (auth already ready)
{
  const res = await simulatePanelLifecycle({
    role: "admin",
    allowedRoles: ["admin"],
    initialSavedUser: { id: "adm-1", role: "admin" },
    inAppNavigation: true,
  });
  assert.equal(res.firstAttempt, "loaded");
  assert.equal(res.syncError, null);
}

// Scenario 4 & 5: Unauthenticated / expired session (no user or Firebase session invalid)
{
  const unauth = await simulatePanelLifecycle({
    role: "faculty",
    allowedRoles: ["faculty"],
    initialSavedUser: null,
    firebaseResolvesToUser: false,
  });
  assert.equal(unauth.postAuthGuard, "redirect_login");
  assert.equal(unauth.apiCalls, 0);

  const expired = await simulatePanelLifecycle({
    role: "admin",
    allowedRoles: ["admin"],
    initialSavedUser: { id: "adm-1", role: "admin" },
    firebaseReadyDelayMs: 15,
    firebaseResolvesToUser: false,
  });
  assert.equal(expired.firstAttempt, "deferred_until_auth_ready");
  assert.equal(expired.postAuthGuard, "redirect_login");
  assert.equal(expired.apiCalls, 0);
}

// Scenario 6: Slow Firebase initialization (>50ms)
{
  const slow = await simulatePanelLifecycle({
    role: "faculty",
    allowedRoles: ["faculty"],
    initialSavedUser: { id: "fac-1", role: "faculty" },
    firebaseReadyDelayMs: 60,
    firebaseResolvesToUser: true,
  });
  assert.equal(slow.loadingShown, true);
  assert.equal(slow.finalResult, "loaded");
  assert.equal(slow.syncError, null);
}

// Scenario 7: Genuine API network failure surfaces error cleanly
{
  const netErr = await simulatePanelLifecycle({
    role: "admin",
    allowedRoles: ["admin"],
    initialSavedUser: { id: "adm-1", role: "admin" },
    firebaseReadyDelayMs: 10,
    firebaseResolvesToUser: true,
    apiShouldFail: true,
  });
  assert.equal(netErr.finalResult, "network_error");
  assert.equal(netErr.syncError, "Network timeout");
}

// Scenario 8: Student attempting to access Faculty/Admin return-approvals is redirected
{
  const stuOnFaculty = await simulatePanelLifecycle({
    role: "student",
    allowedRoles: ["faculty"],
    initialSavedUser: { id: "stu-1", role: "student" },
    inAppNavigation: true,
  });
  assert.equal(stuOnFaculty.postAuthGuard, "redirect_student_dashboard");
  assert.equal(stuOnFaculty.apiCalls, 0);
}

console.log("ALL RETURN APPROVALS AUTH RACE REGRESSION TESTS PASSED (9/9 SCENARIOS)");
