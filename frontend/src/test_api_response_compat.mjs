import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const apiRespPath = path.join(__dirname, "utils", "apiResponse.ts");
const mockEnginePath = path.join(__dirname, "services", "mockEngine.ts");

// 1. Compile and test apiResponse.ts
const respBundle = await esbuild.build({
  entryPoints: [apiRespPath],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const { normalizeListResponse, normalizeSystemOverviewResponse, mergeComponentCategories } = await import(
  "data:text/javascript;base64," + Buffer.from(respBundle.outputFiles[0].text, "utf8").toString("base64")
);

assert.deepEqual(normalizeListResponse([{ id: "c1" }]), [{ id: "c1" }]);
assert.deepEqual(normalizeListResponse({ items: [{ id: "c2" }] }), [{ id: "c2" }]);
assert.deepEqual(normalizeListResponse([]), []);
assert.deepEqual(normalizeListResponse({ items: [] }), []);
assert.equal(normalizeListResponse(null), null);
assert.equal(normalizeListResponse(undefined), null);
assert.equal(normalizeListResponse("bad"), null);
assert.equal(normalizeListResponse({ detail: "Admin privileges required." }), null);
assert.equal(normalizeListResponse({ error: "Unauthorized" }), null);
assert.equal(normalizeListResponse({ detail: "Forbidden", items: [] }), null);
assert.equal(normalizeListResponse({ foo: "bar" }), null);

assert.deepEqual(
  normalizeSystemOverviewResponse({ labels: ["Mon", "Tue"], users: [10, 20], requests: [1, 2] }),
  [
    { day: "Mon", users: 10, requests: 1 },
    { day: "Tue", users: 20, requests: 2 },
  ],
);
assert.deepEqual(
  normalizeSystemOverviewResponse({ tenant: { tenantId: "t1" }, counts: { components: 18, requests: 1, profiles: 178 } }),
  [{ day: "Current", users: 178, requests: 1 }],
);
assert.equal(normalizeSystemOverviewResponse(null), null);
assert.equal(normalizeSystemOverviewResponse({ detail: "Forbidden" }), null);
assert.equal(normalizeSystemOverviewResponse({}), null);

// 1b. mergeComponentCategories regression tests
const STD_CATS = ["MCU", "Sensor"];
assert.deepEqual(
  mergeComponentCategories([{ category: "Actuator" }, { category: "MCU" }, { category: "Select Category" }, { category: "  " }], STD_CATS),
  ["Actuator", "MCU", "Sensor"],
);
assert.deepEqual(
  mergeComponentCategories({ items: [{ category: "Power" }, { category: "Power" }, { category: "Sensor" }] }, STD_CATS),
  ["MCU", "Power", "Sensor"],
);
assert.deepEqual(mergeComponentCategories([], STD_CATS), ["MCU", "Sensor"]);
assert.deepEqual(mergeComponentCategories({ items: [] }, STD_CATS), ["MCU", "Sensor"]);
assert.equal(mergeComponentCategories(null, STD_CATS), null);
assert.equal(mergeComponentCategories("malformed", STD_CATS), null);
assert.equal(mergeComponentCategories({ detail: "Unauthorized" }, STD_CATS), null);
assert.equal(mergeComponentCategories({ error: "Server Error", items: [] }, STD_CATS), null);
console.log("PASS: apiResponse normalizers (raw array, {items}, error/null/malformed, system-overview, mergeComponentCategories)");

// 2. Compile and test mockEngine.ts with stubbed browser/API dependencies
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.window = {};

let activeRole = "admin";
let activeUid = "u1";
let apiCalls = [];
let mockResponses = {};

globalThis.__gate9iStubApi = async (url) => {
  apiCalls.push(url);
  const handler = mockResponses[url];
  if (typeof handler === "function") return handler();
  return handler;
};

const stubPlugin = {
  name: "gate9i-stubs",
  setup(build) {
    build.onResolve({ filter: /^\.\.\/utils\/api$/ }, () => ({ path: "stub-api", namespace: "ns" }));
    build.onResolve({ filter: /^\.\.\/firebase\/client$/ }, () => ({ path: "stub-fb", namespace: "ns" }));
    build.onResolve({ filter: /^\.\.\/utils\/pdfGenerator$/ }, () => ({ path: "stub-pdf", namespace: "ns" }));
    build.onLoad({ filter: /^stub-api$/, namespace: "ns" }, () => ({
      contents: `export const apiRequest = (...args) => globalThis.__gate9iStubApi(...args);\nexport const fetchAllPaginated = (...args) => globalThis.__gate9iStubApi(...args);`,
      loader: "js",
    }));
    build.onLoad({ filter: /^stub-fb$/, namespace: "ns" }, () => ({
      contents: `export const auth = { get currentUser() { return { uid: globalThis.__gate9iUid || "u1" }; } };`,
      loader: "js",
    }));
    build.onLoad({ filter: /^stub-pdf$/, namespace: "ns" }, () => ({
      contents: `export const generateStudentReceiptPdf = () => {};`,
      loader: "js",
    }));
  },
};

const meBundle = await esbuild.build({
  entryPoints: [mockEnginePath],
  bundle: true,
  format: "esm",
  platform: "browser",
  define: { "import.meta.env.PROD": "true", "import.meta.env.MODE": '"production"' },
  write: false,
  plugins: [stubPlugin],
});
const { mockEngine } = await import(
  "data:text/javascript;base64," + Buffer.from(meBundle.outputFiles[0].text, "utf8").toString("base64")
);

// 2a. Faculty sync: must NOT call /api/activity-logs or /api/purchase-orders, and handles { items: [...] }
store.clear();
apiCalls = [];
globalThis.__gate9iUid = "fac1";
mockResponses = {
  "/api/profiles": { id: "fac1", role: "faculty", full_name: "Faculty" },
  "/api/components": { items: [{ id: "c1", name: "ESP32", category: "MCU", total_stock: 10, available_stock: 8 }] },
  "/api/requests": { items: [{ id: "r1", component_id: "c1", quantity: 2, status: "approved", returned_at: null }] },
  "/api/notifications": { items: [{ id: "n1", user_id: "fac1", title: "Hi" }] },
  "/api/purchase-orders": { items: [{ id: "po1", supplier_name: "Robocraze" }] },
  "/api/activity-logs": () => { throw new Error("403 Admin privileges required."); },
};
await mockEngine.syncWithD1(true);
assert.equal(apiCalls.includes("/api/activity-logs"), false, "Faculty must not call /api/activity-logs");
assert.equal(apiCalls.includes("/api/purchase-orders"), true, "Faculty can sync /api/purchase-orders");
assert.equal(apiCalls.includes("/api/notifications"), true, "Authenticated user must sync notifications");
assert.equal(mockEngine.getComponents().length, 1);
assert.equal(mockEngine.getComponents()[0].borrowed_stock, 2);
assert.equal(mockEngine.getRequests().filter((r) => r.status === "approved").length, 1);
assert.equal(mockEngine.getNotifications("fac1").length, 1);

// 2b. Student sync: must NOT call /api/activity-logs or /api/purchase-orders, works with raw arrays too
store.clear();
apiCalls = [];
globalThis.__gate9iUid = "stu1";
mockResponses = {
  "/api/profiles": { id: "stu1", role: "student", full_name: "Student" },
  "/api/components": [{ id: "c1", name: "ESP32", category: "MCU", total_stock: 5, available_stock: 5 }],
  "/api/requests": [],
  "/api/notifications": [],
};
await mockEngine.syncWithD1(true);
assert.equal(apiCalls.includes("/api/activity-logs"), false, "Student must not call /api/activity-logs");
assert.equal(apiCalls.includes("/api/purchase-orders"), false, "Student must not call /api/purchase-orders");
assert.equal(mockEngine.getComponents().length, 1);
assert.equal(mockEngine.getRequests().length, 0);

// 2c. Admin sync: calls /api/purchase-orders & /api/activity-logs, handles { items } + 401/403/null without TypeError
store.clear();
apiCalls = [];
globalThis.__gate9iUid = "adm1";
mockResponses = {
  "/api/profiles": { id: "adm1", role: "admin", full_name: "Admin" },
  "/api/components": { items: [{ id: "c1", name: "ESP32", category: "MCU", total_stock: 10, available_stock: 7 }] },
  "/api/requests": { items: [{ id: "r1", component_id: "c1", quantity: 3, status: "approved", returned_at: null }] },
  "/api/purchase-orders": { items: [{ id: "po1", po_number: "PO-1" }] },
  "/api/activity-logs": { items: [{ id: "l1", action: "login" }] },
  "/api/notifications": { items: [{ id: "n1", user_id: "adm1" }] },
};
await mockEngine.syncWithD1(true);
assert.equal(apiCalls.includes("/api/activity-logs"), true, "Admin must call /api/activity-logs");
assert.equal(apiCalls.includes("/api/purchase-orders"), true, "Admin must call /api/purchase-orders");
const stats = mockEngine.getSystemStats();
assert.equal(stats.totalComponents, 10);
assert.equal(stats.borrowedStock, 3);
assert.equal(stats.availableStock, 7);
assert.equal(stats.totalPurchasesCount, 1);
assert.equal(mockEngine.getLogs().length, 1);

// 2d. Malformed/403 payloads in localStorage or API never cause a.map / filter TypeError
mockResponses = {
  "/api/profiles": { id: "adm1", role: "admin" },
  "/api/components": null,
  "/api/requests": { detail: "Unauthorized" },
  "/api/purchase-orders": () => { throw new Error("403 Forbidden"); },
  "/api/activity-logs": () => { throw new Error("401 Unauthorized"); },
  "/api/notifications": { unexpected: true },
};
await mockEngine.syncWithD1(true);
// Valid previous cache is preserved rather than overwritten with null/error object
assert.equal(mockEngine.getComponents().length, 1);
// Even if localStorage is manually corrupted with an object, getters never throw
store.set("ei_hub_components_v2", JSON.stringify({ items: [{ id: "c9", total_stock: 1 }] }));
assert.equal(mockEngine.getComponents().length, 1);
store.set("ei_hub_components_v2", JSON.stringify({ detail: "error" }));
assert.deepEqual(mockEngine.getComponents(), []);
store.set("ei_hub_requests_v2", JSON.stringify({ detail: "error" }));
assert.deepEqual(mockEngine.getRequests().filter(() => true), []);
store.set("ei_hub_notifications_v2", JSON.stringify({ detail: "error" }));
assert.deepEqual(mockEngine.getNotifications("adm1").filter(() => true), []);

console.log("ALL GATE 9I-B FRONTEND API COMPATIBILITY TESTS PASSED");
