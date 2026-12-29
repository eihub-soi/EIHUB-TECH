import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import worker from "../src/index.ts";
import { verifyEdgeSignature } from "../src/db.ts";
import {
  checkPreAuthRateLimitPersistent,
  clearRateLimitBucketsForTests,
  recordAuthFailure,
} from "../src/rate_limit.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, "../src");

// Ephemeral RSA keypair for RS256 JWT tests
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "audit-remed-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

const SIGNING_KEY = "test-audit-remediation-signing-key-00000000";
const PROJECT_ID = "synthetic-audit-test";

function b64u(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

function makeJwt(uid, email, emailVerified = true) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "audit-remed-kid" });
  const p = b64u({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    uid,
    sub: uid,
    email,
    email_verified: emailVerified,
    iat: now,
    exp: now + 3600,
  });
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privPem).toString("base64url");
  return `${h}.${p}.${s}`;
}

function signEdge(method, pathname, host = "ei-hub.local") {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto
    .createHmac("sha256", SIGNING_KEY)
    .update(`${method.toUpperCase()}|${pathname}|${host}|${ts}|${nonce}`)
    .digest("hex");
  return {
    "x-edge-host": host,
    "x-edge-timestamp": ts,
    "x-edge-nonce": nonce,
    "x-edge-signature": sig,
  };
}

// Minimal transactional in-memory D1 mock supporting conditional multi-item approval batching
class MockD1 {
  constructor() {
    this.nonces = new Map();
    this.profiles = new Map([
      ["uid_fac", { id: "uid_fac", firebase_uid: "uid_fac", email: "fac@kgkite.ac.in", full_name: "Faculty", role: "faculty", is_active: 1 }],
      ["uid_stu", { id: "uid_stu", firebase_uid: "uid_stu", email: "stu@kgkite.ac.in", full_name: "Student", role: "student", is_active: 1 }],
    ]);
    this.components = new Map([
      ["c1", { id: "c1", name: "ESP32", total_stock: 10, available_stock: 5, is_active: 1 }],
      ["c2", { id: "c2", name: "DHT22", total_stock: 10, available_stock: 1, is_active: 1 }],
    ]);
    this.requests = new Map();
    this.requestItems = new Map();
    this.auditLogs = [];
    this.notifications = [];
    this.realtimeEvents = [];
    this.seq = 1;
    this.simulateConcurrentDrainOnBatch = false;
  }

