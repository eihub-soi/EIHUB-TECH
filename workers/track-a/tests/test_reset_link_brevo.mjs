import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { generateFirebasePasswordResetLink } from "../src/firebase_admin.ts";

const SIGNING_KEY = "dev-reset-brevo-hmac-key-0000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";
const HOST = "tenant-reset.test";
const ALLOWED_ORIGIN = "https://testcase-ei.vercel.app";

const { privateKey: saPrivateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const saPem = saPrivateKey.export({ type: "pkcs8", format: "pem" }).toString();
const serviceAccount = {
  type: "service_account",
  project_id: PROJECT_ID,
  private_key_id: "sa-key-1",
  private_key: saPem,
  client_email: `firebase-adminsdk@${PROJECT_ID}.iam.gserviceaccount.com`,
  client_id: "1234567890",
  token_uri: "https://oauth2.googleapis.com/token",
};
const saJson = JSON.stringify(serviceAccount);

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

const now = "2026-12-21T10:00:00Z";
db.prepare("INSERT INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)").run(
  "tenant_a", "ta", "Tenant A", now, now,
);
db.prepare("INSERT INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, 'tok', ?, ?)").run(
  "dom_a", "tenant_a", HOST, now, now,
);
db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_active", "tenant_a", "uid_active", "student@kgkite.ac.in", "Active Student", "student", "CSE", now, now,
);
db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)").run(
  "prof_inactive", "tenant_a", "uid_inactive", "inactive@kgkite.ac.in", "Inactive Student", "student", "CSE", now, now,
);

const d1 = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    let params = [];
    const api = {
      bind(...args) {
        params = args;
        return api;
      },
      async first() {
        return stmt.get(...params) ?? null;
      },
      async all() {
        return { results: stmt.all(...params) };
      },
      async run() {
        const info = stmt.run(...params);
        return { meta: { changes: Number(info.changes ?? 0) } };
      },
    };
    return api;
  },
  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  },
};

function makeEnv(overrides = {}) {
  return {
    ENVIRONMENT: "development",
    FIREBASE_PROJECT_ID: PROJECT_ID,
    FIREBASE_SERVICE_ACCOUNT_JSON: saJson,
    BREVO_API_KEY: "xkeysib-synthetic-test-key",
    BREVO_SENDER_EMAIL: "noreply@eihub.test",
    DISABLE_EMAIL_SENDING: "false",
    ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    EDGE_REQUIRE_SIGNATURE: "true",
    EDGE_TENANT_SIGNING_KEY: SIGNING_KEY,
    DB: d1,
    ...overrides,
  };
}

async function callResetLink(email, envObj) {
  const pathOnly = "/api/auth/reset-link";
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto
    .createHmac("sha256", SIGNING_KEY)
    .update(`POST|${pathOnly}|${HOST}|${ts}|${nonce}`)
    .digest("hex");

  const res = await worker.fetch(
    new Request(`https://${HOST}${pathOnly}`, {
      method: "POST",
      headers: {
        host: HOST,
        origin: ALLOWED_ORIGIN,
        "x-tenant-host": HOST,
        "x-tenant-host-ts": ts,
        "x-tenant-host-nonce": nonce,
        "x-tenant-host-sig": sig,
        "content-type": "application/json",
      },
      body: JSON.stringify({ email }),
    }),
    envObj,
  );
  return { status: res.status, data: await res.json() };
}

const origFetch = globalThis.fetch;
const recordedCalls = [];
let brevoShouldFail = false;
let firebaseShouldReturnNotFound = false;

const expectedOobLink = `https://${PROJECT_ID}.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=SYNTHETIC_OOB_123&apiKey=test&continueUrl=https%3A%2F%2F${HOST}%2Freset-password`;

globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  const bodyText = typeof init.body === "string" ? init.body : "";
  recordedCalls.push({ url, method: init.method || "GET", headers: init.headers, body: bodyText });

  if (url === "https://oauth2.googleapis.com/token") {
    return new Response(JSON.stringify({ access_token: "ya29.synthetic-token", expires_in: 3600 }), { status: 200 });
  }
  if (url.includes("identitytoolkit.googleapis.com") && url.includes("accounts:sendOobCode")) {
    const parsed = JSON.parse(bodyText);
    assert.equal(parsed.returnOobLink, true, "Firebase MUST be called with returnOobLink=true so Firebase does not send its own email");
    assert.equal(parsed.requestType, "PASSWORD_RESET");
    if (firebaseShouldReturnNotFound) {
      return new Response(JSON.stringify({ error: { message: "EMAIL_NOT_FOUND" } }), { status: 400 });
    }
    return new Response(JSON.stringify({ email: parsed.email, oobLink: expectedOobLink }), { status: 200 });
  }
  if (url === "https://api.brevo.com/v3/smtp/email") {
    if (brevoShouldFail) {
      return new Response(JSON.stringify({ message: "Brevo rejected" }), { status: 500 });
    }
    return new Response(JSON.stringify({ messageId: "<msg-1@brevo.test>" }), { status: 201 });
  }
  throw new Error(`Unexpected external fetch URL in test: ${url}`);
};

