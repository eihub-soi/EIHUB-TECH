import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { deleteFirebaseUser, getGoogleAccessToken, lookupFirebaseUser, parseServiceAccount } from "../src/firebase_admin.ts";

const WORKER_URL = "https://eihub-track-a-worker-staging.eihubsoi.workers.dev";
const PROJECT_ID = "eihub-track-a-staging";
const D1_NAME = "eihub-tech-staging";
const PROFILE_ID = "prof_revoked_probe";
const EMAIL = "revoked-probe@synthetic.local";
const TENANT_ID = "tenant_kgisl_eihub";
const TENANT_HOST = "staging-eihub.test";

const SIGNING_KEY = (process.env.EDGE_TENANT_SIGNING_KEY || "").trim();
const API_KEY = (process.env.FIREBASE_API_KEY || "").trim();
const SA_PATH = (process.env.FIREBASE_SA_PATH || "").trim();

if (!SIGNING_KEY || !API_KEY || !SA_PATH) {
  console.error("FAIL: EDGE_TENANT_SIGNING_KEY, FIREBASE_API_KEY, and FIREBASE_SA_PATH are required.");
  process.exit(1);
}

const rawSa = fs.readFileSync(SA_PATH, "utf8");
const parsedSa = JSON.parse(rawSa);
if (parsedSa.project_id !== PROJECT_ID) {
  console.error("FAIL: Service account project_id mismatch.");
  process.exit(1);
}
const sa = parseServiceAccount(rawSa);
const wranglerBin = path.resolve(process.cwd(), "../../node_modules/wrangler/bin/wrangler.js");

function runD1(sql) {
  const res = spawnSync("node", [wranglerBin, "d1", "execute", D1_NAME, "--remote", "--json", "--command", sql], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
  });
  if (res.status !== 0) {
    throw new Error(`D1 command failed: ${res.stderr || res.stdout}`);
  }
  const idx = res.stdout.indexOf("[");
  return idx >= 0 ? JSON.parse(res.stdout.slice(idx)) : [];
}

function signEdgeHeaders(method, pathname, host = TENANT_HOST) {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const canonical = `${method.toUpperCase()}|${pathname}|${host}|${ts}|${nonce}`;
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(canonical).digest("hex");
  return {
    "x-tenant-host": host,
    "x-tenant-host-ts": ts,
    "x-tenant-host-nonce": nonce,
    "x-tenant-host-sig": sig,
  };
}

function b64u(obj) {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}

async function mintIdToken(uid) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT" });
  const p = b64u({
    iss: sa.client_email,
    sub: sa.client_email,
    aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
    iat: now,
    exp: now + 3600,
    uid,
  });
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(sa.private_key).toString("base64url");
  const resp = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(API_KEY)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: `${h}.${p}.${s}`, returnSecureToken: true }),
  });
  if (!resp.ok) throw new Error(`signInWithCustomToken failed (${resp.status})`);
  const data = await resp.json();
  return data.idToken;
}

const out = {
  project_id: PROJECT_ID,
  d1_name: D1_NAME,
  worker_url: WORKER_URL,
  profile_id: PROFILE_ID,
  uid: null,
};

let createdUid = null;
try {
  // Pre-check D1 conflict
  const preD1 = runD1(`SELECT id FROM profiles WHERE id = '${PROFILE_ID}' OR email = '${EMAIL}';`);
  assert.equal(preD1[0]?.results?.length ?? 0, 0, "D1 profile conflict detected");

  // Phase 2: Create disposable Firebase user
  const accessToken = await getGoogleAccessToken(sa);
  const randPass = crypto.randomBytes(24).toString("base64url") + "A1!";
  const createResp = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts`, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ email: EMAIL, password: randPass, emailVerified: true, displayName: "Revoked Probe" }),
  });
  if (!createResp.ok) throw new Error(`Create user failed (${createResp.status})`);
  const created = await createResp.json();
  createdUid = created.localId;
  out.uid = createdUid;

  // Create matching staging D1 profile
  const nowIso = new Date().toISOString();
  runD1(
    `INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES ('${PROFILE_ID}', '${TENANT_ID}', '${createdUid}', '${EMAIL}', 'Revoked Probe', 'student', 1, '${nowIso}', '${nowIso}');`,
  );

  // Phase 3: Test active token -> 200
  const t1 = await mintIdToken(createdUid);
  const rActive = await fetch(`${WORKER_URL}/api/auth/me`, {
    headers: { ...signEdgeHeaders("GET", "/api/auth/me"), authorization: `Bearer ${t1}` },
  });
  const bActive = await rActive.json();
  out.phase3_status = rActive.status;
  out.phase3_role = bActive?.user?.role ?? null;
  assert.equal(rActive.status, 200, `Expected 200 on active token, got ${rActive.status}`);

  // Phase 4: Revoke refresh tokens (advance validSince) -> replay T1 -> 401
  const validSinceSec = String(Math.floor(Date.now() / 1000) + 10);
  const revResp = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:update`, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ localId: createdUid, validSince: validSinceSec }),
  });
  if (!revResp.ok) throw new Error(`Revoke validSince failed (${revResp.status})`);

  const rRevoked = await fetch(`${WORKER_URL}/api/auth/me`, {
    headers: { ...signEdgeHeaders("GET", "/api/auth/me"), authorization: `Bearer ${t1}` },
  });
  const bRevoked = await rRevoked.json();
  out.phase4_status = rRevoked.status;
  out.phase4_detail = bRevoked?.detail ?? null;
  assert.equal(rRevoked.status, 401, `Expected 401 on revoked token, got ${rRevoked.status}`);

  // Phase 5: Disable user -> replay T1 -> 401
  const disResp = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:update`, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ localId: createdUid, disableUser: true }),
  });
  if (!disResp.ok) throw new Error(`Disable user failed (${disResp.status})`);

  const rDisabled = await fetch(`${WORKER_URL}/api/auth/me`, {
    headers: { ...signEdgeHeaders("GET", "/api/auth/me"), authorization: `Bearer ${t1}` },
  });
  const bDisabled = await rDisabled.json();
  out.phase5_status = rDisabled.status;
  out.phase5_detail = bDisabled?.detail ?? null;
  assert.equal(rDisabled.status, 401, `Expected 401 on disabled user, got ${rDisabled.status}`);
  out.verdict = "PASS";
} finally {
  if (createdUid) {
    await deleteFirebaseUser(PROJECT_ID, createdUid, sa).catch((e) => {
      out.cleanup_firebase_error = e.message;
    });
    const chkFb = await lookupFirebaseUser(PROJECT_ID, createdUid, sa).catch(() => ({ exists: "error" }));
    out.cleanup_firebase_exists = chkFb.exists;
  }
  try {
    runD1(`DELETE FROM profiles WHERE id = '${PROFILE_ID}' AND email = '${EMAIL}' AND tenant_id = '${TENANT_ID}';`);
    const chkD1 = runD1(`SELECT id FROM profiles WHERE id = '${PROFILE_ID}' OR email = '${EMAIL}';`);
    out.cleanup_d1_remaining = chkD1[0]?.results?.length ?? -1;
  } catch (e) {
    out.cleanup_d1_error = e.message;
  }
}

console.log(JSON.stringify(out, null, 2));
