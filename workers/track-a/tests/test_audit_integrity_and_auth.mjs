import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { AppDB, HttpError } from "../src/db.ts";
import { notifyUsers, saveUserNotificationPrefs } from "../src/notifications.ts";
import { fetchRealtimeEventsForUser } from "../src/realtime.ts";
import { handleWorkflowRoute } from "../src/routes_workflows.ts";

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
  CREATE TABLE profiles (
    id TEXT PRIMARY KEY,
    firebase_uid TEXT,
    email TEXT,
    full_name TEXT,
    role TEXT,
    is_active INTEGER DEFAULT 1
  );
  CREATE TABLE components (
    id TEXT PRIMARY KEY,
    name TEXT,
    total_stock INTEGER DEFAULT 0,
    available_stock INTEGER DEFAULT 0,
    updated_at TEXT
  );
  CREATE TABLE requests (
    id TEXT PRIMARY KEY,
    request_code TEXT,
    student_id TEXT,
    component_id TEXT,
    quantity INTEGER,
    status TEXT,
    return_requested_at TEXT,
    returned_at TEXT,
    return_reviewed_by TEXT
  );
  CREATE TABLE request_items (
    id TEXT PRIMARY KEY,
    request_id TEXT,
    component_id TEXT,
    requested_qty INTEGER,
    approved_qty INTEGER,
    returned_qty INTEGER DEFAULT 0,
    status TEXT,
    updated_at TEXT
  );
  CREATE TABLE return_requests (
    id TEXT PRIMARY KEY,
    return_code TEXT,
    original_request_id TEXT,
    original_request_code TEXT,
    student_id TEXT,
    status TEXT,
    condition TEXT,
    student_remarks TEXT,
    faculty_remarks TEXT,
    reviewed_by TEXT,
    reviewed_at TEXT,
    submitted_at TEXT,
    created_at TEXT,
    updated_at TEXT
  );
  CREATE TABLE return_request_items (
    id TEXT PRIMARY KEY,
    return_request_id TEXT,
    request_item_id TEXT,
    component_id TEXT,
    return_qty INTEGER,
    approved_qty INTEGER DEFAULT 0,
    created_at TEXT
  );
  CREATE TABLE notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    title TEXT,
    message TEXT,
    is_read INTEGER DEFAULT 0,
    created_at TEXT
  );
  CREATE TABLE audit_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    actor_id TEXT,
    action TEXT,
    entity_type TEXT,
    entity_id TEXT,
    details TEXT,
    details_json TEXT,
    created_at TEXT
  );
`);

sqlite.exec(`
  INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES
    ('stu-a', 'fb_stu_a_1234567890', 'stua@kgkite.ac.in', 'Student A', 'student', 1),
    ('stu-b', 'fb_stu_b_1234567890', 'stub@kgkite.ac.in', 'Student B', 'student', 1),
    ('fac-1', 'fb_fac_1_1234567890', 'fac@kgkite.ac.in', 'Faculty One', 'faculty', 1),
    ('adm-1', 'fb_adm_1_1234567890', 'adm@kgkite.ac.in', 'Admin One', 'admin', 1);
  INSERT INTO components (id, name, total_stock, available_stock) VALUES
    ('cmp-1', 'Arduino Uno', 10, 5);
  INSERT INTO requests (id, request_code, student_id, component_id, quantity, status) VALUES
    ('req-a', 'REQ-1001', 'stu-a', 'cmp-1', 5, 'approved');
  INSERT INTO request_items (id, request_id, component_id, requested_qty, approved_qty, returned_qty, status) VALUES
    ('ri-a', 'req-a', 'cmp-1', 5, 5, 0, 'approved');