try {
  // 1. Direct unit test of generateFirebasePasswordResetLink
  const directRes = await generateFirebasePasswordResetLink(
    PROJECT_ID,
    "student@kgkite.ac.in",
    `https://${HOST}/reset-password`,
    serviceAccount,
  );
  assert.equal(directRes.emailNotFound, false);
  assert.equal(directRes.oobLink, expectedOobLink);

  // 2. End-to-end live reset-link flow: Firebase generates link -> Brevo sends 1 email with HTML + plain text
  recordedCalls.length = 0;
  const r1 = await callResetLink("student@kgkite.ac.in", makeEnv());
  assert.equal(r1.status, 200);
  assert.equal(r1.data.status, "success");

  const fbCalls = recordedCalls.filter((c) => c.url.includes("accounts:sendOobCode"));
  const brevoCalls = recordedCalls.filter((c) => c.url === "https://api.brevo.com/v3/smtp/email");
  assert.equal(fbCalls.length, 1);
  assert.equal(brevoCalls.length, 1);

  const brevoPayload = JSON.parse(brevoCalls[0].body);
  assert.equal(brevoPayload.sender.email, "noreply@eihub.test");
  assert.deepEqual(brevoPayload.to, [{ email: "student@kgkite.ac.in" }]);
  assert.ok(brevoPayload.htmlContent.includes(expectedOobLink.replace(/&/g, "&amp;")));
  assert.ok(brevoPayload.textContent.includes(expectedOobLink));

  const logRow = db.prepare("SELECT status, template_type FROM email_logs WHERE recipient_email = ? ORDER BY created_at DESC LIMIT 1").get("student@kgkite.ac.in");
  assert.equal(logRow.status, "sent");
  assert.equal(logRow.template_type, "password_reset");

  // 3. Duplicate send within 60s is prevented
  recordedCalls.length = 0;
  const rDup = await callResetLink("student@kgkite.ac.in", makeEnv());
  assert.equal(rDup.status, 200);
  assert.equal(recordedCalls.length, 0);

  // 4. Unregistered and inactive emails return generic 200 without sending email
  recordedCalls.length = 0;
  assert.equal((await callResetLink("unknown@kgkite.ac.in", makeEnv())).status, 200);
  assert.equal((await callResetLink("inactive@kgkite.ac.in", makeEnv())).status, 200);
  assert.equal(recordedCalls.length, 0);

  // 5. Brevo failure returns 502 and logs failed_500 (clear cooldown first)
  db.prepare("DELETE FROM email_logs").run();
  brevoShouldFail = true;
  const rFail = await callResetLink("student@kgkite.ac.in", makeEnv());
  assert.equal(rFail.status, 502);
  const failLog = db.prepare("SELECT status FROM email_logs WHERE recipient_email = ? LIMIT 1").get("student@kgkite.ac.in");
  assert.equal(failLog.status, "failed_500");

  // 6. Sandbox mode (DISABLE_EMAIL_SENDING="true") logs sandbox_logged with 0 external calls
  brevoShouldFail = false;
  recordedCalls.length = 0;
  const rSandbox = await callResetLink("student@kgkite.ac.in", makeEnv({ DISABLE_EMAIL_SENDING: "true" }));
  assert.equal(rSandbox.status, 200);
  assert.equal(recordedCalls.length, 0);
  const sbLog = db.prepare("SELECT status FROM email_logs WHERE recipient_email = ? AND status = 'sandbox_logged' LIMIT 1").get("student@kgkite.ac.in");
  assert.equal(sbLog.status, "sandbox_logged");

  console.log("ALL FIREBASE RETURN-OOB-LINK + BREVO RESET-LINK TESTS PASSED");
} finally {
  globalThis.fetch = origFetch;
}
