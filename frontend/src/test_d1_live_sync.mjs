import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as esbuild from "esbuild";
import worker from "../../workers/track-a/src/index.ts";

// Minimal browser globals for mockEngine
const storageMap = new Map();
const winListeners = new Map();
const docListeners = new Map();
const dispatchedEvents = [];

globalThis.localStorage = {
  getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
  setItem: (k, v) => storageMap.set(k, String(v)),
  removeItem: (k) => storageMap.delete(k),
  clear: () => storageMap.clear(),
};
globalThis.document = {
  visibilityState: "visible",
  addEventListener: (ev, fn) => {
    if (!docListeners.has(ev)) docListeners.set(ev, new Set());
    docListeners.get(ev).add(fn);
  },
  removeEventListener: (ev, fn) => docListeners.get(ev)?.delete(fn),
  dispatchEvent: (ev) => {
    for (const fn of docListeners.get(ev.type) || []) fn(ev);
  },
};
globalThis.window = {
  location: { origin: "https://testcase-ei.vercel.app" },
  addEventListener: (ev, fn) => {
    if (!winListeners.has(ev)) winListeners.set(ev, new Set());
    winListeners.get(ev).add(fn);
  },
  removeEventListener: (ev, fn) => winListeners.get(ev)?.delete(fn),
  dispatchEvent: (ev) => {
    dispatchedEvents.push(ev.type);
    for (const fn of winListeners.get(ev.type) || []) fn(ev);
  },
};

// Setup in-memory SQLite D1 + Worker
const sqlite = new DatabaseSync(":memory:");
for (const mig of [
  "../../workers/track-a/migrations/0001_track_a_local_schema.sql",
  "../../workers/track-a/migrations/0003_local_account_deletion_columns.sql",
  "../../workers/track-a/migrations/0004_multi_item_requests_partial_returns.sql",
  "../../workers/track-a/migrations/0006_departments_and_academic_years.sql",
  "../../workers/track-a/migrations/0007_schema_parity_and_indexes.sql",
  "../../workers/track-a/migrations/0009_batch_management.sql",
  "../../workers/track-a/migrations/0010_email_logs_template_index.sql",
  "../../workers/track-a/migrations/0011_components_is_active.sql",
  "../../workers/track-a/migrations/0012_stock_entries_history.sql",
  "../../workers/track-a/migrations/0013_stock_entries_grouping.sql",
  "../../workers/track-a/migrations/0014_single_institution_cleanup.sql",
  "../../workers/track-a/migrations/0015_consolidate_schema_migrations.sql",
]) {
  sqlite.exec(fs.readFileSync(new URL(mig, import.meta.url), "utf8"));
}

const nowIso = "2026-12-22T10:00:00Z";
sqlite
  .prepare(
    "INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'admin', 'SOI', 1, ?, ?)",
  )
  .run("p_adm", "uid_adm", "adm@kgkite.ac.in", "Admin User", nowIso, nowIso);
sqlite
  .prepare(
    "INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'student', 'CSE', 1, ?, ?)",
  )
  .run("p_stu", "uid_stu", "stu@kgkite.ac.in", "Student User", nowIso, nowIso);

const d1 = {
  prepare(sql) {
    const stmt = sqlite.prepare(sql);
    let params = [];
    const api = {
      bind(...args) {
        params = args;
        return api;
      },
      async first() {
        return stmt.get(...params) ?? null;
      },
      async all() {
        return { results: stmt.all(...params) };
      },
      async run() {
        const info = stmt.run(...params);
        return { meta: { changes: Number(info.changes ?? 0) } };
      },
    };
    return api;
  },
  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  },
};

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "sync-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const nowSec = Math.floor(Date.now() / 1000);
const hdr = b64u({ alg: "RS256", typ: "JWT", kid: "sync-kid" });
const pay = b64u({
  iss: "https://securetoken.google.com/synthetic-track-a-dev",
  aud: "synthetic-track-a-dev",
  uid: "uid_adm",
  sub: "uid_adm",
  email: "adm@kgkite.ac.in",
  email_verified: true,
  iat: nowSec,
  exp: nowSec + 3600,
});
const jwt = `${hdr}.${pay}.${crypto.createSign("RSA-SHA256").update(`${hdr}.${pay}`).sign(privPem).toString("base64url")}`;
const signingKey = "dev-sync-test-hmac-key-000000000000000000";

const workerEnv = {
  DB: d1,
  ENVIRONMENT: "development",
  FIREBASE_PROJECT_ID: "synthetic-track-a-dev",
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  ALLOWED_ORIGINS: "https://testcase-ei.vercel.app",
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_SIGNING_KEY: signingKey,
};

let failNextFetch = false;
let apiFetchCount = 0;

globalThis.fetch = async (input, init = {}) => {
  const urlStr = typeof input === "string" ? input : input.url;
  const u = new URL(urlStr, "https://testcase-ei.vercel.app");
  if (failNextFetch) {
    return new Response(JSON.stringify({ detail: "Simulated network failure" }), { status: 503 });
  }
  apiFetchCount++;
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const sig = crypto
    .createHmac("sha256", signingKey)
    .update(`${(init.method || "GET").toUpperCase()}|${u.pathname}|testcase-ei.vercel.app|${ts}|${nonce}`)
    .digest("hex");
  const headers = new Headers(init.headers || {});
  headers.set("origin", "https://testcase-ei.vercel.app");
  headers.set("authorization", `Bearer ${jwt}`);
  headers.set("x-edge-host", "testcase-ei.vercel.app");
  headers.set("x-edge-timestamp", ts);
  headers.set("x-edge-nonce", nonce);
  headers.set("x-edge-signature", sig);
  return worker.fetch(new Request(`https://testcase-ei.vercel.app${u.pathname}${u.search}`, { ...init, headers }), workerEnv);
};

