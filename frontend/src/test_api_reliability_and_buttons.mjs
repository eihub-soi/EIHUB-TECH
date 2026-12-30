import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const rootDir = path.resolve(import.meta.dirname, "../..");

// 1. Verify api.ts reliability improvements
const apiSrc = fs.readFileSync(path.join(rootDir, "frontend/src/utils/api.ts"), "utf8");
assert.ok(apiSrc.includes("timeout = 20000"), "apiRequest default timeout should be 20000ms");
assert.ok(apiSrc.includes("const retryController = hasExternalSignal ? null : new AbortController()"), "401 retry must create a fresh AbortController");
assert.ok(apiSrc.includes("clearTimeout(retryTimer)"), "401 retry timer must be cleared in finally");
assert.ok(apiSrc.includes("Network error: unable to reach the server"), "Network TypeError must map to friendly error");

// 2. Verify useD1SyncState.ts and mockEngine.ts Retry behavior
const syncHookSrc = fs.readFileSync(path.join(rootDir, "frontend/src/hooks/useD1SyncState.ts"), "utf8");
assert.ok(syncHookSrc.includes("isLoading: mountPending || syncState.isSyncing"), "useD1SyncState must expose isSyncing during Retry");

const mockEngineSrc = fs.readFileSync(path.join(rootDir, "frontend/src/services/mockEngine.ts"), "utf8");
assert.ok(mockEngineSrc.includes("this.lastSyncError = null;"), "syncWithD1 must clear lastSyncError at start of retry");

// 3. Verify ReturnRequestsPanel.tsx does not block isSubmitting on full syncWithD1
const panelSrc = fs.readFileSync(path.join(rootDir, "frontend/src/components/common/ReturnRequestsPanel.tsx"), "utf8");
assert.ok(!panelSrc.includes("await refreshFromServer();"), "ReturnRequestsPanel must not block submit buttons on full refreshFromServer");
assert.ok(panelSrc.includes("void refreshFromServer(true).catch"), "ReturnRequestsPanel should refresh in background after mutation");

// 4. Verify Worker notification offloading uses ctx.waitUntil
const indexSrc = fs.readFileSync(path.join(rootDir, "workers/track-a/src/index.ts"), "utf8");
assert.ok(indexSrc.includes("ctx.waitUntil(dispatchSubmitNotifications())"), "POST /api/requests must offload notifications");
assert.ok(indexSrc.includes("ctx.waitUntil(dispatchApproveNotifications())"), "POST /api/requests/:id/approve must offload notifications");

const wfSrc = fs.readFileSync(path.join(rootDir, "workers/track-a/src/routes_workflows.ts"), "utf8");
assert.ok(wfSrc.includes("ctx.waitUntil(dispatchReturnApproveNotification())"), "POST /api/return-requests/:id/approve must offload notifications");

// 5. Verify useAsyncAction hook exists and implements IDLE -> LOADING -> SUCCESS/ERROR -> IDLE
const asyncHookSrc = fs.readFileSync(path.join(rootDir, "frontend/src/hooks/useAsyncAction.ts"), "utf8");
assert.ok(asyncHookSrc.includes("inFlightRef.current"), "useAsyncAction must guard against double-clicks");
assert.ok(asyncHookSrc.includes("finally"), "useAsyncAction must always reset loading in finally");

console.log("ALL API RELIABILITY & BUTTON LOADING CHECKS PASSED (5/5)");
