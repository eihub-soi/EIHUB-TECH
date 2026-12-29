import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";

const __workerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mig = (f) => path.join(__workerDir, "migrations", f);
const SCHEMA_PATH = mig("0001_track_a_local_schema.sql");
const PROJECT_ID = "synthetic-track-a-dev";
const HOST = "staging-eihub.test";

const db = new DatabaseSync(":memory:");
db.exec(fs.readFileSync(SCHEMA_PATH, "utf8"));
db.exec(fs.readFileSync(mig("0004_multi_item_requests_partial_returns.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0006_departments_and_academic_years.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0009_batch_management.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0011_components_is_active.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0012_stock_entries_history.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0013_stock_entries_grouping.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0014_single_institution_cleanup.sql"), "utf8"));

const tsIso = "2026-01-01T00:00:00Z";
const insertProfile = db.prepare(
  "INSERT OR REPLACE INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
);
insertProfile.run("prof_fac", "uid_fac", "fac@kgkite.ac.in", "Faculty One", "faculty", 1, tsIso, tsIso);
insertProfile.run("prof_stu", "uid_stu", "stu@kgkite.ac.in", "Student One", "student", 1, tsIso, tsIso);

function wrapD1(sqliteDb) {
  return {
    prepare(sql) {
      let stmt;
      try { stmt = sqliteDb.prepare(sql); } catch (e) { console.error("SQL PREPARE ERR:", sql, e.message); throw e; }
      return {
        args: [],
        bind(...params) {
          this.args = params.map((p) => (p === undefined ? null : p));
          return this;
        },
        async first() { try { try { return stmt.get(...this.args) ?? null; } catch (e) { console.error("SQL ERR:", sql, e.message); throw e; } } catch (e) { console.error("SQL first err:", sql, e); throw e; } },
        async all() { try { try { return { results: stmt.all(...this.args) }; } catch (e) { console.error("SQL ERR:", sql, e.message); throw e; } } catch (e) { console.error("SQL all err:", sql, e); throw e; } },
        async run() { try { try { return { meta: { changes: stmt.run(...this.args).changes } }; } catch (e) { console.error("SQL ERR:", sql, e.message); throw e; } } catch (e) { console.error("SQL run err:", sql, e); throw e; } },
      };
    },
    async batch(statements) {
      const results = [];
      for (const s of statements) {
        results.push(await s.run());
      }
      return results;
    },
  };
}

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "comp-status-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

function makeJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: jwk.kid })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    sub: uid,
    uid,
    email,
    email_verified: true,
    iat: now,
    exp: now + 3600,
  })).toString("base64url");
  const data = `${header}.${payload}`;
  const sig = crypto.sign("RSA-SHA256", Buffer.from(data), privPem).toString("base64url");
  return `${data}.${sig}`;
}

const SIGNING_KEY = "dev-comp-status-hmac-key-000000000000000";

function edgeHeaders(method, urlPath, host = HOST) {
  const ts = Math.floor(Date.now() / 1000);
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method}|${urlPath}|${host}|${ts}|${nonce}`).digest("hex");
  return { "x-edge-host": host, "x-edge-timestamp": String(ts), "x-edge-nonce": nonce, "x-edge-signature": sig };
}

const env = {
  ENVIRONMENT: "development",
  DB: wrapD1(db),
  FIREBASE_PROJECT_ID: PROJECT_ID,
  EDGE_SIGNING_KEY: SIGNING_KEY,
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  CURSOR_SIGNING_KEY: "dev-cursor-key-0000000000000000000000",
  DISABLE_EMAIL_SENDING: "true",
  FILES_KV: { async get() { return null; }, async put() {}, async delete() {} },
};

async function callWorker(method, path, token, body) {
  const pathname = path.split("?")[0];
  const headers = {
    ...edgeHeaders(method, pathname),
    Authorization: `Bearer ${token}`,
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const req = new Request(`https://${HOST}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await worker.fetch(req, env, { waitUntil() {} });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: res.status, json };
}

clearJwksCache();
const facToken = makeJwt("uid_fac", "fac@kgkite.ac.in");
const stuToken = makeJwt("uid_stu", "stu@kgkite.ac.in");

