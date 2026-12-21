import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { processComponentReturnReminders, REMINDER_SUBJECT } from "../src/reminders.ts";

const db = new DatabaseSync(":memory:");
for (const mig of [
  "../migrations/0001_track_a_local_schema.sql",
  "../migrations/0003_local_account_deletion_columns.sql",
  "../migrations/0004_multi_item_requests_partial_returns.sql",
  "../migrations/0006_departments_and_academic_years.sql",
  "../migrations/0007_schema_parity_and_indexes.sql",
  "../migrations/0009_batch_management.sql",
  "../migrations/0010_email_logs_template_index.sql",
]) {
  db.exec(fs.readFileSync(new URL(mig, import.meta.url), "utf8"));
}

const nowIso = "2026-12-21T04:00:00Z"; // 09:30 IST on 2026-12-21
const nowDate = new Date(nowIso);

db.prepare("INSERT INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)").run(
  "t1", "eihub", "EI HUB", nowIso, nowIso,
);
db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'student', 'CSE', 1, ?, ?)").run(
  "stu_1", "t1", "uid_1", "aarav@kgkite.ac.in", "Aarav Sharma", nowIso, nowIso,
);
db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'student', 'ECE', 1, ?, ?)").run(
  "stu_2", "t1", "uid_2", "priya@kgkite.ac.in", "Priya Nair", nowIso, nowIso,
);

db.prepare("INSERT INTO components (id, tenant_id, name, category, total_stock, available_stock, created_at, updated_at) VALUES (?, ?, ?, 'MCU', 20, 10, ?, ?)").run(
  "c1", "t1", "Arduino Uno R3", nowIso, nowIso,
);
db.prepare("INSERT INTO components (id, tenant_id, name, category, total_stock, available_stock, created_at, updated_at) VALUES (?, ?, ?, 'Sensors', 20, 10, ?, ?)").run(
  "c2", "t1", "DHT22 Sensor", nowIso, nowIso,
);
db.prepare("INSERT INTO components (id, tenant_id, name, category, total_stock, available_stock, created_at, updated_at) VALUES (?, ?, ?, 'MCU', 20, 10, ?, ?)").run(
  "c3", "t1", "ESP32 DevKit", nowIso, nowIso,
);

const insertReq = db.prepare(
  "INSERT INTO requests (id, tenant_id, request_code, verification_token, student_id, component_id, quantity, status, notes, returned_at, created_at) VALUES (?, 't1', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
);
const insertItem = db.prepare(
  "INSERT INTO request_items (id, tenant_id, request_id, component_id, requested_qty, approved_qty, returned_qty, status, created_at, updated_at) VALUES (?, 't1', ?, ?, ?, ?, ?, ?, ?, ?)",
);

// 1. Exactly 2 days before (To Date: 2026-12-23)
insertReq.run("req_2d", "REQ-2D", "tok_2d", "stu_1", "c1", 2, "approved", "Project Purpose: A\nTo Date: 2026-12-23", null, nowIso);
insertItem.run("ri_2d", "req_2d", "c1", 2, 2, 0, "approved", nowIso, nowIso);

// 2. Exactly 1 day before (To Date: 2026-12-22)
insertReq.run("req_1d", "REQ-1D", "tok_1d", "stu_1", "c2", 1, "approved", "Project Purpose: B\nTo Date: 2026-12-22", null, nowIso);
insertItem.run("ri_1d", "req_1d", "c2", 1, 1, 0, "approved", nowIso, nowIso);

// 3. On return date (To Date: 2026-12-21)
insertReq.run("req_0d", "REQ-0D", "tok_0d", "stu_2", "c3", 3, "approved", "Project Purpose: C\nTo Date: 2026-12-21", null, nowIso);
insertItem.run("ri_0d", "req_0d", "c3", 3, 3, 0, "approved", nowIso, nowIso);

// 4. Overdue by 3 days (To Date: 2026-12-18) + Partial return + Multi-component
insertReq.run("req_over", "REQ-OVER", "tok_over", "stu_2", "c1", 7, "partially-returned", "Project Purpose: D\nTo Date: 2026-12-18", null, nowIso);
insertItem.run("ri_over_1", "req_over", "c1", 5, 5, 2, "partially-returned", nowIso, nowIso); // 3 outstanding
insertItem.run("ri_over_2", "req_over", "c2", 2, 2, 0, "approved", nowIso, nowIso);           // 2 outstanding
insertItem.run("ri_over_3", "req_over", "c3", 1, 1, 1, "returned", nowIso, nowIso);           // 0 outstanding (excluded)

