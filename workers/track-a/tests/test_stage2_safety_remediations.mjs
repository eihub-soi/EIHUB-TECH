import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";
import { clearRateLimitBucketsForTests } from "../src/rate_limit.ts";
import { buildTimestampCursor, parseTimestampPagination } from "../src/pagination.ts";

const SIGNING_KEY = "dev-stage2-remed-hmac-key-000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";
const HOST_A = "staging-eihub.test";
const ORIGIN = "https://testcase-ei.vercel.app";

const db = new DatabaseSync(":memory:");
const migDir = path.resolve(import.meta.dirname, "../migrations");
for (const f of fs.readdirSync(migDir).filter((n) => n.endsWith(".sql") && !n.startsWith("0002_")).sort()) {
  const sql = fs.readFileSync(path.join(migDir, f), "utf8");
  for (const stmt of sql.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)) {
    try { db.exec(stmt); } catch (err) {
      if (!String(err?.message || "").includes("duplicate column name")) throw err;
    }
  }
}

const now = "2026-12-18T12:00:00Z";
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_adm_a", "uid_adm_a", "adm@kgkite.ac.in", "Admin A", "admin", now, now,
);
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_fac_a", "uid_fac_a", "fac@kgkite.ac.in", "Faculty A", "faculty", now, now,
);
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_stu_a", "uid_stu_a", "stu@kgkite.ac.in", "Student A", "student", now, now,
);
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_del_target", "uid_del_target_12345", "del@kgkite.ac.in", "Del Target", "student", now, now,
);

for (let i = 1; i <= 3; i++) {
  const ts = `2026-12-18T10:00:0${i}Z`;
  db.prepare("INSERT INTO purchase_orders (id, po_number, supplier_name, component_name, quantity, total_cost, status, purchased_by, created_at) VALUES (?, ?, 'Mouser', 'Comp', 1, 10, 'completed', 'prof_adm_a', ?)").run(
    `po_${i}`, `PO-${i}`, ts,
  );
  db.prepare("INSERT INTO audit_logs (id, user_id, action, details, created_at) VALUES (?, 'prof_adm_a', 'test.act', '{}', ?)").run(
    `aud_${i}`, ts,
  );
  db.prepare("INSERT INTO account_deletion_jobs (op_id, profile_id, firebase_uid, status, created_at, updated_at) VALUES (?, ?, ?, 'completed', ?, ?)").run(
    `del_${i}`, `p_${i}`, `uid_${i}`, ts, ts,
  );
}

let failReturnRequestsQuery = false;
const d1 = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    return {
      args: [],
      bind(...params) {
        this.args = params.map((p) => (p === undefined ? null : p));
        return this;
      },
      async all() {
        return { results: stmt.all(...this.args) };
      },
      async first() {
        if (failReturnRequestsQuery && sql.includes("FROM return_requests")) {
          throw new Error("Simulated D1 return_requests failure");
        }
        return stmt.get(...this.args) ?? null;
      },
      async run() {
        const info = stmt.run(...this.args);
        return { meta: { changes: Number(info.changes ?? 0) } };
      },
    };
  },
  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  },
};

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "stage2-kid-1";
const env = {
  DB: d1,
  ENVIRONMENT: "development",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  ALLOWED_ORIGINS: ORIGIN,
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_SIGNING_KEY: SIGNING_KEY,
  OTP_HMAC_SECRET: "stage2-otp-secret",
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
};

function makeJwt(uid, email) {
  const nowSec = Math.floor(Date.now() / 1000);
  const h = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "stage2-kid-1" })).toString("base64url");
  const p = Buffer.from(JSON.stringify({ iss: `https://securetoken.google.com/${PROJECT_ID}`, aud: PROJECT_ID, uid, sub: uid, email, email_verified: true, iat: nowSec, exp: nowSec + 3600 })).toString("base64url");
  const sig = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privateKey).toString("base64url");
  return `${h}.${p}.${sig}`;
}

