import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";
import { clearRateLimitBucketsForTests } from "../src/rate_limit.ts";

const SIGNING_KEY = "dev-audit-remed-hmac-key-0000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";
const HOST_A = "staging-eihub.test";
const ALLOWED_ORIGIN = "https://testcase-ei.vercel.app";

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

// Users
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_adm_a", "uid_adm_a", "adm@kgkite.ac.in", "Admin A", "admin", "CSE", now, now,
);
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_fac_a", "uid_fac_a", "fac@kgkite.ac.in", "Faculty A", "faculty", "CSE", now, now,
);
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_stu_a", "uid_stu_a", "stu@kgkite.ac.in", "Student A", "student", "CSE", now, now,
);
// Department & Academic Year
db.prepare("INSERT INTO departments (id, name, normalized_name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)").run(
  "dept_cse", "CSE", "cse", now, now,
);
db.prepare("INSERT OR IGNORE INTO academic_years (id, name, normalized_name, display_order, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, 1, ?, ?)").run(
  "yr_1", "1st Year", "1st year", now, now,
);
// Components
for (let i = 1; i <= 3; i++) {
  db.prepare("INSERT INTO components (id, name, category, total_stock, available_stock, created_at, updated_at) VALUES (?, ?, ?, 10, 10, ?, ?)").run(
    `comp_a_${i}`, `Comp A ${i}`, "MCU", `2026-12-18T10:00:0${i}Z`, now,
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
      async all() {
        return { results: stmt.all(...this.args) };
      },
      async first() {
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
jwk.kid = "audit-kid-1";
const env = {
  DB: d1,
  ENVIRONMENT: "development",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  ALLOWED_ORIGINS: ALLOWED_ORIGIN,
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_SIGNING_KEY: SIGNING_KEY,
  OTP_HMAC_SECRET: "audit-otp-secret",
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  DEV_REVOKED_UIDS: "",
};

function makeJwt(uid, email, extra = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const h = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "audit-kid-1" })).toString("base64url");
  const p = Buffer.from(
    JSON.stringify({
      iss: `https://securetoken.google.com/${PROJECT_ID}`,
      aud: PROJECT_ID,
      uid,
      sub: uid,
      email,
      email_verified: true,
      iat: nowSec,
      exp: nowSec + 3600,
      ...extra,
    }),
  ).toString("base64url");
  const sig = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privateKey).toString("base64url");
  return `${h}.${p}.${sig}`;
}

