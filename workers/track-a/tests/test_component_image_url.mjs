import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";

const SCHEMA_PATH = "D:/EI-HUB-SECURE/backups/ei-hub-soi_pre_cutover_20261210_112701.sql";
const SIGNING_KEY = "dev-comp-img-hmac-key-000000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";
const HOST = "staging-eihub.test";
const OTHER_HOST = "other.local";

const db = new DatabaseSync(":memory:");
db.exec(fs.readFileSync(SCHEMA_PATH, "utf8"));

const tsIso = "2026-01-01T00:00:00Z";
db.prepare("INSERT OR IGNORE INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(
  "tenant_kgisl_eihub", "kgisl", "KGISL Synthetic", "active", tsIso, tsIso,
);
db.prepare("INSERT OR IGNORE INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)").run(
  "dom_kgisl", "tenant_kgisl_eihub", HOST, "tok_kgisl", tsIso, tsIso,
);
db.prepare("INSERT OR IGNORE INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(
  "tenant_other", "other", "Other Synthetic", "active", tsIso, tsIso,
);
db.prepare("INSERT OR IGNORE INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)").run(
  "dom_other", "tenant_other", OTHER_HOST, "tok_other", tsIso, tsIso,
);

const insertProfile = db.prepare(
  "INSERT OR REPLACE INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
);
insertProfile.run("prof_adm", "tenant_kgisl_eihub", "uid_adm", "adm@kgkite.ac.in", "Admin One", "admin", 1, tsIso, tsIso);
insertProfile.run("prof_fac", "tenant_kgisl_eihub", "uid_fac", "fac@kgkite.ac.in", "Faculty One", "faculty", 1, tsIso, tsIso);
insertProfile.run("prof_stu", "tenant_kgisl_eihub", "uid_stu", "stu@kgkite.ac.in", "Student One", "student", 1, tsIso, tsIso);
insertProfile.run("prof_other_adm", "tenant_other", "uid_other_adm", "oadm@other.edu", "Other Admin", "admin", 1, tsIso, tsIso);

function wrapD1(sqliteDb) {
  return {
    prepare(sql) {
      const stmt = sqliteDb.prepare(sql);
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
}

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "comp-img-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });
const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");

function signJwt(claims) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "comp-img-kid" });
  const p = b64u({ iss: `https://securetoken.google.com/${PROJECT_ID}`, aud: PROJECT_ID, iat: now, exp: now + 3600, ...claims });
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privPem).toString("base64url");
  return `${h}.${p}.${s}`;
}

function edgeHeaders(method, urlPath, host = HOST) {
  const ts = Math.floor(Date.now() / 1000);
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method}|${urlPath}|${host}|${ts}|${nonce}`).digest("hex");
  return { "x-tenant-host": host, "x-tenant-host-ts": String(ts), "x-tenant-host-nonce": nonce, "x-tenant-host-sig": sig };
}

const env = {
  ENVIRONMENT: "development",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  EDGE_TENANT_SIGNING_KEY: SIGNING_KEY,
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  DB: wrapD1(db),
  FILES_KV: { async get() { return null; }, async put() {}, async delete() {} },
};

clearJwksCache();

const admTok = signJwt({ uid: "uid_adm", sub: "uid_adm", email: "adm@kgkite.ac.in", email_verified: true });
const facTok = signJwt({ uid: "uid_fac", sub: "uid_fac", email: "fac@kgkite.ac.in", email_verified: true });
const stuTok = signJwt({ uid: "uid_stu", sub: "uid_stu", email: "stu@kgkite.ac.in", email_verified: true });
const otherAdmTok = signJwt({ uid: "uid_other_adm", sub: "uid_other_adm", email: "oadm@other.edu", email_verified: true });

// 1 & 2 & 7: Create with valid HTTPS image URL containing query parameters, retrieve and confirm identical
const httpsQueryUrl = "https://images.unsplash.com/photo-1608564697071-ddf911d81370?w=400&auto=format&fit=crop&q=80";
const rCreate = await worker.fetch(
  new Request(`https://${HOST}/api/components`, {
    method: "POST",
    headers: { ...edgeHeaders("POST", "/api/components"), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
    body: JSON.stringify({
      name: "Stage200 ESP32",
      category: "MCU",
      description: "Dual-core WiFi MCU",
      total_stock: 12,
      location: "Lab A, Shelf 2",
      image_url: httpsQueryUrl,
    }),
  }),
  env,
);
assert.equal(rCreate.status, 201);
const created = await rCreate.json();
assert.equal(created.image_url, httpsQueryUrl);
assert.equal(created.description, "Dual-core WiFi MCU");

// 14 & 15: Faculty inventory and Student browse both receive image_url
for (const tok of [facTok, stuTok]) {
  const rGet = await worker.fetch(
    new Request(`https://${HOST}/api/components?search=Stage200`, {
      headers: { ...edgeHeaders("GET", "/api/components"), authorization: `Bearer ${tok}` },
    }),
    env,
  );
  assert.equal(rGet.status, 200);
  const body = await rGet.json();
  const item = body.items.find((x) => x.id === created.id);
  assert.ok(item, "Created component must appear in GET /api/components");
  assert.equal(item.image_url, httpsQueryUrl);
  assert.equal(item.description, "Dual-core WiFi MCU");
}

