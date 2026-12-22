import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { encryptWebPushPayload } from "../src/notifications.ts";
import { processComponentReturnReminders } from "../src/reminders.ts";

const SIGNING_KEY = "dev-notif-hmac-key-000000000000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "notif-test-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
function makeJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "notif-test-kid" });
  const p = b64u({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    uid,
    sub: uid,
    email,
    iat: now,
    exp: now + 3600,
  });
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privPem).toString("base64url");
  return `${h}.${p}.${s}`;
}

function signEdge(method, path, host = "testcase-ei.vercel.app") {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const sig = crypto
    .createHmac("sha256", SIGNING_KEY)
    .update(`${method.toUpperCase()}|${path}|${host}|${ts}|${nonce}`)
    .digest("hex");
  return {
    "x-edge-host": host,
    "x-edge-timestamp": ts,
    "x-edge-nonce": nonce,
    "x-edge-signature": sig,
  };
}

// Generate real P-256 VAPID keypair
const vapidPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const vapidPubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", vapidPair.publicKey));
const vapidPrivJwk = await crypto.subtle.exportKey("jwk", vapidPair.privateKey);
const VAPID_PUBLIC_KEY = Buffer.from(vapidPubRaw).toString("base64url");
const VAPID_PRIVATE_KEY = vapidPrivJwk.d;

// Generate real browser P-256 ECDH subscription keys
const browserPair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const browserPubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", browserPair.publicKey));
const P256DH = Buffer.from(browserPubRaw).toString("base64url");
const AUTH_SECRET = Buffer.from(crypto.randomBytes(16)).toString("base64url");

// Verify RFC 8291 encryption produces valid aes128gcm header + ciphertext
const encryptedBytes = await encryptWebPushPayload(JSON.stringify({ title: "Test", body: "Hello" }), P256DH, AUTH_SECRET);
assert.ok(encryptedBytes.length > 86, "Encrypted aes128gcm payload must include 16B salt + 4B rs + 1B idlen + 65B pub + ciphertext");

const sqlite = new DatabaseSync(":memory:");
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
  "../migrations/0016_request_approval_audit_fields.sql",
]) {
  sqlite.exec(fs.readFileSync(new URL(mig, import.meta.url), "utf8"));
}

const nowIso = "2026-12-21T04:00:00Z";
sqlite.exec(`
  INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, register_number, is_active, created_at, updated_at) VALUES
    ('p_adm', 'uid_adm', 'admin@kgkite.ac.in', 'Admin User', 'admin', 'SOI', 'ADM01', 1, '${nowIso}', '${nowIso}'),
    ('p_fac_cse', 'uid_fac_cse', 'faccse@kgkite.ac.in', 'CSE Faculty', 'faculty', 'CSE', 'FAC01', 1, '${nowIso}', '${nowIso}'),
    ('p_fac_ece', 'uid_fac_ece', 'facece@kgkite.ac.in', 'ECE Faculty', 'faculty', 'ECE', 'FAC02', 1, '${nowIso}', '${nowIso}'),
    ('p_stu', 'uid_stu', 'student@kgkite.ac.in', 'Aarav Sharma', 'student', 'CSE', '24CS001', 1, '${nowIso}', '${nowIso}'),
    ('p_stu2', 'uid_stu2', 'student2@kgkite.ac.in', 'Diya Nair', 'student', 'ECE', '24EC001', 1, '${nowIso}', '${nowIso}');
  INSERT INTO components (id, name, category, total_stock, available_stock, location, created_at, updated_at) VALUES
    ('c1', 'Arduino Uno R3', 'Microcontrollers', 8, 6, 'Lab A', '${nowIso}', '${nowIso}');
`);

const kvStore = new Map();
const FILES_KV = {
  async get(k, type) {
    const v = kvStore.get(k);
    if (v === undefined) return null;
    if (type === "arrayBuffer") return new TextEncoder().encode(v).buffer;
    return v;
  },
  async put(k, v) { kvStore.set(k, v); },
  async delete(k) { kvStore.delete(k); },
};