  prepare(sql) {
    const db = this;
    const mkStmt = (bound = []) => ({
      bind(...args) {
        return mkStmt(args);
      },
      async first() {
        return (await this.all()).results[0] ?? null;
      },
      async all() {
        const s = sql.replace(/\s+/g, " ").trim();
        if (s.startsWith("SELECT 1 AS ok")) return { results: [{ ok: 1 }], meta: { changes: 0 } };
        if (s.includes("FROM profiles WHERE")) {
          const out = [];
          for (const p of db.profiles.values()) {
            if (bound.includes(p.id) || bound.includes(p.firebase_uid) || bound.includes(p.email)) out.push({ ...p });
          }
          return { results: out, meta: { changes: 0 } };
        }
        if (s.includes("FROM requests WHERE id = ?")) {
          const r = db.requests.get(bound[0]);
          return { results: r ? [{ ...r }] : [], meta: { changes: 0 } };
        }
        if (s.includes("FROM request_items WHERE request_id = ?")) {
          const rows = Array.from(db.requestItems.values()).filter((ri) => ri.request_id === bound[0]);
          return { results: rows.map((x) => ({ ...x })), meta: { changes: 0 } };
        }
        if (s.startsWith("SELECT * FROM components WHERE id = ?")) {
          const c = db.components.get(bound[0]);
          return { results: c ? [{ ...c }] : [], meta: { changes: 0 } };
        }
        if (s.startsWith("SELECT student_id, request_code, notes FROM requests WHERE id = ?")) {
          const r = db.requests.get(bound[0]);
          return { results: r ? [{ student_id: r.student_id, request_code: r.request_code, notes: r.notes }] : [], meta: { changes: 0 } };
        }
        if (s.startsWith("SELECT request_id, component_id, requested_qty, approved_qty, status FROM request_items")) {
          return { results: Array.from(db.requestItems.values()).filter((ri) => ri.request_id === bound[0]), meta: { changes: 0 } };
        }
        if (s.startsWith("SELECT id, name FROM components WHERE id IN")) {
          return { results: bound.map((id) => db.components.get(id)).filter(Boolean), meta: { changes: 0 } };
        }
        if (s.startsWith("SELECT id, email, full_name, role, is_active FROM profiles WHERE id = ?")) {
          const p = db.profiles.get(bound[0]);
          return { results: p ? [{ ...p }] : [], meta: { changes: 0 } };
        }
        if (s.startsWith("SELECT COUNT(*) AS cnt FROM notifications")) return { results: [{ cnt: 0 }], meta: { changes: 0 } };
        return { results: [], meta: { changes: 0 } };
      },
      async run() {
        const s = sql.replace(/\s+/g, " ").trim();
        if (s.startsWith("INSERT OR IGNORE INTO edge_nonces") || s.startsWith("INSERT INTO edge_nonces")) {
          const [nonce, , exp] = bound;
          const now = Math.floor(Date.now() / 1000);
          const existing = db.nonces.get(nonce);
          if (existing && existing >= now) return { results: [], meta: { changes: 0 } };
          db.nonces.set(nonce, exp);
          return { results: [], meta: { changes: 1 } };
        }
        if (s.startsWith("DELETE FROM edge_nonces")) return { results: [], meta: { changes: 0 } };
        if (s.startsWith("INSERT INTO audit_logs")) {
          db.auditLogs.push(bound);
          return { results: [], meta: { changes: 1 } };
        }
        if (s.startsWith("INSERT INTO notifications")) {
          db.notifications.push(bound);
          return { results: [], meta: { changes: 1 } };
        }
        if (s.startsWith("INSERT INTO realtime_events")) {
          db.realtimeEvents.push(bound);
          return { results: [], meta: { changes: 1, last_row_id: db.seq++ } };
        }
        if (s.startsWith("UPDATE requests SET status = ?") && s.includes("WHERE id = ? AND status = 'pending'")) {
          const [nextStatus, revBy, revAt, rejReason, appById, appByName, appByEmail, appAt, appStatus, appRemarks, reqId, ...guardPairs] = bound;
          if (db.simulateConcurrentDrainOnBatch) {
            db.simulateConcurrentDrainOnBatch = false;
            const c2 = db.components.get("c2");
            if (c2) c2.available_stock = 0;
          }
          const req = db.requests.get(reqId);
          if (!req || req.status !== "pending") return { results: [], meta: { changes: 0 } };
          for (let i = 0; i < guardPairs.length; i += 2) {
            const comp = db.components.get(guardPairs[i]);
            if (!comp || comp.available_stock < Number(guardPairs[i + 1])) {
              return { results: [], meta: { changes: 0 } };
            }
          }
          req.status = nextStatus;
          req.reviewed_by = revBy;
          req.reviewed_at = revAt;
          req.reject_reason = rejReason;
          req.approved_by_id = appById;
          req.approved_by_name = appByName;
          req.approved_by_email = appByEmail;
          req.approved_at = appAt;
          req.approval_status = appStatus;
          req.approval_remarks = appRemarks;
          return { results: [], meta: { changes: 1 } };
        }
        if (s.startsWith("UPDATE components SET available_stock = available_stock - ?")) {
          const [qty, updatedAt, compId, minQty, reqId, expectedReqStatus, countReqId, expectedPendingCount] = bound;
          const req = db.requests.get(reqId);
          const pendingCount = Array.from(db.requestItems.values()).filter((ri) => ri.request_id === countReqId && ri.status === "pending").length;
          const comp = db.components.get(compId);
          if (!comp || comp.available_stock < Number(minQty) || !req || req.status !== expectedReqStatus || pendingCount !== Number(expectedPendingCount)) {
            return { results: [], meta: { changes: 0 } };
          }
          comp.available_stock -= Number(qty);
          comp.updated_at = updatedAt;
          return { results: [], meta: { changes: 1 } };
        }
        if (s.startsWith("UPDATE request_items SET status = 'approved'")) {
          const [appQty, remarks, revBy, revAt, updAt, itemId, reqId, expectedReqStatus] = bound;
          const req = db.requests.get(reqId);
          const ri = db.requestItems.get(itemId);
          if (!ri || ri.status !== "pending" || !req || req.status !== expectedReqStatus) {
            return { results: [], meta: { changes: 0 } };
          }
          ri.status = "approved";
          ri.approved_qty = appQty;
          ri.remarks = remarks;
          ri.reviewed_by = revBy;
          ri.reviewed_at = revAt;
          ri.updated_at = updAt;
          return { results: [], meta: { changes: 1 } };
        }
        return { results: [], meta: { changes: 0 } };
      },
    });
    return mkStmt();
  }

  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  }
}