async function callApi(method, pathAndQuery, { host = HOST_A, token = "", body = undefined } = {}) {
  const pathOnly = pathAndQuery.split("?")[0];
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method.toUpperCase()}|${pathOnly}|${host}|${ts}|${nonce}`).digest("hex");
  const headers = { origin: ORIGIN, "x-edge-host": host, "x-edge-timestamp": ts, "x-edge-nonce": nonce, "x-edge-signature": sig };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  return worker.fetch(new Request(`https://${host}${pathAndQuery}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }), env);
}

clearJwksCache();
clearRateLimitBucketsForTests();
const tokAdmA = makeJwt("uid_adm_a", "adm@kgkite.ac.in");

// 1. Failed D1 history check aborts DELETE /api/profiles/:id without deleting profile
failReturnRequestsQuery = true;
const delFailRes = await callApi("DELETE", "/api/profiles/prof_del_target", { token: tokAdmA });
assert.equal(delFailRes.status, 500);
failReturnRequestsQuery = false;
assert.ok(db.prepare("SELECT id FROM profiles WHERE id = 'prof_del_target'").get(), "Profile must NOT be deleted when return_requests query fails");

// 2. Cursor pagination for POs, activity logs, account deletions
for (const ep of ["/api/purchase-orders", "/api/activity-logs", "/api/account-deletions"]) {
  const r1 = await callApi("GET", `${ep}?limit=2`, { token: tokAdmA });
  assert.equal(r1.status, 200);
  const j1 = await r1.json();
  assert.equal(j1.items.length, 2);
  assert.equal(j1.has_more, true);
  assert.ok(j1.next_cursor);
  const r2 = await callApi("GET", `${ep}?limit=2&cursor=${encodeURIComponent(j1.next_cursor)}`, { token: tokAdmA });
  assert.equal(r2.status, 200);
  const j2 = await r2.json();
  assert.equal(j2.items.length, 1);
  assert.equal(j2.has_more, false);
}

// 3. Empty import rejected with 400 before DB writes; 100-item import accepted
const comp100 = Array.from({ length: 100 }, (_, i) => ({ name: `ImpComp-${i}`, category: "MCU", total_stock: 5 }));
assert.equal((await callApi("POST", "/api/admin/components/import/confirm", { token: tokAdmA, body: { items: [] } })).status, 400);
assert.equal(db.prepare("SELECT COUNT(*) AS c FROM components").get().c, 0);
assert.equal((await callApi("POST", "/api/admin/components/import/confirm", { token: tokAdmA, body: { items: comp100 } })).status, 200);
assert.equal(db.prepare("SELECT COUNT(*) AS c FROM components").get().c, 100);

const poBefore = db.prepare("SELECT COUNT(*) AS c FROM purchase_orders").get().c;
assert.equal((await callApi("POST", "/api/purchases/import/confirm", { token: tokAdmA, body: { po_number: "PO-EMPTY", supplier_name: "S", items: [] } })).status, 400);
assert.equal(db.prepare("SELECT COUNT(*) AS c FROM purchase_orders").get().c, poBefore);
const po100 = Array.from({ length: 100 }, (_, i) => ({ name: `Item-${i}`, quantity: 1, unit_cost: 10 }));
assert.equal((await callApi("POST", "/api/purchases/import/confirm", { token: tokAdmA, body: { po_number: "PO-100", supplier_name: "S", items: po100 } })).status, 200);

// 4. pagination.ts fails closed in production if secret missing
await assert.rejects(
  () => parseTimestampPagination(new URL("https://x.test/api/requests"), "requests", { ENVIRONMENT: "production" }),
  /Cursor signing secret not configured/,
);
await assert.rejects(
  () => buildTimestampCursor("requests", now, "id1", { ENVIRONMENT: "production" }),
  /Cursor signing secret not configured/,
);

console.log("ALL STAGE 2 SAFETY REMEDIATION BACKEND TESTS PASSED");