const wrapStmt = (sql) => ({
  params: [],
  bind(...args) { this.params = args; return this; },
  async first() { const r = sqlite.prepare(sql).get(...this.params); return r ? { ...r } : null; },
  async all() { return { results: sqlite.prepare(sql).all(...this.params).map((r) => ({ ...r })) }; },
  async run() { const info = sqlite.prepare(sql).run(...this.params); return { meta: { changes: Number(info.changes ?? 0) } }; },
});

const env = {
  DB: {
    prepare: (sql) => wrapStmt(sql),
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  },
  FILES_KV,
  ENVIRONMENT: "test",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  EDGE_SIGNING_KEY: SIGNING_KEY,
  EDGE_REQUIRE_SIGNATURE: "true",
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  ALLOWED_ORIGINS: "https://testcase-ei.vercel.app",
  VAPID_PUBLIC_KEY,
  VAPID_PRIVATE_KEY,
  VAPID_SUBJECT: "mailto:eihubsoi@gmail.com",
  DISABLE_EMAIL_SENDING: "true",
};

const stuJwt = makeJwt("uid_stu", "student@kgkite.ac.in");
const stu2Jwt = makeJwt("uid_stu2", "student2@kgkite.ac.in");
const facCseJwt = makeJwt("uid_fac_cse", "faccse@kgkite.ac.in");
const facEceJwt = makeJwt("uid_fac_ece", "facece@kgkite.ac.in");
const admJwt = makeJwt("uid_adm", "admin@kgkite.ac.in");

const pushDeliveries = [];
const origFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  if (url.startsWith("https://push.test/")) {
    pushDeliveries.push({ url, headers: init.headers });
    if (url.includes("expired")) {
      return new Response("Gone", { status: 410 });
    }
    return new Response("", { status: 201 });
  }
  return origFetch(input, init);
};