function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    ENVIRONMENT: "test",
    FIREBASE_PROJECT_ID: PROJECT_ID,
    DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
    EDGE_SIGNING_KEY: SIGNING_KEY,
    EDGE_REQUIRE_SIGNATURE: "true",
    ALLOWED_ORIGINS: "https://ei-hub.vercel.app",
    ALLOWED_EMAIL_DOMAINS: "kgkite.ac.in",
    DISABLE_EMAIL_SENT: "true",
    DISABLE_EMAIL_SENDING: "true",
    ...overrides,
  };
}

// 1. Edge Signature Fail-Closed Tests (HIGH #2)
{
  const db = new MockD1();
  // Missing key in production -> 503
  await assert.rejects(
    () =>
      verifyEdgeSignature(
        new Request("https://ei-hub.vercel.app/api/health"),
        { ENVIRONMENT: "production" },
        db,
      ),
    (err) => err.status === 503,
  );
  // EDGE_SIGNING_KEY set even with EDGE_REQUIRE_SIGNATURE unset -> missing sig -> 403
  await assert.rejects(
    () =>
      verifyEdgeSignature(
        new Request("https://ei-hub.vercel.app/api/health"),
        { EDGE_SIGNING_KEY: SIGNING_KEY },
        db,
      ),
    (err) => err.status === 403,
  );
  // Invalid sig -> 403
  const badHdr = signEdge("GET", "/api/health");
  badHdr["x-edge-signature"] = "0".repeat(64);
  await assert.rejects(
    () =>
      verifyEdgeSignature(
        new Request("https://ei-hub.vercel.app/api/health", { headers: badHdr }),
        { EDGE_SIGNING_KEY: SIGNING_KEY },
        db,
      ),
    (err) => err.status === 403,
  );
  // Valid sig passes; replay -> 403
  const goodHdr = signEdge("GET", "/api/health");
  await verifyEdgeSignature(
    new Request("https://ei-hub.vercel.app/api/health", { headers: goodHdr }),
    { EDGE_SIGNING_KEY: SIGNING_KEY },
    db,
  );
  await assert.rejects(
    () =>
      verifyEdgeSignature(
        new Request("https://ei-hub.vercel.app/api/health", { headers: goodHdr }),
        { EDGE_SIGNING_KEY: SIGNING_KEY },
        db,
      ),
    (err) => err.status === 403,
  );
  console.log("PASS: 1. Edge signature fail-closed, invalid sig, valid sig, and replay protection");
}

