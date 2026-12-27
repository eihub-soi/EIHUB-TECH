import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";

const SIGNING_KEY = "dev-cursor-pag-hmac-key-00000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";
const HOST = "staging-eihub.test";

const db = new DatabaseSync(":memory:");
for (const mig of [
  "../migrations/0001_track_a_local_schema.sql",
  "../migrations/0003_local_account_deletion_columns.sql",
  "../migrations/0004_multi_item_requests_partial_returns.sql",
  "../migrations/0006_departments_and_academic_years.sql",
  "../migrations/0007_schema_parity_and_indexes.sql",
  "../migrations/0009_batch_management.sql",
]) {
  db.exec(fs.readFileSync(new URL(mig, import.meta.url), "utf8"));
}

const tsBase = "2026-12-18T10:00:";
db.prepare("INSERT INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)").run(
  "tenant_kgisl_eihub", "kgisl", "KGISL", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z",
);
db.prepare("INSERT INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, 'tok', ?, ?)").run(
  "dom_kgisl", "tenant_kgisl_eihub", HOST, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z",
);
db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_adm", "tenant_kgisl_eihub", "uid_adm", "adm@kgkite.ac.in", "Admin", "admin", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z",
);
db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_stu", "tenant_kgisl_eihub", "uid_stu", "stu@kgkite.ac.in", "Student", "student", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z",
);
db.prepare("INSERT INTO components (id, tenant_id, name, category, total_stock, available_stock, created_at, updated_at) VALUES (?, ?, ?, ?, 20, 20, ?, ?)").run(
  "comp_1", "tenant_kgisl_eihub", "ESP32", "MCU", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z",
);

// Seed 5 requests, 5 return_requests, 5 notifications, 5 purchase_orders, 5 audit_logs
for (let i = 1; i <= 5; i++) {
  const ts = `${tsBase}0${i}Z`;
  db.prepare("INSERT INTO requests (id, tenant_id, request_code, student_id, component_id, quantity, status, notes, created_at) VALUES (?, ?, ?, ?, ?, 1, 'approved', 'Note', ?)").run(
    `req_${i}`, "tenant_kgisl_eihub", `REQ-00${i}`, "prof_stu", "comp_1", ts,
  );
  db.prepare("INSERT INTO return_requests (id, tenant_id, return_code, original_request_id, original_request_code, student_id, status, submitted_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)").run(
    `ret_${i}`, "tenant_kgisl_eihub", `RET-00${i}`, `req_${i}`, `REQ-00${i}`, "prof_stu", ts, ts, ts,
  );
  db.prepare("INSERT INTO notifications (id, tenant_id, user_id, title, message, is_read, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)").run(
    `notif_${i}`, "tenant_kgisl_eihub", "prof_stu", `Title ${i}`, `Msg ${i}`, ts,
  );
  db.prepare("INSERT INTO purchase_orders (id, tenant_id, po_number, supplier_name, status, total_amount, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'completed', 100, 'prof_adm', ?, ?)").run(
    `po_${i}`, "tenant_kgisl_eihub", `PO-00${i}`, `Supplier ${i}`, ts, ts,
  );
  db.prepare("INSERT INTO audit_logs (id, tenant_id, user_id, actor_id, action, entity_type, entity_id, details, created_at) VALUES (?, 'tenant_kgisl_eihub', 'prof_adm', 'prof_adm', 'test.action', 'test', ?, '{}', ?)").run(
    `aud_${i}`, `ent_${i}`, ts,
  );
}

const d1 = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    return {
      args: [],
      bind(...params) {
        this.args = params.map((p) => (p === undefined ? null : p));
        return this;
      },
      async first() { return stmt.get(...this.args) ?? null; },
      async all() { return { results: stmt.all(...this.args) }; },
      async run() { return { meta: { changes: stmt.run(...this.args).changes } }; },
    };
  },
};

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "cursor-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });
const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
function signJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "cursor-kid" });
  const p = b64u({ iss: `https://securetoken.google.com/${PROJECT_ID}`, aud: PROJECT_ID, uid, sub: uid, email, email_verified: true, iat: now, exp: now + 3600 });
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privPem).toString("base64url");
  return `${h}.${p}.${s}`;
}
function edgeHeaders(method, path) {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method}|${path}|${HOST}|${ts}|${nonce}`).digest("hex");
  return { "x-tenant-host": HOST, "x-tenant-host-ts": ts, "x-tenant-host-nonce": nonce, "x-tenant-host-sig": sig };
}

const env = {
  ENVIRONMENT: "development",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  EDGE_TENANT_SIGNING_KEY: SIGNING_KEY,
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  DB: d1,
  FILES_KV: { async get() { return null; }, async put() {}, async delete() {} },
};

clearJwksCache();
const stuTok = signJwt("uid_stu", "stu@kgkite.ac.in");
const admTok = signJwt("uid_adm", "adm@kgkite.ac.in");

async function collectAllPages(path, tok) {
  const seen = [];
  let cursor = null;
  let pages = 0;
  do {
    const qs = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : "?limit=2";
    const res = await worker.fetch(
      new Request(`https://${HOST}${path}${qs}`, {
        headers: { ...edgeHeaders("GET", path), authorization: `Bearer ${tok}` },
      }),
      env,
    );
    assert.equal(res.status, 200, `Failed GET ${path}${qs}: ${res.status}`);
    const body = await res.json();
    seen.push(...body.items);
    cursor = body.next_cursor;
    pages++;
    if (!body.has_more) assert.equal(cursor, null);
  } while (cursor);
  assert.equal(pages, 3);
  return seen;
}

const reqs = await collectAllPages("/api/requests", admTok);
assert.deepEqual(reqs.map((r) => r.id), ["req_5", "req_4", "req_3", "req_2", "req_1"]);

const rets = await collectAllPages("/api/return-requests", stuTok);
assert.deepEqual(rets.map((r) => r.id), ["ret_5", "ret_4", "ret_3", "ret_2", "ret_1"]);

const notifs = await collectAllPages("/api/notifications", stuTok);
assert.deepEqual(notifs.map((n) => n.id), ["notif_5", "notif_4", "notif_3", "notif_2", "notif_1"]);

const pos = await collectAllPages("/api/purchase-orders", admTok);
assert.deepEqual(pos.map((p) => p.id), ["po_5", "po_4", "po_3", "po_2", "po_1"]);

const logs = await collectAllPages("/api/activity-logs", admTok);
assert.deepEqual(logs.map((l) => l.id), ["aud_5", "aud_4", "aud_3", "aud_2", "aud_1"]);

// Verify tampered cursor is rejected with 400
const rBadCursor = await worker.fetch(
  new Request(`https://${HOST}/api/requests?limit=2&cursor=tampered.cursor`, {
    headers: { ...edgeHeaders("GET", "/api/requests"), authorization: `Bearer ${admTok}` },
  }),
  env,
);
assert.equal(rBadCursor.status, 400);

console.log("PASS: Cursor pagination verified for /api/requests, /api/return-requests, /api/notifications, /api/purchase-orders, /api/activity-logs");