// 1. Faculty creates component
const created = await callWorker("POST", "/api/components", facToken, {
  name: "ESP32 DevKit V1",
  category: "Microcontrollers",
  description: "Wi-Fi + BLE MCU",
  total_stock: 10,
  available_stock: 10,
  cabinet: "Lab A",
  shelf: "Shelf 2",
});
assert.equal(created.status, 201, JSON.stringify(created.json));
assert.equal(created.json.is_active, true);
const compId = created.json.id;

// 2. Student cannot toggle status
const stuToggle = await callWorker("PATCH", `/api/components/${compId}/status`, stuToken, { is_active: false });
assert.equal(stuToggle.status, 403);

// 3. Faculty disables component
const disabled = await callWorker("PATCH", `/api/components/${compId}/status`, facToken, { is_active: false });
assert.equal(disabled.status, 200);
assert.equal(disabled.json.is_active, false);
assert.equal(disabled.json.total_stock, 10);
assert.equal(disabled.json.available_stock, 10);

// 4. Student cannot see disabled component in unpaginated, paginated, or cursor-paginated lists
const stuListAll = await callWorker("GET", "/api/components", stuToken);
assert.equal(stuListAll.status, 200);
assert.equal(stuListAll.json.items.some((c) => c.id === compId), false);

const stuListPage = await callWorker("GET", "/api/components?page=1&limit=10", stuToken);
assert.equal(stuListPage.status, 200);
assert.equal(stuListPage.json.items.some((c) => c.id === compId), false);

const stuListCursor = await callWorker("GET", "/api/components?limit=10", stuToken);
assert.equal(stuListCursor.status, 200);
assert.equal(stuListCursor.json.items.some((c) => c.id === compId), false);

// 5. Student direct API access is blocked
const stuDirect = await callWorker("GET", `/api/components/${compId}`, stuToken);
assert.equal(stuDirect.status, 403);

// 6. Student cannot submit a request for disabled component
const stuReq = await callWorker("POST", "/api/requests/submit", stuToken, {
  items: [{ component_id: compId, quantity: 1 }],
  notes: "Test disabled request",
});
assert.equal(stuReq.status, 400);
assert.match(stuReq.json.detail || stuReq.json.error || "", /disabled/i);

// 7. Faculty still sees disabled component in list and can filter by status
const facList = await callWorker("GET", "/api/components", facToken);
assert.equal(facList.status, 200);
const facItem = facList.json.items.find((c) => c.id === compId);
assert.ok(facItem);
assert.equal(facItem.is_active, false);
assert.equal(facItem.total_stock, 10);

const facDisabledOnly = await callWorker("GET", "/api/components?status=disabled&page=1&limit=10", facToken);
assert.equal(facDisabledOnly.status, 200);
assert.equal(facDisabledOnly.json.items.some((c) => c.id === compId), true);

const facEnabledOnly = await callWorker("GET", "/api/components?status=enabled&page=1&limit=10", facToken);
assert.equal(facEnabledOnly.status, 200);
assert.equal(facEnabledOnly.json.items.some((c) => c.id === compId), false);

// Student cannot bypass disabled filter with ?status=disabled
const stuBypass = await callWorker("GET", "/api/components?status=disabled", stuToken);
assert.equal(stuBypass.status, 200);
assert.equal(stuBypass.json.items.some((c) => c.id === compId), false);

// 8. Faculty re-enables component
const enabled = await callWorker("PATCH", `/api/components/${compId}/status`, facToken, { is_active: true });
assert.equal(enabled.status, 200);
assert.equal(enabled.json.is_active, true);

// 9. Student can see and request component again
const stuListAfter = await callWorker("GET", "/api/components", stuToken);
assert.equal(stuListAfter.status, 200);
assert.equal(stuListAfter.json.items.some((c) => c.id === compId), true);

const stuReqAfter = await callWorker("POST", "/api/requests/submit", stuToken, {
  items: [{ component_id: compId, quantity: 1 }],
  notes: "Test enabled request",
});
assert.equal(stuReqAfter.status, 201);

console.log("PASS: component enable/disable workflow and enforcement verified");