// 5. Should NOT send: 4 days before (too early), rejected, pending, fully returned. 3 days before SHOULD send.
insertReq.run("req_3d", "REQ-3D", "tok_3d", "stu_1", "c1", 1, "approved", "To Date: 2026-12-24", null, nowIso);
insertReq.run("req_4d", "REQ-4D", "tok_4d", "stu_1", "c1", 1, "approved", "To Date: 2026-12-25", null, nowIso);
insertReq.run("req_rej", "REQ-REJ", "tok_rej", "stu_1", "c1", 1, "rejected", "To Date: 2026-12-21", null, nowIso);
insertReq.run("req_pen", "REQ-PEN", "tok_pen", "stu_1", "c1", 1, "pending", "To Date: 2026-12-21", null, nowIso);
insertReq.run("req_ret", "REQ-RET", "tok_ret", "stu_1", "c1", 1, "returned", "To Date: 2026-12-21", nowIso, nowIso);

const d1 = {
  prepare(sql) {
    const stmt = db.prepare(sql);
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

const env = {
  BREVO_API_KEY: "xkeysib-test",
  BREVO_SENDER_EMAIL: "noreply@eihub.test",
  DISABLE_EMAIL_SENDING: "false",
};

const sentPayloads = [];
let failNextBrevoCall = false;
const origFetch = globalThis.fetch;

globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  assert.equal(url, "https://api.brevo.com/v3/smtp/email");
  if (failNextBrevoCall) {
    failNextBrevoCall = false;
    return new Response("Brevo error", { status: 500 });
  }
  sentPayloads.push(JSON.parse(init.body));
  return new Response(JSON.stringify({ messageId: "<ok@brevo>" }), { status: 201 });
};

try {
  // Run 1: Test Brevo failure on first call -> 1 failed, 4 sent (req_3d, req_2d, req_1d, req_0d, req_over = 5 total), retry recovers the failed one
  failNextBrevoCall = true;
  const run1 = await processComponentReturnReminders(d1, env, nowDate);
  assert.equal(run1.date_ist, "2026-12-21");
  assert.equal(run1.sent, 4);
  assert.equal(run1.failed, 1);

  // Run 2 (same day retry): should retry ONLY the 1 failed request and skip the 4 already-sent ones
  const run2 = await processComponentReturnReminders(d1, env, nowDate);
  assert.equal(run2.sent, 1);
  assert.equal(run2.skipped_duplicate, 4);
  assert.equal(run2.failed, 0);
  assert.equal(sentPayloads.length, 5);

  // Run 3 (duplicate cron execution same day): 0 sent, 5 skipped_duplicate
  const run3 = await processComponentReturnReminders(d1, env, nowDate);
  assert.equal(run3.sent, 0);
  assert.equal(run3.skipped_duplicate, 5);

  // Verify email contents (Subject, Student Name, Email, Request ID, Components, Outstanding Qty, Overdue Days)
  for (const p of sentPayloads) {
    assert.equal(p.subject, REMINDER_SUBJECT);
  }
  const overMail = sentPayloads.find((p) => p.textContent.includes("REQ-OVER"));
  assert.ok(overMail);
  assert.equal(overMail.to[0].email, "priya@kgkite.ac.in");
  assert.ok(overMail.htmlContent.includes("Priya Nair"));
  assert.ok(overMail.htmlContent.includes("Arduino Uno R3"));
  assert.ok(overMail.htmlContent.includes("DHT22 Sensor"));
  assert.ok(!overMail.htmlContent.includes("ESP32 DevKit"), "Fully returned item must not be in partial-return reminder");
  assert.ok(overMail.textContent.includes("Qty: 3"));
  assert.ok(overMail.textContent.includes("Qty: 2"));
  assert.ok(overMail.textContent.includes("Overdue Days: 3"));

  // Mark req_0d as returned -> verify next day (2026-12-22) stops reminding for req_0d, while req_over sends 4 days overdue!
  db.prepare("UPDATE requests SET status = 'returned', returned_at = '2026-12-21T12:00:00Z' WHERE id = 'req_0d'").run();
  sentPayloads.length = 0;
  const nextDay = new Date("2026-12-22T04:00:00Z"); // 2026-12-22 IST
  const runNextDay = await processComponentReturnReminders(d1, env, nextDay);
  assert.equal(runNextDay.date_ist, "2026-12-22");
  // Eligible on 2026-12-22: req_2d (1d left), req_1d (due today), req_over (4d overdue), req_3d (2d left), req_4d (3d left). req_0d stopped!
  assert.equal(runNextDay.sent, 5);
  assert.ok(!sentPayloads.some((p) => p.textContent.includes("REQ-0D")));
  const overDay4 = sentPayloads.find((p) => p.textContent.includes("REQ-OVER"));
  assert.ok(overDay4.textContent.includes("Overdue Days: 4"));

  // Month & Year boundary test (2026-12-31 20:00 UTC = 2027-01-01 01:30 IST) + Concurrent execution test
  insertReq.run("req_ny", "REQ-NY", "tok_ny", "stu_1", "c1", 1, "approved", "To Date: 2027-01-03", null, nowIso);
  insertItem.run("ri_ny", "req_ny", "c1", 1, 1, 0, "approved", nowIso, nowIso);
  // Mark others returned so only req_ny is evaluated cleanly on 2027-01-01 IST (2 days before 2027-01-03)
  db.prepare("UPDATE requests SET status = 'returned', returned_at = '2026-12-31T00:00:00Z' WHERE id != 'req_ny' AND status IN ('approved', 'partially-returned')").run();
  sentPayloads.length = 0;
  const newYearIst = new Date("2026-12-31T20:00:00Z"); // 2027-01-01 01:30 IST!
  const [c1, c2] = await Promise.all([
    processComponentReturnReminders(d1, env, newYearIst),
    processComponentReturnReminders(d1, env, newYearIst),
  ]);
  assert.equal(c1.date_ist, "2027-01-01");
  assert.equal(c2.date_ist, "2027-01-01");
  assert.equal(c1.sent + c2.sent, 1, "Concurrent cron executions must send at most 1 reminder per request per day");
  assert.equal(sentPayloads.length, 1);
  assert.ok(sentPayloads[0].textContent.includes("REQ-NY"));

  // Production D1 schema compatibility regression test:
  // ei-hub-soi `requests` table does NOT have `purpose`, `items_json`, `remarks`, `approved_by`, or `updated_at`.
  const prodDb = new DatabaseSync(":memory:");
  prodDb.exec(`
    CREATE TABLE profiles (id VARCHAR(255) PRIMARY KEY, tenant_id VARCHAR(64) NOT NULL, firebase_uid VARCHAR(255), email VARCHAR(255), full_name VARCHAR(255), role VARCHAR(255), is_active INTEGER DEFAULT 1);
    CREATE TABLE components (id VARCHAR(255) PRIMARY KEY, tenant_id VARCHAR(64) NOT NULL, name VARCHAR(255));
    CREATE TABLE requests (
      id VARCHAR(255) PRIMARY KEY,
      student_id VARCHAR(255),
      component_id VARCHAR(255),
      quantity INTEGER,
      status VARCHAR(255),
      notes TEXT,
      reject_reason TEXT,
      requested_at VARCHAR(255),
      reviewed_by VARCHAR(255),
      reviewed_at VARCHAR(255),
      return_requested_at VARCHAR(255),
      returned_at VARCHAR(255),
      return_reviewed_by VARCHAR(255),
      created_at VARCHAR(255),
      verification_token VARCHAR(255),
      request_code VARCHAR(255),
      tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub'
    );
    CREATE TABLE request_items (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, request_id TEXT NOT NULL, component_id TEXT NOT NULL, requested_qty INTEGER NOT NULL, approved_qty INTEGER NOT NULL DEFAULT 0, returned_qty INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending');
    CREATE TABLE email_logs (id VARCHAR(128) PRIMARY KEY, tenant_id VARCHAR(64) NOT NULL, recipient_email VARCHAR(255) NOT NULL, subject VARCHAR(512) NOT NULL, template_type VARCHAR(64) NOT NULL DEFAULT 'notification', status VARCHAR(32) NOT NULL DEFAULT 'sent', error_detail TEXT, created_at VARCHAR(255) NOT NULL);
  `);
  prodDb.prepare("INSERT INTO profiles (id, tenant_id, email, full_name, role, is_active) VALUES ('stu_prod', 'tenant_kgisl_eihub', 'prodstudent@kgkite.ac.in', 'Prod Student', 'student', 1)").run();
  prodDb.prepare("INSERT INTO components (id, tenant_id, name) VALUES ('comp_prod', 'tenant_kgisl_eihub', 'STM32 Nucleo')").run();
  prodDb.prepare("INSERT INTO requests (id, tenant_id, request_code, student_id, component_id, quantity, status, notes, returned_at, created_at) VALUES ('req_prod_1', 'tenant_kgisl_eihub', 'REQ-PROD-1', 'stu_prod', 'comp_prod', 2, 'approved', 'IoT Lab\nTo Date: 2026-12-22', NULL, ?)").run(nowIso);
  prodDb.prepare("INSERT INTO request_items (id, tenant_id, request_id, component_id, requested_qty, approved_qty, returned_qty, status) VALUES ('ri_prod_1', 'tenant_kgisl_eihub', 'req_prod_1', 'comp_prod', 2, 2, 0, 'approved')").run();

  const prodD1 = {
    prepare(sql) {
      const stmt = prodDb.prepare(sql);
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
  sentPayloads.length = 0;
  const prodRun = await processComponentReturnReminders(prodD1, env, nowDate);
  assert.equal(prodRun.sent, 1, "Production-compatible schema without requests.purpose must send reminder");
  assert.equal(sentPayloads.length, 1);
  assert.ok(sentPayloads[0].textContent.includes("REQ-PROD-1"));
  assert.ok(sentPayloads[0].textContent.includes("STM32 Nucleo"));

  console.log("ALL AUTOMATED RETURN REMINDER TESTS PASSED");
} finally {
  globalThis.fetch = origFetch;
}