`);

const d1 = {
  prepare(sql) {
    const stmt = sqlite.prepare(sql);
    let params = [];
    const api = {
      bind(...args) { params = args; return api; },
      async first() { return stmt.get(...params) ?? null; },
      async all() { return { results: stmt.all(...params) }; },
      async run() { const info = stmt.run(...params); return { meta: { changes: Number(info.changes ?? 0) } }; },
    };
    return api;
  },
  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  },
};

const appDb = new AppDB(d1);
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

const stuA = { id: "stu-a", firebase_uid: "fb_stu_a_1234567890", email: "stua@kgkite.ac.in", full_name: "Student A", role: "student", is_active: true };
const stuB = { id: "stu-b", firebase_uid: "fb_stu_b_1234567890", email: "stub@kgkite.ac.in", full_name: "Student B", role: "student", is_active: true };
const facUser = { id: "fac-1", firebase_uid: "fb_fac_1_1234567890", email: "fac@kgkite.ac.in", full_name: "Faculty One", role: "faculty", is_active: true };

// 1. IDOR check: Student B cannot submit a return on Student A's request
await assert.rejects(
  () =>
    handleWorkflowRoute(
      "/api/requests/req-a/return-request",
      "POST",
      new Request("https://test.local/api/requests/req-a/return-request", {
        method: "POST",
        body: JSON.stringify({ items: [{ component_id: "cmp-1", quantity: 2 }] }),
      }),
      stuB,
      appDb,
      d1,
      {},
      json,
    ),
  (err) => err instanceof HttpError && err.status === 403,
);

// 2. RBAC check: Faculty cannot access Admin-only /api/admin/profiles
await assert.rejects(
  () =>
    handleWorkflowRoute(
      "/api/admin/profiles",
      "GET",
      new Request("https://test.local/api/admin/profiles"),
      facUser,
      appDb,
      d1,
      {},
      json,
    ),
  (err) => err instanceof HttpError && err.status === 403,
);

// 3. Partial return -> approve -> verify D1 stock & status consistency
const retSubmitRes = await handleWorkflowRoute(
  "/api/requests/req-a/return-request",
  "POST",
  new Request("https://test.local/api/requests/req-a/return-request", {
    method: "POST",
    body: JSON.stringify({ items: [{ component_id: "cmp-1", quantity: 3 }] }),
  }),
  stuA,
  appDb,
  d1,
  {},
  json,
);
assert.equal(retSubmitRes.status, 200);
const retPayload = await retSubmitRes.json();
const retId = retPayload.id;
assert.equal(sqlite.prepare("SELECT status FROM requests WHERE id = 'req-a'").get().status, "return-pending");

const retApproveRes = await handleWorkflowRoute(
  `/api/return-requests/${encodeURIComponent(retId)}/approve`,
  "POST",
  new Request(`https://test.local/api/return-requests/${encodeURIComponent(retId)}/approve`, {
    method: "POST",
    body: JSON.stringify({ remarks: "Good condition" }),
  }),
  facUser,
  appDb,
  d1,
  {},
  json,
);
assert.equal(retApproveRes.status, 200);
const compRow = sqlite.prepare("SELECT total_stock, available_stock FROM components WHERE id = 'cmp-1'").get();
assert.equal(compRow.available_stock, 8);
assert.equal(compRow.total_stock, 10);
assert.equal(sqlite.prepare("SELECT status FROM requests WHERE id = 'req-a'").get().status, "partially-returned");
assert.equal(sqlite.prepare("SELECT returned_qty FROM request_items WHERE id = 'ri-a'").get().returned_qty, 3);

// 4. Realtime vs Notification Preferences separation:
// Student A muted return_updates in KV, yet essential realtime_events MUST still be published for stu-a
const mockKv = {
  store: new Map(),
  async get(k) { return this.store.get(k) ?? null; },
  async put(k, v) { this.store.set(k, String(v)); },
};
await saveUserNotificationPrefs({ FILES_KV: mockKv }, "stu-a", {
  requestUpdates: false,
  returnUpdates: false,
  dueReminders: false,
  overdueAlerts: false,
  pushEnabled: false,
  emailEnabled: false,
});
const beforeCount = sqlite.prepare("SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = 'stu-a'").get().cnt;
const rtBefore = await fetchRealtimeEventsForUser(appDb, { id: "stu-a", role: "student" }, 0.5);
const seqBefore = rtBefore.latest_seq;

await notifyUsers({
  appDb,
  env: { FILES_KV: mockKv },
  recipients: [{ userId: "stu-a", link: "/student/return" }],
  title: "Partial Return Accepted",
  message: "3 units accepted.",
  category: "return",
  eventType: "return_partially_accepted",
  requestId: "req-a",
  returnId: retId,
});

const afterCount = sqlite.prepare("SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = 'stu-a'").get().cnt;
assert.equal(afterCount, beforeCount, "Optional notification row must NOT be inserted when category is muted");
const rtAfter = await fetchRealtimeEventsForUser(appDb, { id: "stu-a", role: "student" }, seqBefore || 0.5);
assert.ok(rtAfter.events.some((e) => e.entity === "return" && e.target_user_id === "stu-a"), "Essential realtime event MUST still publish even when notification preferences are muted");
// Student B must NOT see Student A's user-scoped realtime event
const rtB = await fetchRealtimeEventsForUser(appDb, { id: "stu-b", role: "student" }, seqBefore || 0.5);
assert.equal(rtB.events.length, 0);

console.log("ALL AUDIT INTEGRITY, AUTHORIZATION & REALTIME SEPARATION TESTS PASSED");
