import assert from "node:assert/strict";
import path from "node:path";
import * as esbuild from "esbuild";

// Minimal browser globals for importing mockEngine in Node
const storageMap = new Map();
globalThis.localStorage = {
  getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
  setItem: (k, v) => storageMap.set(k, String(v)),
  removeItem: (k) => storageMap.delete(k),
  clear: () => storageMap.clear(),
};
globalThis.window = {
  location: { hostname: "127.0.0.1", origin: "http://127.0.0.1" },
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
};
globalThis.CustomEvent = class CustomEvent {
  constructor(type, init) {
    this.type = type;
    this.detail = init?.detail;
  }
};

let currentRole = "admin";
const requestedPaths = [];

const makeStockPage = (page, limit = 50, total = 120) => {
  const start = (page - 1) * limit;
  const end = Math.min(start + limit, total);
  const items = [];
  for (let i = start; i < end; i++) {
    items.push({
      id: `po:PO-${i + 1}`,
      entry_code: `PO-${i + 1}`,
      entry_type: "purchase",
      total_components: 1,
      total_quantity: 2,
      total_amount: 100,
      created_at: "2026-02-01T10:00:00Z",
      items: [{ id: `poi_${i + 1}`, component_name: `Part ${i + 1}`, component_category: "Sensors", quantity_entered: 2 }],
    });
  }
  // Inject a duplicate on page 2 to verify deduplication
  if (page === 2) {
    items.push({
      id: "po:PO-1",
      entry_code: "PO-1",
      entry_type: "purchase",
      total_components: 1,
      total_quantity: 2,
      total_amount: 100,
      created_at: "2026-02-01T10:00:00Z",
      items: [],
    });
  }
  return {
    items,
    page,
    limit,
    total,
    total_pages: Math.ceil(total / limit),
    has_more: end < total,
  };
};

globalThis.fetch = async (url) => {
  const u = new URL(String(url), "http://127.0.0.1");
  const path = u.pathname + u.search;
  requestedPaths.push(path);

  const jsonRes = (data, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

  if (u.pathname === "/api/profiles") {
    return jsonRes({ id: `u_${currentRole}`, full_name: `${currentRole} User`, role: currentRole, email: `${currentRole}@kgkite.ac.in` });
  }
  if (u.pathname === "/api/components") return jsonRes({ items: [{ id: "c1", name: "ESP32", category: "MCU", total_stock: 5, available_stock: 5 }] });
  if (u.pathname === "/api/requests") return jsonRes({ items: [], has_more: false });
  if (u.pathname === "/api/notifications") return jsonRes({ items: [], has_more: false });
  if (u.pathname === "/api/categories") return jsonRes({ categories: ["Sensors", "MCU"] });
  if (u.pathname === "/api/public/academic-options") return jsonRes({ departments: ["CSE"], academicYears: ["2026"], batches: [] });
  if (u.pathname === "/api/purchase-orders") return jsonRes({ items: [], has_more: false });
  if (u.pathname === "/api/activity-logs") return jsonRes({ items: [], has_more: false });
  if (u.pathname === "/api/admin/system-overview") {
    // Simulate failed optional dataset
    return jsonRes({ detail: "Temporary overview error" }, 500);
  }
  if (u.pathname === "/api/system-settings") return jsonRes({ site_name: "EI HUB" });
  if (u.pathname === "/api/imports/history") return jsonRes({ items: [{ id: "log_1", filename: "test.csv" }], total: 1, total_pages: 1 });
  if (u.pathname === "/api/stock-entries") {
    const pg = Number(u.searchParams.get("page") || "1");
    const lim = Number(u.searchParams.get("limit") || "50");
    return jsonRes(makeStockPage(pg, lim, 120));
  }
  return jsonRes({});
};

const root = path.resolve(import.meta.dirname, "..");
const bundled = await esbuild.build({
  entryPoints: [path.join(root, "src/services/mockEngine.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
  define: {
    "import.meta.env.DEV": "false",
    "import.meta.env.PROD": "false",
    "import.meta.env.MODE": '"test"',
    "import.meta.env.VITE_ENABLE_MOCK_ENGINE": '"true"',
  },
  plugins: [
    {
      name: "stub-firebase-and-pdf",
      setup(build) {
        build.onResolve({ filter: /firebase\/client/ }, () => ({ path: "stub-fb", namespace: "stub" }));
        build.onResolve({ filter: /pdfGenerator/ }, () => ({ path: "stub-pdf", namespace: "stub" }));
        build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => {
          if (args.path === "stub-fb") {
            return { contents: `export const auth = { currentUser: { uid: "uid_test", getIdToken: async () => "test-jwt" } };` };
          }
          return { contents: "export function generateStudentReceiptPdf() {}" };
        });
      },
    },
  ],
});
const { mockEngine } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);

// 1. Admin login preload fetches ALL 3 pages of /api/stock-entries (120 items, deduplicated) even when optional overview fails
localStorage.setItem("ei_hub_active_user_id", "u_admin");
currentRole = "admin";
await mockEngine.syncWithD1(true);

const cached = mockEngine.getStockEntriesPreview();
assert.ok(cached, "stockEntriesPreviewCache must be populated");
assert.equal(cached.fullyLoaded, true, "All pages must be marked fullyLoaded");
assert.equal(cached.items.length, 120, "Must merge all 3 pages and deduplicate duplicate PO-1");
assert.ok(requestedPaths.some((p) => p.includes("/api/stock-entries?page=1&limit=50")));
assert.ok(requestedPaths.some((p) => p.includes("/api/stock-entries?page=2&limit=50")));
assert.ok(requestedPaths.some((p) => p.includes("/api/stock-entries?page=3&limit=50")));
assert.ok(mockEngine.getImportHistoryCache()?.items?.length === 1, "Import history cache must be preloaded for Admin");

// 2. Logout / account switch clears all cached datasets
mockEngine.clearCache();
assert.equal(mockEngine.getStockEntriesPreview(), null, "clearCache must clear stockEntriesPreviewCache");
assert.equal(mockEngine.getImportHistoryCache(), null, "clearCache must clear importHistoryCache");
assert.equal(localStorage.getItem("ei_hub_components_v2"), null);

// 3. Student login never fetches Admin/Faculty datasets
requestedPaths.length = 0;
localStorage.setItem("ei_hub_active_user_id", "u_student");
currentRole = "student";
await mockEngine.syncWithD1(true);
assert.equal(requestedPaths.some((p) => p.startsWith("/api/stock-entries")), false, "Student must never fetch /api/stock-entries");
assert.equal(requestedPaths.some((p) => p.startsWith("/api/purchase-orders")), false, "Student must never fetch /api/purchase-orders");
assert.equal(requestedPaths.some((p) => p.startsWith("/api/imports/history")), false, "Student must never fetch /api/imports/history");
assert.equal(mockEngine.getStockEntriesPreview(), null);

console.log("ALL LOGIN-TIME PRELOAD, MULTI-PAGE DEDUP, OPTIONAL-FAILURE TOLERANCE, CLEAR-CACHE & RBAC TESTS PASSED");