// Bundle mockEngine for Node with mocked firebaseAuth + active session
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
            return { contents: `export const auth = { currentUser: { uid: "uid_adm", getIdToken: async () => "${jwt}" } };` };
          }
          return { contents: "export function generateStudentReceiptPdf() {}" };
        });
      },
    },
  ],
});

const { mockEngine } = await import(
  "data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text, "utf8").toString("base64")
);
localStorage.setItem("ei_hub_active_user_id", "p_adm");

// 1. Direct D1 INSERT -> syncWithD1 -> UI reflects new records
sqlite
  .prepare("INSERT INTO components (id, name, category, total_stock, available_stock, is_active, created_at, updated_at) VALUES (?, ?, 'Sensors', 15, 15, 1, ?, ?)")
  .run("c_direct_1", "Direct D1 Ultrasonic", nowIso, nowIso);
sqlite
  .prepare("INSERT INTO notifications (id, user_id, title, message, is_read, created_at) VALUES (?, 'p_adm', 'Direct Notif', 'From D1', 0, ?)")
  .run("n_direct_1", nowIso);
sqlite
  .prepare("INSERT INTO audit_logs (id, user_id, action, details, created_at) VALUES (?, 'p_adm', 'direct.d1.insert', '{}', ?)")
  .run("a_direct_1", nowIso);

await mockEngine.syncWithD1(true);
assert.ok(mockEngine.getComponents().some((c) => c.id === "c_direct_1" && c.name === "Direct D1 Ultrasonic"));
assert.ok(mockEngine.getNotifications("p_adm").some((n) => n.id === "n_direct_1"));
assert.ok(mockEngine.getLogs().some((l) => l.id === "a_direct_1"));

// 2. Direct D1 UPDATE -> syncWithD1 -> UI replaces old values
sqlite
  .prepare("UPDATE components SET name = 'Updated D1 Ultrasonic', total_stock = 20 WHERE id = 'c_direct_1'")
  .run();
await mockEngine.syncWithD1(true);
const updComp = mockEngine.getComponents().find((c) => c.id === "c_direct_1");
assert.equal(updComp.name, "Updated D1 Ultrasonic");
assert.equal(updComp.total_stock, 20);
assert.equal(updComp.available_stock, 20);

// 3. Direct D1 DELETE -> syncWithD1 -> deleted record disappears from UI
sqlite.prepare("DELETE FROM components WHERE id = 'c_direct_1'").run();
sqlite.prepare("DELETE FROM notifications WHERE id = 'n_direct_1'").run();
await mockEngine.syncWithD1(true);
assert.equal(mockEngine.getComponents().some((c) => c.id === "c_direct_1"), false);
assert.equal(mockEngine.getNotifications("p_adm").some((n) => n.id === "n_direct_1"), false);

// 4. Website CRUD -> D1 persistence -> immediate UI update
const createdUi = await mockEngine.addComponent({
  name: "Website Created ESP32",
  category: "Microcontrollers",
  total_stock: 10,
  available_stock: 10,
  location: "Lab B",
});
assert.ok(sqlite.prepare("SELECT id FROM components WHERE id = ?").get(createdUi.id));
assert.ok(mockEngine.getComponents().some((c) => c.id === createdUi.id));

await mockEngine.updateComponent(createdUi.id, { total_stock: 14, available_stock: 14 });
assert.equal(sqlite.prepare("SELECT total_stock FROM components WHERE id = ?").get(createdUi.id).total_stock, 14);
assert.equal(mockEngine.getComponents().find((c) => c.id === createdUi.id).total_stock, 14);

await mockEngine.deleteComponent(createdUi.id);
assert.equal(sqlite.prepare("SELECT id FROM components WHERE id = ?").get(createdUi.id), undefined);
assert.equal(mockEngine.getComponents().some((c) => c.id === createdUi.id), false);

// 5. Auto-polling, visibility pause/resume, error handling, and stopAutoSync
mockEngine.startAutoSync(120);
assert.equal(mockEngine.getSyncState().isAutoSyncActive, true);
for (let i = 0; i < 40 && apiFetchCount === 0; i++) {
  await new Promise((r) => setTimeout(r, 10));
}
const countAfterPoll = apiFetchCount;
assert.ok(countAfterPoll > 0);

// Hidden tab pauses polling (wait for any in-flight syncWithD1 cycle to settle first)
globalThis.document.visibilityState = "hidden";
for (let i = 0; i < 40 && mockEngine.getSyncState().isSyncing; i++) {
  await new Promise((r) => setTimeout(r, 10));
}
const countWhenHidden = apiFetchCount;
await new Promise((r) => setTimeout(r, 180));
assert.equal(apiFetchCount, countWhenHidden, "Polling must pause while tab is hidden");

// Visible tab triggers immediate sync
globalThis.document.visibilityState = "visible";
globalThis.document.dispatchEvent({ type: "visibilitychange" });
for (let i = 0; i < 40 && apiFetchCount <= countWhenHidden; i++) {
  await new Promise((r) => setTimeout(r, 10));
}
assert.ok(apiFetchCount > countWhenHidden, "Returning to visible tab must trigger immediate sync");

// API failure sets lastSyncError without throwing
mockEngine.stopAutoSync();
assert.equal(mockEngine.getSyncState().isAutoSyncActive, false);
await mockEngine.syncWithD1(true);
failNextFetch = true;
await mockEngine.syncWithD1(true);
assert.ok(mockEngine.getSyncState().lastSyncError, "Failed sync must populate lastSyncError");
failNextFetch = false;

console.log("ALL D1-TO-WEBSITE LIVE SYNCHRONIZATION TESTS PASSED");