// 3 & 8: Update image URL with URL-encoded characters
const encodedUrl = "https://cdn.example.org/boards/esp32%20devkit%20v1.png?label=A%26B";
const rUpd1 = await worker.fetch(
  new Request(`https://${HOST}/api/components/${created.id}`, {
    method: "PUT",
    headers: { ...edgeHeaders("PUT", `/api/components/${created.id}`), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
    body: JSON.stringify({ image_url: encodedUrl }),
  }),
  env,
);
assert.equal(rUpd1.status, 200);
const upd1 = await rUpd1.json();
assert.equal(upd1.image_url, encodedUrl);
assert.equal(upd1.updated, true);

// 4 & 16: Omit image_url during update -> preserve existing image_url and other fields
const rUpdOmit = await worker.fetch(
  new Request(`https://${HOST}/api/components/${created.id}`, {
    method: "PUT",
    headers: { ...edgeHeaders("PUT", `/api/components/${created.id}`), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
    body: JSON.stringify({ available_stock: 10 }),
  }),
  env,
);
assert.equal(rUpdOmit.status, 200);
const updOmit = await rUpdOmit.json();
assert.equal(updOmit.image_url, encodedUrl);
assert.equal(updOmit.available_stock, 10);
assert.equal(updOmit.name, "Stage200 ESP32");
assert.equal(updOmit.category, "MCU");
assert.equal(updOmit.total_stock, 12);
assert.equal(updOmit.description, "Dual-core WiFi MCU");

// 5: Clear image_url using empty string
const rUpdClear = await worker.fetch(
  new Request(`https://${HOST}/api/components/${created.id}`, {
    method: "PUT",
    headers: { ...edgeHeaders("PUT", `/api/components/${created.id}`), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
    body: JSON.stringify({ image_url: "" }),
  }),
  env,
);
assert.equal(rUpdClear.status, 200);
assert.equal((await rUpdClear.json()).image_url, "");

// 6: Save and retrieve a valid KV reference
const kvPath = "/api/storage/files/file_abc123";
const rUpdKv = await worker.fetch(
  new Request(`https://${HOST}/api/components/${created.id}`, {
    method: "PUT",
    headers: { ...edgeHeaders("PUT", `/api/components/${created.id}`), authorization: `Bearer ${facTok}`, "content-type": "application/json" },
    body: JSON.stringify({ image_url: kvPath }),
  }),
  env,
);
assert.equal(rUpdKv.status, 200);
assert.equal((await rUpdKv.json()).image_url, kvPath);

// 9, 10, 11, 12, 13: Reject unsafe & malformed URLs on both POST and PUT
const invalidUrls = [
  "javascript:alert(1)",
  "vbscript:msgbox(1)",
  "data:text/html,<script>alert(1)</script>",
  "//example.com/image.png",
  "not-a-valid-url",
  "http://insecure.example.com/img.png",
  "/api/storage/files/../secret",
];
for (const badUrl of invalidUrls) {
  const rBadPost = await worker.fetch(
    new Request(`https://${HOST}/api/components`, {
      method: "POST",
      headers: { ...edgeHeaders("POST", "/api/components"), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "Bad", category: "MCU", total_stock: 1, image_url: badUrl }),
    }),
    env,
  );
  assert.equal(rBadPost.status, 400, `POST should reject ${badUrl}`);

  const rBadPut = await worker.fetch(
    new Request(`https://${HOST}/api/components/${created.id}`, {
      method: "PUT",
      headers: { ...edgeHeaders("PUT", `/api/components/${created.id}`), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
      body: JSON.stringify({ image_url: badUrl }),
    }),
    env,
  );
  assert.equal(rBadPut.status, 400, `PUT should reject ${badUrl}`);
}

// 17 & 18: Tenant isolation & unauthorized access
assert.equal(
  (await worker.fetch(new Request(`https://${HOST}/api/components`, { headers: edgeHeaders("GET", "/api/components") }), env)).status,
  401,
);
assert.equal(
  (await worker.fetch(new Request(`https://${HOST}/api/components`, {
    method: "POST",
    headers: { ...edgeHeaders("POST", "/api/components"), authorization: `Bearer ${stuTok}`, "content-type": "application/json" },
    body: JSON.stringify({ name: "Stu", category: "MCU", total_stock: 1, image_url: httpsQueryUrl }),
  }), env)).status,
  403,
);
assert.equal(
  (await worker.fetch(new Request(`https://${OTHER_HOST}/api/components/${created.id}`, {
    method: "PUT",
    headers: { ...edgeHeaders("PUT", `/api/components/${created.id}`, OTHER_HOST), authorization: `Bearer ${otherAdmTok}`, "content-type": "application/json" },
    body: JSON.stringify({ image_url: httpsQueryUrl }),
  }), env)).status,
  404,
);
const rOtherGet = await worker.fetch(
  new Request(`https://${OTHER_HOST}/api/components`, {
    headers: { ...edgeHeaders("GET", "/api/components", OTHER_HOST), authorization: `Bearer ${otherAdmTok}` },
  }),
  env,
);
assert.equal(rOtherGet.status, 200);
assert.equal((await rOtherGet.json()).items.some((x) => x.id === created.id), false);

console.log("ALL STAGE 200 COMPONENT IMAGE URL REGRESSION TESTS PASSED (18/18)");