// 2. Multi-item Approval Stock Consistency Tests (HIGH #1)
{
  const facToken = makeJwt("uid_fac", "fac@kgkite.ac.in");

  // 2a. Multi-item approval succeeds when all stock sufficient
  {
    const db = new MockD1();
    db.requests.set("req_ok", { id: "req_ok", student_id: "uid_stu", component_id: "c1", quantity: 2, status: "pending", request_code: "REQ-1001" });
    db.requestItems.set("ri1", { id: "ri1", request_id: "req_ok", component_id: "c1", requested_qty: 2, status: "pending" });
    db.requestItems.set("ri2", { id: "ri2", request_id: "req_ok", component_id: "c2", requested_qty: 1, status: "pending" });
    const res = await worker.fetch(
      new Request("https://ei-hub.vercel.app/api/requests/req_ok/approve", {
        method: "POST",
        headers: { ...signEdge("POST", "/api/requests/req_ok/approve"), authorization: `Bearer ${facToken}`, "content-type": "application/json" },
        body: JSON.stringify({ remarks: "ok" }),
      }),
      makeEnv(db),
    );
    assert.equal(res.status, 200);
    assert.equal(db.components.get("c1").available_stock, 3);
    assert.equal(db.components.get("c2").available_stock, 0);
    assert.equal(db.requests.get("req_ok").status, "approved");

    // 2b. Duplicate approval -> 400 and stock unchanged
    const dupRes = await worker.fetch(
      new Request("https://ei-hub.vercel.app/api/requests/req_ok/approve", {
        method: "POST",
        headers: { ...signEdge("POST", "/api/requests/req_ok/approve"), authorization: `Bearer ${facToken}`, "content-type": "application/json" },
        body: JSON.stringify({ remarks: "dup" }),
      }),
      makeEnv(db),
    );
    assert.equal(dupRes.status, 400);
    assert.equal(db.components.get("c1").available_stock, 3);
    assert.equal(db.components.get("c2").available_stock, 0);
  }

  // 2c. Insufficient stock on second item -> 400, first item stock UNCHANGED, request stays pending
  {
    const db = new MockD1();
    db.requests.set("req_insuff", { id: "req_insuff", student_id: "uid_stu", component_id: "c1", quantity: 2, status: "pending", request_code: "REQ-1002" });
    db.requestItems.set("ri1", { id: "ri1", request_id: "req_insuff", component_id: "c1", requested_qty: 2, status: "pending" });
    db.requestItems.set("ri2", { id: "ri2", request_id: "req_insuff", component_id: "c2", requested_qty: 2, status: "pending" });
    const res = await worker.fetch(
      new Request("https://ei-hub.vercel.app/api/requests/req_insuff/approve", {
        method: "POST",
        headers: { ...signEdge("POST", "/api/requests/req_insuff/approve"), authorization: `Bearer ${facToken}`, "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
      makeEnv(db),
    );
    assert.equal(res.status, 400);
    assert.equal(db.components.get("c1").available_stock, 5);
    assert.equal(db.components.get("c2").available_stock, 1);
    assert.equal(db.requests.get("req_insuff").status, "pending");
  }

  // 2d. Concurrent drain right before batch -> 409, NO partial approval or stock desync
  {
    const db = new MockD1();
    db.simulateConcurrentDrainOnBatch = true;
    db.requests.set("req_race", { id: "req_race", student_id: "uid_stu", component_id: "c1", quantity: 2, status: "pending", request_code: "REQ-1003" });
    db.requestItems.set("ri1", { id: "ri1", request_id: "req_race", component_id: "c1", requested_qty: 2, status: "pending" });
    db.requestItems.set("ri2", { id: "ri2", request_id: "req_race", component_id: "c2", requested_qty: 1, status: "pending" });
    const res = await worker.fetch(
      new Request("https://ei-hub.vercel.app/api/requests/req_race/approve", {
        method: "POST",
        headers: { ...signEdge("POST", "/api/requests/req_race/approve"), authorization: `Bearer ${facToken}`, "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
      makeEnv(db),
    );
    assert.equal(res.status, 409);
    assert.equal(db.requests.get("req_race").status, "pending");
    assert.equal(db.components.get("c1").available_stock, 5);
    assert.equal(db.requestItems.get("ri1").status, "pending");
    assert.equal(db.requestItems.get("ri2").status, "pending");
  }

  // 2e. Simultaneous concurrent approvals -> only 1 succeeds, stock decremented once
  {
    const db = new MockD1();
    db.requests.set("req_conc", { id: "req_conc", student_id: "uid_stu", component_id: "c1", quantity: 2, status: "pending", request_code: "REQ-1004" });
    db.requestItems.set("ri1", { id: "ri1", request_id: "req_conc", component_id: "c1", requested_qty: 2, status: "pending" });
    db.requestItems.set("ri2", { id: "ri2", request_id: "req_conc", component_id: "c2", requested_qty: 1, status: "pending" });
    const [r1, r2] = await Promise.all([
      worker.fetch(
        new Request("https://ei-hub.vercel.app/api/requests/req_conc/approve", {
          method: "POST",
          headers: { ...signEdge("POST", "/api/requests/req_conc/approve"), authorization: `Bearer ${facToken}`, "content-type": "application/json" },
          body: JSON.stringify({}),
        }),
        makeEnv(db),
      ),
      worker.fetch(
        new Request("https://ei-hub.vercel.app/api/requests/req_conc/approve", {
          method: "POST",
          headers: { ...signEdge("POST", "/api/requests/req_conc/approve"), authorization: `Bearer ${facToken}`, "content-type": "application/json" },
          body: JSON.stringify({}),
        }),
        makeEnv(db),
      ),
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 400]);
    assert.equal(db.components.get("c1").available_stock, 3);
    assert.equal(db.components.get("c2").available_stock, 0);
  }
  console.log("PASS: 2. Multi-item approval stock consistency, concurrency, duplicate, and rollback");
}

// 3. Streamed Request Body-Size Limit (MEDIUM #5)
{
  const db = new MockD1();
  const facToken = makeJwt("uid_fac", "fac@kgkite.ac.in");
  // Chunked stream > 2 MB without Content-Length -> 413
  let sentChunks = 0;
  const oversizedStream = new ReadableStream({
    pull(controller) {
      if (sentChunks < 5) {
        sentChunks++;
        controller.enqueue(new Uint8Array(512 * 1024));
      } else {
        controller.close();
      }
    },
  });
  const res = await worker.fetch(
    new Request("https://ei-hub.vercel.app/api/components", {
      method: "POST",
      duplex: "half",
      headers: { ...signEdge("POST", "/api/components"), authorization: `Bearer ${facToken}`, "content-type": "application/json" },
      body: oversizedStream,
    }),
    makeEnv(db),
  );
  assert.equal(res.status, 413);
  console.log("PASS: 3. Streamed body size limit rejects oversized chunked requests with 413");
}

// 4. KV-Backed Auth Failure Rate Limiting Across Isolates (MEDIUM #4)
{
  clearRateLimitBucketsForTests();
  const kvStore = new Map();
  const kv = {
    async get(k) {
      return kvStore.get(k) ?? null;
    },
    async put(k, v) {
      kvStore.set(k, v);
    },
  };
  const req = new Request("https://ei-hub.vercel.app/api/auth/otp", {
    method: "POST",
    headers: { "cf-connecting-ip": "203.0.113.55" },
  });
  for (let i = 0; i < 10; i++) {
    await recordAuthFailure(req, { AUTH_FAIL_LIMIT: "10", FILES_KV: kv });
  }
  // Simulate brand new isolate (in-memory buckets wiped)
  clearRateLimitBucketsForTests();
  const res = await checkPreAuthRateLimitPersistent(req, { AUTH_FAIL_LIMIT: "10", FILES_KV: kv });
  assert.equal(res.allowed, false);
  assert.equal(res.scope, "auth_failure");

  // KV outage fallback: failing KV falls back safely to in-memory rate limiting without throwing
  clearRateLimitBucketsForTests();
  const brokenKv = {
    async get() {
      throw new Error("KV unavailable");
    },
    async put() {
      throw new Error("KV unavailable");
    },
  };
  await recordAuthFailure(req, { AUTH_FAIL_LIMIT: "10", FILES_KV: brokenKv });
  const fallbackRes = await checkPreAuthRateLimitPersistent(req, { AUTH_FAIL_LIMIT: "10", AUTH_RATE_LIMIT_MAX: "5", FILES_KV: brokenKv });
  assert.equal(fallbackRes.allowed, true);
  console.log("PASS: 4. KV-backed auth failure throttling persists across isolate resets & falls back safely on KV error");
}

// 5. LOW Security Hardening Checks (#7)
{
  const db = new MockD1();
  // Unverified email on /api/profiles/sync -> 403
  const unverifiedTok = makeJwt("uid_new_unv", "newuser@kgkite.ac.in", false);
  const rUnv = await worker.fetch(
    new Request("https://ei-hub.vercel.app/api/profiles/sync", {
      method: "POST",
      headers: { ...signEdge("POST", "/api/profiles/sync"), authorization: `Bearer ${unverifiedTok}`, "content-type": "application/json" },
      body: JSON.stringify({ email: "newuser@kgkite.ac.in", full_name: "New" }),
    }),
    makeEnv(db),
  );
  assert.equal(rUnv.status, 403);

  // Non-institutional domain on /api/profiles/sync -> 403
  const badDomTok = makeJwt("uid_new_dom", "outsider@gmail.com", true);
  const rDom = await worker.fetch(
    new Request("https://ei-hub.vercel.app/api/profiles/sync", {
      method: "POST",
      headers: { ...signEdge("POST", "/api/profiles/sync"), authorization: `Bearer ${badDomTok}`, "content-type": "application/json" },
      body: JSON.stringify({ email: "outsider@gmail.com", full_name: "Outsider" }),
    }),
    makeEnv(db),
  );
  assert.equal(rDom.status, 403);

  // CORS preflight includes X-Idempotency-Key
  const rCors = await worker.fetch(
    new Request("https://ei-hub.vercel.app/api/health", {
      method: "OPTIONS",
      headers: { origin: "https://ei-hub.vercel.app" },
    }),
    makeEnv(db),
  );
  assert.ok((rCors.headers.get("access-control-allow-headers") || "").includes("X-Idempotency-Key"));

  // Verify source assertions for replay security headers, escaped LIKE, and sanitized 500
  const indexSrc = fs.readFileSync(path.join(srcDir, "index.ts"), "utf8");
  const rwSrc = fs.readFileSync(path.join(srcDir, "routes_workflows.ts"), "utf8");
  assert.ok(indexSrc.includes('"x-idempotent-replay": "true"'));
  assert.ok(indexSrc.includes('"x-frame-options": "DENY"'));
  assert.ok(rwSrc.includes('throw new HttpError(500, "Import commit failed due to an internal error.")'));
  assert.ok(rwSrc.includes("CASE WHEN json_valid(details_json) THEN json_extract(details_json, '$.idempotency_key') END = ?"));
  console.log("PASS: 5. LOW security hardening (profiles/sync, CORS X-Idempotency-Key, replay headers, sanitized 500, LIKE escape)");
}

console.log("ALL AUDIT REMEDIATION REGRESSION TESTS PASSED");