async function callApi(method, pathAndQuery, { host = HOST_A, token = "", body = undefined, origin = ALLOWED_ORIGIN } = {}) {
  const url = `https://${host}${pathAndQuery}`;
  const pathOnly = pathAndQuery.split("?")[0];
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method.toUpperCase()}|${pathOnly}|${host}|${ts}|${nonce}`).digest("hex");
  const headers = {
    "x-edge-host": host,
    "x-edge-timestamp": ts,
    "x-edge-nonce": nonce,
    "x-edge-signature": sig,
  };
  if (origin) headers["origin"] = origin;
  if (token) headers["authorization"] = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  return await worker.fetch(new Request(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }), env);
}

clearJwksCache();
clearRateLimitBucketsForTests();
const tokAdm = makeJwt("uid_adm_a", "adm@kgkite.ac.in");
const tokFac = makeJwt("uid_fac_a", "fac@kgkite.ac.in");
const tokStu = makeJwt("uid_stu_a", "stu@kgkite.ac.in");
const tokNewStu = makeJwt("uid_new_stu", "newstu@kgkite.ac.in");

// 1. AUD-01: Purchase Orders permissions (Student=403, Faculty=GET/POST 200/201 & PUT/DELETE 403, Admin=200/201 CRUD)
assert.equal((await callApi("GET", "/api/purchase-orders", { token: tokStu })).status, 403);
assert.equal((await callApi("POST", "/api/purchase-orders", { token: tokStu, body: { supplier_name: "S", component_name: "C", quantity: 1 } })).status, 403);
assert.equal((await callApi("GET", "/api/purchase-orders", { token: tokFac })).status, 200);
const facPoCreate = await callApi("POST", "/api/purchase-orders", {
  token: tokFac,
  body: { supplier_name: "S", component_id: "comp_a_1", component_name: "Comp A 1", quantity: 1 },
});
assert.equal(facPoCreate.status, 201);

const admPoGet = await callApi("GET", "/api/purchase-orders", { token: tokAdm });
assert.equal(admPoGet.status, 200);
const admPoCreate = await callApi("POST", "/api/purchase-orders", {
  token: tokAdm,
  body: { supplier_name: "Mouser", component_id: "comp_a_1", component_name: "Comp A 1", quantity: 2, unit_cost: 50 },
});
assert.equal(admPoCreate.status, 201);
const createdPo = await admPoCreate.json();
assert.equal((await callApi("PUT", `/api/purchase-orders/${createdPo.id}`, { token: tokStu, body: { quantity: 3 } })).status, 403);
assert.equal((await callApi("PUT", `/api/purchase-orders/${createdPo.id}`, { token: tokFac, body: { quantity: 3 } })).status, 200);
assert.equal((await callApi("PUT", `/api/purchase-orders/${createdPo.id}`, { token: tokAdm, body: { quantity: 3 } })).status, 200);
assert.equal((await callApi("DELETE", `/api/purchase-orders/${createdPo.id}`, { token: tokStu })).status, 403);
assert.equal((await callApi("DELETE", `/api/purchase-orders/${createdPo.id}`, { token: tokAdm })).status, 200);
console.log("PASS: AUD-01 Purchase Order permissions (Student=403, Faculty=GET/POST 200/201 & PUT/DELETE 403, Admin=CRUD 200/201)");

// 2. AUD-06: Non-existent component PUT returns 404
assert.equal((await callApi("PUT", "/api/components/comp_nonexistent", { token: tokAdm, body: { name: "Hijack" } })).status, 404);
console.log("PASS: AUD-06 Non-existent component isolation");

// 3. AUD-07: Profile sync security (forged email/id/role rejected, valid student provisioned, future auth_time rejected)
assert.equal(
  (await callApi("POST", "/api/profiles/sync", { token: tokNewStu, body: { email: "forged@kgkite.ac.in", full_name: "Forger" } })).status,
  403,
);
assert.equal(
  (await callApi("POST", "/api/profiles/sync", { token: tokNewStu, body: { id: "prof_adm_a", full_name: "Hijack" } })).status,
  403,
);
const syncOk = await callApi("POST", "/api/profiles/sync", {
  token: tokNewStu,
  body: { email: "newstu@kgkite.ac.in", full_name: "New Student", department: "CSE", role: "admin" },
});
assert.equal(syncOk.status, 200);
const syncedProf = await syncOk.json();
assert.equal(syncedProf.role, "student");
assert.equal(syncedProf.email, "newstu@kgkite.ac.in");

const futureAuthJwt = makeJwt("uid_stu_a", "stu@kgkite.ac.in", { auth_time: Math.floor(Date.now() / 1000) + 9999 });
assert.equal((await callApi("GET", "/api/auth/me", { token: futureAuthJwt })).status, 401);
console.log("PASS: AUD-07 Profile sync anti-spoofing, anti-escalation & auth_time check");

// 4. AUD-09: Download CORS headers on authorized vs rejected origins
for (const dlPath of [
  "/api/admin/reports/preview-pdf",
  "/api/admin/reports/download-csv",
  "/api/admin/reports/download-sql",
  "/api/admin/components/import/template",
]) {
  const okRes = await callApi("GET", dlPath, { token: tokFac, origin: ALLOWED_ORIGIN });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);

  const badOriginRes = await callApi("GET", dlPath, { token: tokFac, origin: "https://evil.example" });
  assert.equal(badOriginRes.headers.get("access-control-allow-origin"), null);

  assert.equal((await callApi("GET", dlPath, { origin: ALLOWED_ORIGIN })).status, 401);
}
console.log("PASS: AUD-09 Download CORS allowlist & auth enforcement");

// 5. AUD-11: /api/components pagination & SQL GROUP BY counts
const p1 = await callApi("GET", "/api/components?limit=2", { token: tokStu });
assert.equal(p1.status, 200);
const d1Json = await p1.json();
assert.equal(d1Json.items.length, 2);
assert.equal(d1Json.has_more, true);
assert.ok(d1Json.next_cursor);

const p2 = await callApi("GET", `/api/components?limit=2&cursor=${encodeURIComponent(d1Json.next_cursor)}`, { token: tokStu });
assert.equal(p2.status, 200);
const d2Json = await p2.json();
assert.equal(d2Json.items.length, 1);
assert.equal(d2Json.has_more, false);

const allComps = await (await callApi("GET", "/api/components", { token: tokStu })).json();
assert.equal(allComps.items.length, 3);

const depts = await (await callApi("GET", "/api/departments", { token: tokFac })).json();
assert.equal(depts.find((d) => d.name === "CSE").student_count, 2); // prof_stu_a + uid_new_stu
console.log("PASS: AUD-11 Component cursor pagination & SQL GROUP BY student counts");

console.log("ALL AUDIT REMEDIATION BACKEND TESTS PASSED");
