import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";

const BAK_PATH = path.resolve(import.meta.dirname, "../../../backups/ei-hub-soi-backup-2026-12-18.sql");
const SIGNING_KEY = "dev-gate3-hmac-key-0000000000000000000000";
const CRON_SECRET = "dev-gate3-cron-secret-00000000";
const PROJECT_ID = "synthetic-track-a-dev";

const db = new DatabaseSync(":memory:");
const ddlOnly = fs
  .readFileSync(BAK_PATH, "utf8")
  .split(/\r?\n/)
  .filter((line) => !line.startsWith("INSERT ") && !line.startsWith("PRAGMA "))
  .join("\n");
db.exec(ddlOnly);
db.prepare("INSERT INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, 'active', '2026-01-01', '2026-01-01')").run("tenant_kgisl_eihub", "kgisl", "KGISL");
db.prepare("INSERT INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, 'tok', '2026-01-01', '2026-01-01')").run("dom_prod", "tenant_kgisl_eihub", "testcase-ei.vercel.app");

// 1. Exhaustive SQL prepare() verification against exact restored ei-hub-soi schema
const srcDir = path.resolve(import.meta.dirname, "../src");
const files = fs.readdirSync(srcDir).filter((f) => f.endsWith(".ts"));
const sqlRegex = /"(SELECT\s+[^"]+|INSERT\s+[^"]+|UPDATE\s+[^"]+|DELETE\s+[^"]+)"|`(SELECT\s+[^`]+|INSERT\s+[^`]+|UPDATE\s+[^`]+|DELETE\s+[^`]+)`/g;
let preparedOk = 0;
const prepareErrors = [];

for (const f of files) {
  const text = fs.readFileSync(path.join(srcDir, f), "utf8");
  let m;
  while ((m = sqlRegex.exec(text)) !== null) {
    const raw = (m[1] || m[2]).replace(/\s+/g, " ").trim();
    if (raw.includes("${")) continue;
    if (raw.startsWith("INSERT must explicitly")) continue;
    try {
      db.prepare(raw);
      preparedOk++;
    } catch (err) {
      prepareErrors.push({ file: f, sql: raw, error: err.message });
    }
  }
}
assert.equal(prepareErrors.length, 0, `Prepare errors against ei-hub-soi: ${JSON.stringify(prepareErrors)}`);

// 2. End-to-end Worker workflow simulation against restored ei-hub-soi schema (in-memory only)
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "gate3-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

function b64u(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}
function makeJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "gate3-kid" });
  const p = b64u({ iss: `https://securetoken.google.com/${PROJECT_ID}`, aud: PROJECT_ID, uid, sub: uid, email, iat: now, exp: now + 3600 });
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privPem).toString("base64url");
  return `${h}.${p}.${s}`;
}
function signEdge(method, p, host = "testcase-ei.vercel.app") {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method.toUpperCase()}|${p}|${host}|${ts}|${nonce}`).digest("hex");
  return { "x-tenant-host": host, "x-tenant-host-ts": ts, "x-tenant-host-nonce": nonce, "x-tenant-host-sig": sig };
}

// Seed synthetic test admin & component inside disposable in-memory copy
db.exec(`
  INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at)
  VALUES ('prof_g3_adm', 'tenant_kgisl_eihub', 'uid_g3_adm', 'g3admin@kgkite.ac.in', 'G3 Admin', 'admin', 1, '2026-01-01', '2026-01-01');
  INSERT INTO components (id, tenant_id, name, category, total_stock, available_stock, created_at, updated_at)
  VALUES ('comp_g3_1', 'tenant_kgisl_eihub', 'G3 Probe Sensor', 'Sensors', 10, 10, '2026-01-01', '2026-01-01');
