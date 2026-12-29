import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";
import { clearRateLimitBucketsForTests } from "../src/rate_limit.ts";

const SIGNING_KEY = "dev-kv-unit-hmac-key-0000000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";
const HOST = "staging-eihub.test";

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
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'admin', 1, ?, ?)").run(
  "prof_adm", "uid_adm", "adm@kgkite.ac.in", "Admin", now, now,
);
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'student', 1, ?, ?)").run(
  "prof_stu", "uid_stu", "stu@kgkite.ac.in", "Student", now, now,
);

class MockKV {
  constructor() { this.map = new Map(); }
  async put(key, val, opts = {}) { this.map.set(key, { buf: new Uint8Array(val), metadata: opts.metadata || {} }); }
  async getWithMetadata(key) {
    const entry = this.map.get(key);
    if (!entry) return { value: null, metadata: null };
    return { value: entry.buf.buffer.slice(entry.buf.byteOffset, entry.buf.byteOffset + entry.buf.byteLength), metadata: entry.metadata };
  }
  async get(key) { const e = await this.getWithMetadata(key); return e.value; }
  async delete(key) { this.map.delete(key); }
}

const d1 = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    return {
      args: [],
      bind(...params) { this.args = params; return this; },
      async first() { return stmt.get(...this.args) ?? null; },
      async all() { return { results: stmt.all(...this.args) }; },
      async run() { return { meta: { changes: Number(stmt.run(...this.args).changes ?? 0) } }; },
    };
  },
  async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
};

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "kv-unit-kid";

function makeJwt(uid, email) {
  const nowSec = Math.floor(Date.now() / 1000);
  const h = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "kv-unit-kid" })).toString("base64url");
  const p = Buffer.from(JSON.stringify({ iss: `https://securetoken.google.com/${PROJECT_ID}`, aud: PROJECT_ID, uid, sub: uid, email, email_verified: true, iat: nowSec, exp: nowSec + 3600 })).toString("base64url");
  const sig = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privateKey).toString("base64url");
  return `${h}.${p}.${sig}`;
}

function signEdge(method, pathOnly) {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method}|${pathOnly}|${HOST}|${ts}|${nonce}`).digest("hex");
  return { "x-edge-host": HOST, "x-edge-timestamp": ts, "x-edge-nonce": nonce, "x-edge-signature": sig };
}

clearJwksCache();
clearRateLimitBucketsForTests();

const kv = new MockKV();
const env = { DB: d1, FILES_KV: kv, ENVIRONMENT: "development", FIREBASE_PROJECT_ID: PROJECT_ID, EDGE_SIGNING_KEY: SIGNING_KEY, EDGE_REQUIRE_SIGNATURE: "true", DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }) };
const admTok = makeJwt("uid_adm", "adm@kgkite.ac.in");
const stuTok = makeJwt("uid_stu", "stu@kgkite.ac.in");
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);

// 1. Student cannot upload (403)
{
  const fd = new FormData();
  fd.append("file", new Blob([png], { type: "image/png" }), "test.png");
  const res = await worker.fetch(new Request(`https://${HOST}/api/storage/upload`, { method: "POST", headers: { ...signEdge("POST", "/api/storage/upload"), authorization: `Bearer ${stuTok}` }, body: fd }), env);
  assert.equal(res.status, 403);
}

// 2. Non-image executable bytes rejected (400)
{
  const fd = new FormData();
  fd.append("file", new Blob([new TextEncoder().encode("<script>alert(1)</script>")], { type: "image/png" }), "bad.png");
  const res = await worker.fetch(new Request(`https://${HOST}/api/storage/upload`, { method: "POST", headers: { ...signEdge("POST", "/api/storage/upload"), authorization: `Bearer ${admTok}` }, body: fd }), env);
  assert.equal(res.status, 400);
}

// 3. Valid PNG upload -> KV stored -> download 200 -> missing key 404
{
  const fd = new FormData();
  fd.append("file", new Blob([png], { type: "image/png" }), "ok.png");
  const up = await worker.fetch(new Request(`https://${HOST}/api/storage/upload`, { method: "POST", headers: { ...signEdge("POST", "/api/storage/upload"), authorization: `Bearer ${admTok}` }, body: fd }), env);
  assert.equal(up.status, 201);
  const upJson = await up.json();
  assert.ok(upJson.url.startsWith("/api/storage/files/"));

  const dl = await worker.fetch(new Request(`https://${HOST}${upJson.url}`, { headers: { ...signEdge("GET", upJson.url), authorization: `Bearer ${admTok}` } }), env);
  assert.equal(dl.status, 200);
  assert.equal((await dl.arrayBuffer()).byteLength, png.length);

  const missing = await worker.fetch(new Request(`https://${HOST}/api/storage/files/does-not-exist.png`, { headers: { ...signEdge("GET", "/api/storage/files/does-not-exist.png"), authorization: `Bearer ${admTok}` } }), env);
  assert.equal(missing.status, 404);
}

console.log("ALL KV STORAGE UPLOAD & DOWNLOAD TESTS PASSED");
