import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { AppDB, HttpError } from "../src/db.ts";
import { handleWorkflowRoute } from "../src/routes_workflows.ts";

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
  CREATE TABLE profiles (
    id TEXT PRIMARY KEY,
    firebase_uid TEXT,
    email TEXT,
    full_name TEXT,
    role TEXT,
    is_active INTEGER DEFAULT 1,
    is_platform_admin INTEGER DEFAULT 0
  );
  CREATE TABLE requests (
    id TEXT PRIMARY KEY,
    student_id TEXT,
    status TEXT,
    return_requested_at TEXT,
    returned_at TEXT
  );
  CREATE TABLE notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT
  );
  CREATE TABLE account_deletion_jobs (
    id TEXT PRIMARY KEY,
    profile_id TEXT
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
  INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, is_platform_admin) VALUES
    ('adm-1', 'fb_adm_1_1234567890', 'admin@kgkite.ac.in', 'Main Admin', 'admin', 1, 0),
    ('adm-prot', 'fb_adm_prot_123456', 'plat@kgkite.ac.in', 'Platform Admin', 'admin', 0, 1),
    ('stu-act', 'fb_stu_act_1234567', 'active@kgkite.ac.in', 'Active Student', 'student', 1, 0),
    ('stu-loan', 'fb_stu_loan_123456', 'loan@kgkite.ac.in', 'Loan Student', 'student', 0, 0),
    ('stu-s1', 'fb_stu_s1_12345678', 'susp1@kgkite.ac.in', 'Suspended One', 'student', 0, 0),
    ('stu-s2', 'fb_stu_s2_12345678', 'susp2@kgkite.ac.in', 'Suspended Two', 'student', 0, 0);
  INSERT INTO requests (id, student_id, status) VALUES ('req-1', 'stu-loan', 'approved');
  INSERT INTO notifications (id, user_id) VALUES ('n-1', 'stu-s1');
`);

function makeD1Wrapper(db) {
  const bind = (sql, params) => ({
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    first: async () => db.prepare(sql).get(...params) ?? null,
    run: async () => {
      const info = db.prepare(sql).run(...params);
      return { meta: { changes: Number(info.changes ?? 0) } };
    },
  });
  return {
    prepare: (sql) => ({
      bind: (...params) => bind(sql, params),
      all: async () => ({ results: db.prepare(sql).all() }),
      first: async () => db.prepare(sql).get() ?? null,
      run: async () => {
        const info = db.prepare(sql).run();
        return { meta: { changes: Number(info.changes ?? 0) } };
      },
    }),
    batch: async (stmts) => {
      const out = [];
      for (const s of stmts) {
        out.push(await s.run());
      }
      return out;
    },
  };
}

const d1 = makeD1Wrapper(sqlite);
const appDb = new AppDB(d1);
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

const adminUser = { id: "adm-1", firebase_uid: "fb_adm_1_1234567890", email: "admin@kgkite.ac.in", full_name: "Main Admin", role: "admin", is_active: true };
const facultyUser = { id: "fac-1", firebase_uid: "fb_fac_1_1234567890", email: "fac@kgkite.ac.in", full_name: "Faculty", role: "faculty", is_active: true };

// 1. Non-admin forbidden
await assert.rejects(
  () =>
    handleWorkflowRoute(
      "/api/profiles/bulk-delete",
      "POST",
      new Request("https://test.local/api/profiles/bulk-delete", {
        method: "POST",
        body: JSON.stringify({ user_ids: ["stu-s1"] }),
      }),
      facultyUser,
      appDb,
      d1,
      {},
      json,
    ),
  (err) => err instanceof HttpError && err.status === 403,
);

// 2. Empty user_ids returns 400
await assert.rejects(
  () =>
    handleWorkflowRoute(
      "/api/profiles/bulk-delete",
      "POST",
      new Request("https://test.local/api/profiles/bulk-delete", {
        method: "POST",
        body: JSON.stringify({ user_ids: [] }),
      }),
      adminUser,
      appDb,
      d1,
      {},
      json,
    ),
  (err) => err instanceof HttpError && err.status === 400,
);

// 3. Mixed batch: suspended valid users deleted; active, self, protected, active-loan, and missing fail safely
const res = await handleWorkflowRoute(
  "/api/profiles/bulk-delete",
  "POST",
  new Request("https://test.local/api/profiles/bulk-delete", {
    method: "POST",
    body: JSON.stringify({
      user_ids: ["stu-s1", "stu-s2", "stu-act", "adm-1", "adm-prot", "stu-loan", "missing-id"],
    }),
  }),
  adminUser,
  appDb,
  d1,
  {},
  json,
);

assert.equal(res.status, 200);
const payload = await res.json();
assert.deepEqual(payload.deleted_ids, ["stu-s1", "stu-s2"]);
assert.equal(payload.deleted_count, 2);
assert.equal(payload.failed_count, 5);

const reasonsById = new Map(payload.failed.map((f) => [f.id, f.reason]));
assert.match(reasonsById.get("stu-act"), /Only suspended users/i);
assert.match(reasonsById.get("adm-1"), /own profile/i);
assert.match(reasonsById.get("adm-prot"), /Protected administrator/i);
assert.match(reasonsById.get("stu-loan"), /active borrowed/i);
assert.match(reasonsById.get("missing-id"), /not found/i);

// Verify D1 state
assert.equal(sqlite.prepare("SELECT id FROM profiles WHERE id = 'stu-s1'").get(), undefined);
assert.equal(sqlite.prepare("SELECT id FROM profiles WHERE id = 'stu-s2'").get(), undefined);
assert.ok(sqlite.prepare("SELECT id FROM profiles WHERE id = 'stu-act'").get());
assert.ok(sqlite.prepare("SELECT id FROM profiles WHERE id = 'stu-loan'").get());
assert.equal(sqlite.prepare("SELECT id FROM notifications WHERE user_id = 'stu-s1'").get(), undefined);
assert.equal(sqlite.prepare("SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = 'profile.bulk_permanent_delete'").get().cnt, 2);

console.log("ALL BULK USER DELETE TESTS PASSED");
