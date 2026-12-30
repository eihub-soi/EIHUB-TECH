import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { runScheduledD1Cleanup } from "../src/cleanup.ts";
import { AppDB } from "../src/db.ts";
import worker from "../src/index.ts";
import { publishRealtimeEvent } from "../src/realtime.ts";

function wrapSqliteAsD1(sqlite) {
  return {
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
}

const db = new DatabaseSync(":memory:");
for (const mig of [
  "../migrations/0001_track_a_local_schema.sql",
  "../migrations/0003_local_account_deletion_columns.sql",
  "../migrations/0004_multi_item_requests_partial_returns.sql",
  "../migrations/0006_departments_and_academic_years.sql",
  "../migrations/0007_schema_parity_and_indexes.sql",
  "../migrations/0009_batch_management.sql",
  "../migrations/0010_email_logs_template_index.sql",
  "../migrations/0011_components_is_active.sql",
  "../migrations/0012_stock_entries_history.sql",
  "../migrations/0013_stock_entries_grouping.sql",
  "../migrations/0014_single_institution_cleanup.sql",
  "../migrations/0015_consolidate_schema_migrations.sql",
  "../migrations/0023_realtime_events.sql",
]) {
  db.exec(fs.readFileSync(new URL(mig, import.meta.url), "utf8"));
}

const nowDate = new Date("2026-12-22T09:00:00Z"); // 2026-12-22 14:30 IST
const nowMs = nowDate.getTime();
const nowSec = Math.floor(nowMs / 1000);
const justOver30d = new Date(nowMs - 30 * 86_400_000 - 60_000).toISOString(); // 30d + 1m ago
const exact30d = new Date(nowMs - 30 * 86_400_000).toISOString();             // exact 30d boundary (preserved by <)
const justUnder30d = new Date(nowMs - 30 * 86_400_000 + 60_000).toISOString(); // 30d - 1m ago
const future10m = new Date(nowMs + 10 * 60_000).toISOString();

// Seed edge_nonces
db.prepare("INSERT INTO edge_nonces (nonce, host, expires_at) VALUES (?, 'h', ?)").run("n_exp", nowSec - 10);
db.prepare("INSERT INTO edge_nonces (nonce, host, expires_at) VALUES (?, 'h', ?)").run("n_live", nowSec + 120);

// Seed notifications (across the 30-day boundary, including exact 30d)
db.prepare("INSERT INTO notifications (id, user_id, title, message, is_read, created_at) VALUES (?, 'u1', 'Old Read', 'm', 1, ?)").run("not_old_read", justOver30d);
db.prepare("INSERT INTO notifications (id, user_id, title, message, is_read, created_at) VALUES (?, 'u1', 'Old Unread', 'm', 0, ?)").run("not_old_unread", justOver30d);
db.prepare("INSERT INTO notifications (id, user_id, title, message, is_read, created_at) VALUES (?, 'u1', 'Exact 30d', 'm', 1, ?)").run("not_exact_30d", exact30d);
db.prepare("INSERT INTO notifications (id, user_id, title, message, is_read, created_at) VALUES (?, 'u1', 'Recent Unread', 'm', 0, ?)").run("not_recent_unread", justUnder30d);
db.prepare("INSERT INTO notifications (id, user_id, title, message, is_read, created_at) VALUES (?, 'u1', 'Recent Read', 'm', 1, ?)").run("not_recent_read", justUnder30d);

// Seed email_logs (old sent, old in-flight 'sending', exact 30d, recent sent, today's UTC, today's IST reminder)
db.prepare("INSERT INTO email_logs (id, recipient_email, subject, template_type, status, created_at) VALUES (?, 'a@b.c', 's', 'rem:r1:2026-09-01:due_today', 'sent', ?)").run("em_old_sent", justOver30d);
db.prepare("INSERT INTO email_logs (id, recipient_email, subject, template_type, status, created_at) VALUES (?, 'a@b.c', 's', 'rem:r1:2026-09-01:due_today', 'sending', ?)").run("em_old_sending", justOver30d);
db.prepare("INSERT INTO email_logs (id, recipient_email, subject, template_type, status, created_at) VALUES (?, 'a@b.c', 's', 'password_reset', 'sent', ?)").run("em_exact_30d", exact30d);
db.prepare("INSERT INTO email_logs (id, recipient_email, subject, template_type, status, created_at) VALUES (?, 'a@b.c', 's', 'password_reset', 'sent', ?)").run("em_recent", justUnder30d);
db.prepare("INSERT INTO email_logs (id, recipient_email, subject, template_type, status, created_at) VALUES (?, 'a@b.c', 's', 'otp', 'sent', ?)").run("em_today_utc", "2026-12-22T01:00:00.000Z");
db.prepare("INSERT INTO email_logs (id, recipient_email, subject, template_type, status, created_at) VALUES (?, 'a@b.c', 's', 'rem:r1:2026-12-22:due_today', 'sent', ?)").run("em_today_rem", nowDate.toISOString());

// Seed otp_verifications (old used, old expired, old still-valid, exact 30d used, recent used, recent live)
db.prepare("INSERT INTO otp_verifications (id, email, otp_hash, attempts, is_used, expires_at, created_at) VALUES (?, 's@kgkite.ac.in', 'h', 1, 1, ?, ?)").run("otp_old_used", justOver30d, justOver30d);
db.prepare("INSERT INTO otp_verifications (id, email, otp_hash, attempts, is_used, expires_at, created_at) VALUES (?, 's@kgkite.ac.in', 'h', 0, 0, ?, ?)").run("otp_old_exp", justOver30d, justOver30d);
db.prepare("INSERT INTO otp_verifications (id, email, otp_hash, attempts, is_used, expires_at, created_at) VALUES (?, 's@kgkite.ac.in', 'h', 0, 0, ?, ?)").run("otp_old_valid", future10m, justOver30d);
db.prepare("INSERT INTO otp_verifications (id, email, otp_hash, attempts, is_used, expires_at, created_at) VALUES (?, 's@kgkite.ac.in', 'h', 1, 1, ?, ?)").run("otp_exact_30d", exact30d, exact30d);
db.prepare("INSERT INTO otp_verifications (id, email, otp_hash, attempts, is_used, expires_at, created_at) VALUES (?, 's@kgkite.ac.in', 'h', 1, 1, ?, ?)").run("otp_recent_used", justUnder30d, justUnder30d);
db.prepare("INSERT INTO otp_verifications (id, email, otp_hash, attempts, is_used, expires_at, created_at) VALUES (?, 's@kgkite.ac.in', 'h', 0, 0, ?, ?)").run("otp_live", future10m, justUnder30d);

// Seed audit_logs across the 30-day boundary (including exact 30d)
db.prepare("INSERT INTO audit_logs (id, user_id, action, details, created_at) VALUES (?, 'p_adm', 'po.update', '{}', ?)").run("aud_old", justOver30d);
db.prepare("INSERT INTO audit_logs (id, user_id, action, details, created_at) VALUES (?, 'p_adm', 'po.exact', '{}', ?)").run("aud_exact_30d", exact30d);
db.prepare("INSERT INTO audit_logs (id, user_id, action, details, created_at) VALUES (?, 'p_adm', 'po.create', '{}', ?)").run("aud_recent", justUnder30d);

const d1 = wrapSqliteAsD1(db);
const summary = await runScheduledD1Cleanup(d1, {}, nowDate);

assert.equal(summary.edge_nonces_deleted, 1);
assert.equal(summary.notifications_deleted, 2); // old read + old unread (>30d); exact 30d & recent preserved
assert.equal(summary.email_logs_deleted, 1);    // em_old_sent only; em_old_sending, exact 30d, today UTC & IST preserved
assert.equal(summary.otp_verifications_deleted, 2); // otp_old_used + otp_old_exp; otp_old_valid, exact 30d & recent preserved
assert.equal(summary.audit_logs_deleted, 1);    // aud_old deleted; aud_exact_30d & aud_recent preserved
assert.deepEqual(summary.errors, {});
assert.deepEqual(summary.retention, {
  notification_days: 30,
  email_log_days: 30,
  otp_days: 30,
  audit_log_days: 30,
});

// Idempotency check: second run deletes 0
const secondRun = await runScheduledD1Cleanup(d1, {}, nowDate);
assert.equal(secondRun.edge_nonces_deleted, 0);
assert.equal(secondRun.notifications_deleted, 0);
assert.equal(secondRun.email_logs_deleted, 0);
assert.equal(secondRun.otp_verifications_deleted, 0);
assert.equal(secondRun.audit_logs_deleted, 0);

// Independent failure handling check: failing one table must not block others
const partialFailD1 = {
  prepare(sql) {
    if (sql.includes("FROM notifications")) {
      return {
        bind() { return this; },
        async run() { throw new Error("Simulated notifications D1 timeout"); },
      };
    }
    return d1.prepare(sql);
  },
};
db.prepare("INSERT INTO audit_logs (id, user_id, action, details, created_at) VALUES (?, 'p_adm', 'po.delete', '{}', ?)").run("aud_old_2", justOver30d);
const failRun = await runScheduledD1Cleanup(partialFailD1, {}, nowDate);
assert.ok(failRun.errors.notifications?.includes("Simulated notifications D1 timeout"));
assert.equal(failRun.audit_logs_deleted, 1, "audit_logs cleanup must still run if notifications fails");

// Realtime events latest-250 pruning check
for (let i = 1; i <= 260; i++) {
  db.prepare(
    "INSERT INTO realtime_events (id, event_type, entity, entity_id, target_scope, target_user_id, actor_id, created_at) VALUES (?, 'component.updated', 'component', ?, 'all', '', 'p_adm', ?)",
  ).run(`rt_${i}`, `c_${i}`, justUnder30d);
}
const origRandom = Math.random;
Math.random = () => 0.01;
try {
  await publishRealtimeEvent(new AppDB(d1), {
    eventType: "component.updated",
    entity: "component",
    entityId: "c_261",
    targetScope: "all",
    actorId: "p_adm",
  });
} finally {
  Math.random = origRandom;
}
const rtCountRow = db.prepare("SELECT COUNT(*) AS cnt, MIN(seq) AS min_seq, MAX(seq) AS max_seq FROM realtime_events").get();
assert.equal(rtCountRow.cnt, 251); // seq >= max_seq - 250 keeps 251 rows (261 - 250 = 11..261)
assert.equal(rtCountRow.min_seq, 11);
assert.equal(rtCountRow.max_seq, 261);

// Admin GET /api/audit-logs check after old records are removed
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "cleanup-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });
const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
const nowJwtSec = Math.floor(Date.now() / 1000);
const jwtHdr = b64u({ alg: "RS256", typ: "JWT", kid: "cleanup-kid" });
const jwtPay = b64u({
  iss: "https://securetoken.google.com/synthetic-track-a-dev",
  aud: "synthetic-track-a-dev",
  uid: "uid_adm",
  sub: "uid_adm",
  email: "adm@kgkite.ac.in",
  iat: nowJwtSec,
  exp: nowJwtSec + 3600,
});
const jwt = `${jwtHdr}.${jwtPay}.${crypto.createSign("RSA-SHA256").update(`${jwtHdr}.${jwtPay}`).sign(privPem).toString("base64url")}`;
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES ('p_adm', 'uid_adm', 'adm@kgkite.ac.in', 'Admin', 'admin', 1, ?, ?)").run(justUnder30d, justUnder30d);

const signingKey = "dev-cleanup-hmac-key-0000000000000000000000";
const ts = String(Math.floor(Date.now() / 1000));
const nonce = crypto.randomUUID();
const sig = crypto.createHmac("sha256", signingKey).update(`GET|/api/activity-logs|testcase-ei.vercel.app|${ts}|${nonce}`).digest("hex");
const auditRes = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/activity-logs", {
    headers: {
      origin: "https://testcase-ei.vercel.app",
      authorization: `Bearer ${jwt}`,
      "x-edge-host": "testcase-ei.vercel.app",
      "x-edge-timestamp": ts,
      "x-edge-nonce": nonce,
      "x-edge-signature": sig,
    },
  }),
  {
    DB: d1,
    ENVIRONMENT: "test",
    FIREBASE_PROJECT_ID: "synthetic-track-a-dev",
    EDGE_SIGNING_KEY: signingKey,
    EDGE_REQUIRE_SIGNATURE: "true",
    DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
    ALLOWED_ORIGINS: "https://testcase-ei.vercel.app",
  },
);
assert.equal(auditRes.status, 200);
const auditData = await auditRes.json();
assert.equal(auditData.items.length, 2);
assert.equal(auditData.items[0].id, "aud_recent");
assert.equal(auditData.items[1].id, "aud_exact_30d");

