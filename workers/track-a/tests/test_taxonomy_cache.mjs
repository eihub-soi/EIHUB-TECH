import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import worker from "../src/index.ts";
import { clearRateLimitBucketsForTests } from "../src/rate_limit.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, "../migrations");
const db = new DatabaseSync(":memory:");
for (const file of fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
  const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
  for (const stmt of sql.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)) {
    try { db.exec(stmt); } catch (err) {
      if (!String(err?.message || "").includes("duplicate column name")) throw err;
    }
  }
}

let d1TaxonomyQueryCount = 0;
function trackTaxonomySql(sql) {
  if (/FROM\s+(departments|academic_years|batches|inventory_categories|inventory_units)\b/i.test(sql)) {
    d1TaxonomyQueryCount++;
  }
}
const d1 = {
  prepare(sql) {
    let bound = [];
    return {
      bind(...args) { bound = args; return this; },
      async first() { trackTaxonomySql(sql); const r = db.prepare(sql).get(...bound); return r === undefined ? null : r; },
      async all() { trackTaxonomySql(sql); return { results: db.prepare(sql).all(...bound), success: true, meta: { changes: 0 } }; },
      async run() { trackTaxonomySql(sql); const i = db.prepare(sql).run(...bound); return { success: true, meta: { changes: i.changes ?? 0 } }; },
    };
  },
  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  },
};

const kvStore = new Map();
const kv = {
  async get(k, type) {
    const v = kvStore.get(k);
    if (!v) return null;
    return type === "json" ? JSON.parse(v) : v;
  },
  async put(k, v) { kvStore.set(k, String(v)); },
  async delete(k) { kvStore.delete(k); },
  async getWithMetadata() { return { value: null, metadata: null }; },
};

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
const kid = "test-kid-cache";
const signingKey = "test-edge-key-cache-0123456789ab";
const projectId = "eihub-track-a-staging";
const nowSec = Math.floor(Date.now() / 1000);

function makeJwt(uid, email) {
  const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const header = b64u({ alg: "RS256", typ: "JWT", kid });
  const payload = b64u({
    iss: `https://securetoken.google.com/${projectId}`,
    aud: projectId,
    sub: uid,
    user_id: uid,
    email,
    email_verified: true,
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey).toString("base64url");
  return `${header}.${payload}.${sig}`;
}

const now = new Date().toISOString();
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'admin', 'EIE', 1, ?, ?)").run("adm_1", "fb_uid_adm_1", "admin@kgkite.ac.in", "Admin", now, now);
db.prepare("INSERT INTO departments (id, name, normalized_name, is_active, created_at, updated_at) VALUES ('dept_1', 'EIE', 'eie', 1, ?, ?)").run(now, now);

const env = {
  DB: d1,
  FILES_KV: kv,
  ENVIRONMENT: "staging",
  FIREBASE_PROJECT_ID: projectId,
  FIREBASE_API_KEY: "test-key",
  ALLOWED_ORIGINS: "http://localhost:5173",
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_SIGNING_KEY: signingKey,
  R2_ENABLED: "false",
};

const origFetch = globalThis.fetch;
globalThis.fetch = async (input) => {
  const url = typeof input === "string" ? input : input.url;
  if (url.includes("googleapis.com") && url.includes("jwk")) {
    return new Response(JSON.stringify({ keys: [{ ...jwk, kid, alg: "RS256", use: "sig" }] }), { status: 200 });
  }
  if (url.includes("identitytoolkit.googleapis.com") && url.includes("accounts:lookup")) {
    return new Response(JSON.stringify({ users: [{ localId: "fb_uid_adm_1", validSince: String(nowSec - 100) }] }), { status: 200 });
  }
  throw new Error(`Unexpected fetch: ${url}`);
};

async function callApi(method, pathStr, token, bodyObj) {
  const urlObj = new URL(`http://localhost:5173${pathStr}`);
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const host = "localhost";
  const sig = crypto.createHmac("sha256", signingKey).update(`${method}|${urlObj.pathname}|${host}|${ts}|${nonce}`).digest("hex");
  const headers = {
    origin: "http://localhost:5173",
    "x-edge-host": host,
    "x-edge-timestamp": ts,
    "x-edge-nonce": nonce,
    "x-edge-signature": sig,
    "content-type": "application/json",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  return worker.fetch(new Request(urlObj.toString(), { method, headers, body: bodyObj ? JSON.stringify(bodyObj) : undefined }), env);
}

try {
  clearRateLimitBucketsForTests();
  const tok = makeJwt("fb_uid_adm_1", "admin@kgkite.ac.in");

  // 1. Cache miss -> populates KV
  d1TaxonomyQueryCount = 0;
  const r1 = await callApi("GET", "/api/public/academic-options");
  assert.equal(r1.status, 200);
  const j1 = await r1.json();
  assert.ok(j1.departments.length >= 1);
  assert.ok(d1TaxonomyQueryCount > 0);
  assert.ok(kvStore.has("cache:public:academic-options"));

  // 2. Cache hit -> 0 taxonomy D1 queries
  d1TaxonomyQueryCount = 0;
  const r2 = await callApi("GET", "/api/public/academic-options");
  assert.equal(r2.status, 200);
  assert.equal(d1TaxonomyQueryCount, 0, "Cached academic-options must not hit taxonomy D1 tables");

  // 3. Mutation invalidates cache immediately
  const rPost = await callApi("POST", "/api/departments", tok, { name: "CSE" });
  assert.equal(rPost.status, 200);
  assert.equal(kvStore.has("cache:public:academic-options"), false, "Department POST must invalidate academic-options cache");

  // 4. Next read sees updated data
  const r3 = await callApi("GET", "/api/public/academic-options");
  const j3 = await r3.json();
  assert.equal(j3.departments.length, j1.departments.length + 1);

  // 5. Categories cache hit & invalidation
  await callApi("GET", "/api/categories?active_only=true", tok);
  assert.ok(kvStore.has("cache:categories:active"));
  const rCatPost = await callApi("POST", "/api/categories", tok, { name: "Oscilloscopes" });
  assert.equal(rCatPost.status, 201);
  assert.equal(kvStore.has("cache:categories:active"), false);

  console.log("ALL TAXONOMY CACHE HIT, MISS & INVALIDATION TESTS PASSED");
} finally {
  globalThis.fetch = origFetch;
}