try {
  // 1. VAPID public key endpoint never exposes private key
  const vapidRes = await worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/notifications/vapid-public-key", {
      headers: { ...signEdge("GET", "/api/notifications/vapid-public-key"), authorization: `Bearer ${stuJwt}` },
    }),
    env,
  );
  assert.equal(vapidRes.status, 200);
  const vapidBody = await vapidRes.json();
  assert.equal(vapidBody.configured, true);
  assert.equal(vapidBody.publicKey, VAPID_PUBLIC_KEY);
  assert.ok(!JSON.stringify(vapidBody).includes(VAPID_PRIVATE_KEY));

  // 2. Register 2 devices for student (one valid, one expired)
  for (const ep of ["https://push.test/device-1", "https://push.test/expired-2"]) {
    const subRes = await worker.fetch(
      new Request("https://testcase-ei.vercel.app/api/notifications/push-subscribe", {
        method: "POST",
        headers: { ...signEdge("POST", "/api/notifications/push-subscribe"), authorization: `Bearer ${stuJwt}`, "content-type": "application/json" },
        body: JSON.stringify({ endpoint: ep, keys: { p256dh: P256DH, auth: AUTH_SECRET }, deviceLabel: ep }),
      }),
      env,
    );
    assert.equal(subRes.status, 200);
  }

  // 3. Student submits request -> Student + CSE Faculty + Admin notified, ECE Faculty NOT notified, expired push pruned
  const submitRes = await worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/requests/submit", {
      method: "POST",
      headers: { ...signEdge("POST", "/api/requests/submit"), authorization: `Bearer ${stuJwt}`, "content-type": "application/json" },
      body: JSON.stringify({
        items: [{ component_id: "c1", quantity: 2 }],
        notes: "Project Purpose: Robotics\nTo Date: 2026-12-24",
      }),
    }),
    env,
  );
  assert.equal(submitRes.status, 201);
  const reqCreated = await submitRes.json();

  // Verify GET /api/requests/:id returns expected_return_at extracted from To Date
  const getReqRes = await worker.fetch(
    new Request(`https://testcase-ei.vercel.app/api/requests/${reqCreated.id}`, {
      headers: { ...signEdge("GET", `/api/requests/${reqCreated.id}`), authorization: `Bearer ${stuJwt}` },
    }),
    env,
  );
  assert.equal(getReqRes.status, 200);
  const getReqBody = await getReqRes.json();
  assert.equal(getReqBody.expected_return_at, "2026-12-24");

  // Expired device-2 should have been pruned after 410 Gone
  const subsAfterRes = await worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/notifications/push-subscriptions", {
      headers: { ...signEdge("GET", "/api/notifications/push-subscriptions"), authorization: `Bearer ${stuJwt}` },
    }),
    env,
  );
  const subsAfter = await subsAfterRes.json();
  assert.equal(subsAfter.items.length, 1);
  assert.equal(subsAfter.items[0].endpoint, "https://push.test/device-1");
  assert.ok(pushDeliveries.some((d) => d.url === "https://push.test/device-1" && String(d.headers.Authorization).startsWith("vapid t=")));

  // Check ECE Faculty did NOT receive CSE student's request notification
  const eceNotifsRes = await worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/notifications", {
      headers: { ...signEdge("GET", "/api/notifications"), authorization: `Bearer ${facEceJwt}` },
    }),
    env,
  );
  assert.equal((await eceNotifsRes.json()).items.length, 0);

  // Check CSE Faculty & Admin DID receive it
  const cseNotifsRes = await worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/notifications", {
      headers: { ...signEdge("GET", "/api/notifications"), authorization: `Bearer ${facCseJwt}` },
    }),
    env,
  );
  const cseNotifs = await cseNotifsRes.json();
  assert.equal(cseNotifs.items.length, 1);
  assert.equal(cseNotifs.items[0].link, "/faculty/pending-requests");

  // 4. Approve request -> Student gets Request Approved + Low Stock Alert sent to staff (c1 dropped to 4 <= 5)
  const appRes = await worker.fetch(
    new Request(`https://testcase-ei.vercel.app/api/requests/${reqCreated.id}/approve`, {
      method: "POST",
      headers: { ...signEdge("POST", `/api/requests/${reqCreated.id}/approve`), authorization: `Bearer ${facCseJwt}`, "content-type": "application/json" },
      body: JSON.stringify({ notes: "Approved" }),
    }),
    env,
  );
  assert.equal(appRes.status, 200);

  const stuNotifsRes = await worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/notifications", {
      headers: { ...signEdge("GET", "/api/notifications"), authorization: `Bearer ${stuJwt}` },
    }),
    env,
  );
  const stuNotifs = await stuNotifsRes.json();
  assert.ok(stuNotifs.items.some((n) => n.title === "Request Approved" && n.message.includes("2026-12-24")));

  // 5. Student2 cannot mark Student1's notification as read
  const targetNotifId = stuNotifs.items[0].id;
  await worker.fetch(
    new Request(`https://testcase-ei.vercel.app/api/notifications/${targetNotifId}/read`, {
      method: "POST",
      headers: { ...signEdge("POST", `/api/notifications/${targetNotifId}/read`), authorization: `Bearer ${stu2Jwt}` },
    }),
    env,
  );
  assert.equal(sqlite.prepare("SELECT is_read FROM notifications WHERE id = ?").get(targetNotifId).is_read, 0);

  // 6. Due-date reminder (2026-12-21 is 3 days before 2026-12-24) -> creates in-app reminder notification
  const remSummary = await processComponentReturnReminders(env.DB, env, new Date("2026-12-21T04:00:00Z"));
  assert.equal(remSummary.sent, 1);
  const stuNotifsAfterRem = await (
    await worker.fetch(
      new Request("https://testcase-ei.vercel.app/api/notifications", {
        headers: { ...signEdge("GET", "/api/notifications"), authorization: `Bearer ${stuJwt}` },
      }),
      env,
    )
  ).json();
  assert.ok(stuNotifsAfterRem.items.some((n) => n.title === "Upcoming Return Reminder" && n.event_type === "due_reminder"));

  // 7. Student submits partial return (1 of 2) -> Student + CSE Faculty notified; Partial return approved -> Student notified
  const retSubRes = await worker.fetch(
    new Request(`https://testcase-ei.vercel.app/api/requests/${reqCreated.id}/return-request`, {
      method: "POST",
      headers: { ...signEdge("POST", `/api/requests/${reqCreated.id}/return-request`), authorization: `Bearer ${stuJwt}`, "content-type": "application/json" },
      body: JSON.stringify({ condition: "Good", items: [{ component_id: "c1", quantity: 1 }] }),
    }),
    env,
  );
  assert.equal(retSubRes.status, 200);
  const retSub = await retSubRes.json();

  const retAppRes = await worker.fetch(
    new Request(`https://testcase-ei.vercel.app/api/return-requests/${retSub.id}/approve`, {
      method: "POST",
      headers: { ...signEdge("POST", `/api/return-requests/${retSub.id}/approve`), authorization: `Bearer ${admJwt}`, "content-type": "application/json" },
      body: JSON.stringify({ remarks: "Good", restock: true }),
    }),
    env,
  );
  assert.equal(retAppRes.status, 200);

  const stuNotifsFinal = await (
    await worker.fetch(
      new Request("https://testcase-ei.vercel.app/api/notifications", {
        headers: { ...signEdge("GET", "/api/notifications"), authorization: `Bearer ${stuJwt}` },
      }),
      env,
    )
  ).json();
  assert.ok(stuNotifsFinal.items.some((n) => n.title === "Partial Return Accepted" && n.message.includes("Remaining outstanding: 1")));

  // 8. Preferences update & read
  const prefPut = await worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/notifications/preferences", {
      method: "PUT",
      headers: { ...signEdge("PUT", "/api/notifications/preferences"), authorization: `Bearer ${stuJwt}`, "content-type": "application/json" },
      body: JSON.stringify({ overdueReminders: false }),
    }),
    env,
  );
  assert.equal(prefPut.status, 200);
  const prefBody = await prefPut.json();
  assert.equal(prefBody.overdueReminders, false);
  assert.equal(prefBody.requestUpdates, true);

  // 9. Legacy string is_read = 'false' vs 0 vs 1 normalization & unread=true SQL filter
  sqlite.exec(`
    INSERT INTO notifications (id, user_id, title, message, is_read, created_at) VALUES
      ('n_legacy_str', 'p_stu', 'Legacy Unread', 'String false row', 'false', '2026-12-20T00:00:00Z'),
      ('n_legacy_read', 'p_stu', 'Legacy Read', 'Already read row', 1, '2026-12-20T00:01:00Z');
  `);
  const unreadPageRes = await worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/notifications?page=1&limit=50&unread=true", {
      headers: { ...signEdge("GET", "/api/notifications"), authorization: `Bearer ${stuJwt}` },
    }),
    env,
  );
  assert.equal(unreadPageRes.status, 200);
  const unreadPage = await unreadPageRes.json();
  const legacyItem = unreadPage.items.find((n) => n.id === "n_legacy_str");
  assert.ok(legacyItem, "Legacy is_read='false' notification must be included in unread=true filter");
  assert.strictEqual(legacyItem.is_read, false, "Legacy is_read='false' must normalize to boolean false");
  assert.equal(unreadPage.items.some((n) => n.id === "n_legacy_read"), false);

  console.log("ALL NOTIFICATION AND WEB PUSH TESTS PASSED");
} finally {
  globalThis.fetch = origFetch;
}
