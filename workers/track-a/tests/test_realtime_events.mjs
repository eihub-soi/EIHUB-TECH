import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { AppDB } from "../src/db.ts";
import {
  fetchRealtimeEventsForUser,
  inferRealtimeEventFromRoute,
  publishRealtimeEvent,
} from "../src/realtime.ts";

const sqlite = new DatabaseSync(":memory:");
const wrapStmt = (sql) => ({
  params: [],
  bind(...args) {
    this.params = args;
    return this;
  },
  async first() {
    const r = sqlite.prepare(sql).get(...this.params);
    return r ? { ...r } : null;
  },
  async all() {
    return { results: sqlite.prepare(sql).all(...this.params).map((r) => ({ ...r })) };
  },
  async run() {
    const info = sqlite.prepare(sql).run(...this.params);
    return { meta: { changes: Number(info.changes ?? 0) } };
  },
});

const db = {
  prepare: (sql) => wrapStmt(sql),
  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  },
};

const appDb = new AppDB(db);

// 1. Initial handshake with since=0 returns latest_seq and empty events
const initFeed = await fetchRealtimeEventsForUser(appDb, { id: "stu-1", role: "student" }, 0);
assert.equal(initFeed.latest_seq, 0);
assert.equal(initFeed.events.length, 0);

// 2. Publish events across scopes: all, staff, user(stu-1), user(stu-2)
await publishRealtimeEvent(appDb, {
  eventType: "component.updated",
  entity: "component",
  entityId: "comp-1",
  targetScope: "all",
  actorId: "adm-1",
});
await publishRealtimeEvent(appDb, {
  eventType: "request.submitted",
  entity: "request",
  entityId: "req-1",
  targetScope: "staff",
  targetUserId: "stu-1",
  actorId: "stu-1",
});
await publishRealtimeEvent(appDb, {
  eventType: "request.approved",
  entity: "request",
  entityId: "req-2",
  targetScope: "user",
  targetUserId: "stu-2",
  actorId: "fac-1",
});
await publishRealtimeEvent(appDb, {
  eventType: "notification.read",
  entity: "notification",
  entityId: "",
  targetScope: "user",
  targetUserId: "stu-1",
  actorId: "stu-1",
});

// 3. Verify Student 1 receives 'all' + 'stu-1' events ONLY (never stu-2's private events)
const stu1Feed = await fetchRealtimeEventsForUser(appDb, { id: "stu-1", role: "student" }, 0.5);
assert.equal(stu1Feed.events.length, 3);
assert.ok(stu1Feed.events.every((e) => e.target_user_id !== "stu-2"));
assert.equal(stu1Feed.latest_seq, 4);

// 4. Verify Student 2 receives 'all' + 'stu-2' events ONLY (never stu-1's private events)
const stu2Feed = await fetchRealtimeEventsForUser(appDb, { id: "stu-2", role: "student" }, 0.5);
assert.equal(stu2Feed.events.length, 2);
assert.ok(stu2Feed.events.every((e) => e.target_user_id !== "stu-1"));

// 5. Verify Faculty/Admin receives 'all' + 'staff' events
const facFeed = await fetchRealtimeEventsForUser(appDb, { id: "fac-1", role: "faculty" }, 0.5);
assert.equal(facFeed.events.length, 2);

// 6. Verify incremental cursor since=latest_seq returns empty
const emptyFeed = await fetchRealtimeEventsForUser(appDb, { id: "stu-1", role: "student" }, stu1Feed.latest_seq);
assert.equal(emptyFeed.events.length, 0);

// 7. Verify route inference across all modules
assert.equal(inferRealtimeEventFromRoute("/api/components/c1", "PUT", "adm-1")?.entity, "component");
assert.equal(inferRealtimeEventFromRoute("/api/categories", "POST", "adm-1")?.entity, "category");
assert.equal(inferRealtimeEventFromRoute("/api/units/u1", "DELETE", "adm-1")?.entity, "unit");
assert.equal(inferRealtimeEventFromRoute("/api/purchase-orders", "POST", "fac-1")?.entity, "purchase");
assert.equal(inferRealtimeEventFromRoute("/api/stock-entries/s1", "PUT", "fac-1")?.entity, "stock_entry");
assert.equal(inferRealtimeEventFromRoute("/api/requests/r1/approve", "POST", "fac-1")?.eventType, "request.approved");
assert.equal(inferRealtimeEventFromRoute("/api/return-requests/rr1/approve", "POST", "fac-1")?.eventType, "return.approved");
assert.equal(inferRealtimeEventFromRoute("/api/profiles/u1/activate", "POST", "adm-1")?.entity, "profile");
assert.equal(inferRealtimeEventFromRoute("/api/departments", "POST", "adm-1")?.entity, "department");
assert.equal(inferRealtimeEventFromRoute("/api/academic-years", "POST", "adm-1")?.entity, "academic_year");
assert.equal(inferRealtimeEventFromRoute("/api/batches", "POST", "adm-1")?.entity, "batch");
assert.equal(inferRealtimeEventFromRoute("/api/settings", "PUT", "adm-1")?.entity, "settings");
assert.equal(inferRealtimeEventFromRoute("/api/system-settings", "PUT", "adm-1")?.entity, "settings");
assert.equal(inferRealtimeEventFromRoute("/api/admin/components/import/confirm", "POST", "adm-1")?.entity, "import");
assert.equal(inferRealtimeEventFromRoute("/api/purchases/import/confirm", "POST", "fac-1")?.entity, "import");
assert.equal(inferRealtimeEventFromRoute("/api/requests/r1/return-approve", "POST", "fac-1")?.entity, "return");
assert.equal(inferRealtimeEventFromRoute("/api/requests/r1/return-approve", "POST", "fac-1")?.eventType, "return.approved");
assert.equal(inferRealtimeEventFromRoute("/api/account-deletions/ad1/retry", "POST", "adm-1")?.entity, "profile");
assert.equal(inferRealtimeEventFromRoute("/api/notifications/read-all", "POST", "stu-1")?.targetScope, "user");
assert.equal(inferRealtimeEventFromRoute("/api/components", "GET", "stu-1"), null);

console.log("ALL REALTIME EVENT STORE & AUTHORIZATION TESTS PASSED");