`);

const d1Wrapper = {
  prepare(sql) {
    return {
      params: [],
      bind(...args) {
        this.params = args;
        return this;
      },
      async first() {
        const row = db.prepare(sql).get(...this.params);
        return row ? { ...row } : null;
      },
      async all() {
        return { results: db.prepare(sql).all(...this.params).map((r) => ({ ...r })) };
      },
      async run() {
        const info = db.prepare(sql).run(...this.params);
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

const env = {
  DB: d1Wrapper,
  ENVIRONMENT: "test",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  FIREBASE_API_KEY: "test-api-key",
  EDGE_TENANT_SIGNING_KEY: SIGNING_KEY,
  EDGE_REQUIRE_SIGNATURE: "true",
  CRON_SECRET,
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  ALLOWED_ORIGINS: "https://testcase-ei.vercel.app",
};

const origFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).includes("accounts:lookup")) {
    return new Response(JSON.stringify({ users: [{ localId: "uid_g3_adm", validSince: "1" }] }), { status: 200 });
  }
  return origFetch(url, init);
};

try {
  const tok = makeJwt("uid_g3_adm", "g3admin@kgkite.ac.in");

  // Submit request -> verify -> approve -> return-request -> return-process
  const rSub = await worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/requests/submit", {
      method: "POST",
      headers: { ...signEdge("POST", "/api/requests/submit"), authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ purpose: "Gate 3 Lab", items: [{ component_id: "comp_g3_1", quantity: 2 }] }),
    }),
    env,
  );
  assert.equal(rSub.status, 201);
  const subBody = await rSub.json();

  const rVer = await worker.fetch(
    new Request(`https://testcase-ei.vercel.app/api/requests/verify/${subBody.request_code}`, {
      headers: signEdge("GET", `/api/requests/verify/${subBody.request_code}`),
    }),
    env,
  );
  assert.equal(rVer.status, 200);
  assert.equal((await rVer.json()).request.purpose, "Gate 3 Lab");

  assert.equal((await worker.fetch(new Request(`https://testcase-ei.vercel.app/api/requests/${subBody.id}/approve`, { method: "POST", headers: { ...signEdge("POST", `/api/requests/${subBody.id}/approve`), authorization: `Bearer ${tok}` } }), env)).status, 200);
  assert.equal((await worker.fetch(new Request(`https://testcase-ei.vercel.app/api/requests/${subBody.id}/return-request`, { method: "POST", headers: { ...signEdge("POST", `/api/requests/${subBody.id}/return-request`), authorization: `Bearer ${tok}` } }), env)).status, 200);
  assert.equal((await worker.fetch(new Request(`https://testcase-ei.vercel.app/api/requests/${subBody.id}/return-process`, { method: "POST", headers: { ...signEdge("POST", `/api/requests/${subBody.id}/return-process`), authorization: `Bearer ${tok}` } }), env)).status, 200);

  // PO create -> update -> import confirm
  const rPo = await worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/purchase-orders", {
      method: "POST",
      headers: { ...signEdge("POST", "/api/purchase-orders"), authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ po_number: "PO-G3-1", supplier_name: "G3 Supplier", component_id: "comp_g3_1", component_name: "G3 Board", quantity: 5, unit_cost: 100 }),
    }),
    env,
  );
  assert.equal(rPo.status, 201);
  const poBody = await rPo.json();

  assert.equal((await worker.fetch(new Request(`https://testcase-ei.vercel.app/api/purchase-orders/${poBody.id}`, { method: "PUT", headers: { ...signEdge("PUT", `/api/purchase-orders/${poBody.id}`), authorization: `Bearer ${tok}`, "content-type": "application/json" }, body: JSON.stringify({ status: "received" }) }), env)).status, 200);

  const rImp = await worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/purchases/import/confirm", {
      method: "POST",
      headers: { ...signEdge("POST", "/api/purchases/import/confirm"), authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ po_number: "PO-G3-2", supplier_name: "G3 Import", items: [{ component_id: "comp_g3_1", quantity: 3, unit_cost: 25 }] }),
    }),
    env,
  );
  assert.equal(rImp.status, 200);

  // Activity log + SQL export
  assert.equal((await worker.fetch(new Request("https://testcase-ei.vercel.app/api/activity-logs", { method: "POST", headers: { ...signEdge("POST", "/api/activity-logs"), authorization: `Bearer ${tok}`, "content-type": "application/json" }, body: JSON.stringify({ action: "g3.test", entity_type: "system", entity_id: "1" }) }), env)).status, 201);
  assert.equal((await worker.fetch(new Request("https://testcase-ei.vercel.app/api/admin/reports/download-sql", { headers: { ...signEdge("GET", "/api/admin/reports/download-sql"), authorization: `Bearer ${tok}` } }), env)).status, 200);

  console.log(`PASS: Gate 3 full ei-hub-soi compatibility (${preparedOk} static SQL prepared, 0 errors, full workflows passed)`);
} finally {
  globalThis.fetch = origFetch;
  db.close();
}