// Firestore 30-day audit_logs cleanup check (mocked OAuth + Firestore REST)
const { privateKey: saPrivKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const saJson = JSON.stringify({
  client_email: "firebase-adminsdk@synthetic-track-a-dev.iam.gserviceaccount.com",
  private_key: saPrivKey.export({ type: "pkcs8", format: "pem" }).toString(),
  token_uri: "https://oauth2.googleapis.com/token",
});
let batchWriteBody = null;
const origFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = typeof url === "string" ? url : url.url;
  if (u === "https://oauth2.googleapis.com/token") {
    return new Response(JSON.stringify({ access_token: "fs_tok", expires_in: 3600 }), { status: 200 });
  }
  if (u.endsWith(":runQuery")) {
    return new Response(
      JSON.stringify([
        { document: { name: "projects/synthetic-track-a-dev/databases/(default)/documents/audit_logs/fs_old_1" } },
        { document: { name: "projects/synthetic-track-a-dev/databases/(default)/documents/audit_logs/fs_old_2" } },
      ]),
      { status: 200 },
    );
  }
  if (u.endsWith(":batchWrite")) {
    batchWriteBody = JSON.parse(String(init.body || "{}"));
    return new Response(JSON.stringify({ writeResults: [{}, {}] }), { status: 200 });
  }
  return origFetch(url, init);
};
try {
  const fsSummary = await runScheduledD1Cleanup(
    d1,
    {
      FIREBASE_PROJECT_ID: "synthetic-track-a-dev",
      FIREBASE_SERVICE_ACCOUNT_JSON: saJson,
    },
    nowDate,
  );
  assert.equal(fsSummary.firestore_audit_logs_deleted, 2);
  assert.equal(batchWriteBody?.writes?.length, 2);
  assert.equal(
    batchWriteBody.writes[0].delete,
    "projects/synthetic-track-a-dev/databases/(default)/documents/audit_logs/fs_old_1",
  );
} finally {
  globalThis.fetch = origFetch;
}

// Production backup dry-run
const backupDb = new DatabaseSync(":memory:");
backupDb.exec(fs.readFileSync(new URL("../../../backups/ei-hub-soi_pre_single_tenant_2026-12-22.sql", import.meta.url), "utf8"));
backupDb.exec(fs.readFileSync(new URL("../migrations/0014_single_institution_cleanup.sql", import.meta.url), "utf8"));
backupDb.exec(fs.readFileSync(new URL("../migrations/0015_consolidate_schema_migrations.sql", import.meta.url), "utf8"));

const sizeBefore = backupDb.prepare("SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()").get().bytes;
const backupSummary = await runScheduledD1Cleanup(wrapSqliteAsD1(backupDb), {}, new Date());
backupDb.exec("VACUUM;");
const sizeAfter = backupDb.prepare("SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()").get().bytes;

console.log("Backup dry-run cleanup:", JSON.stringify({ ...backupSummary, sizeBefore, sizeAfter }));
console.log("ALL 30-DAY D1 CLEANUP TESTS PASSED");
