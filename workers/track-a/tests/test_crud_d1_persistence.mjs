import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";

const SIGNING_KEY = "dev-crud-d1-hmac-key-000000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";
const HOST = "tenant-crud.test";
const ALLOWED_ORIGIN = "https://testcase-ei.vercel.app";

const db = new DatabaseSync(":memory:");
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
  db.exec(fs.readFileSync(new URL(mig, import.meta.url), "utf8"));
}

const now = "2026-12-21T10:00:00Z";
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_adm", "uid_adm", "adm@kgkite.ac.in", "Admin User", "admin", "CSE", now, now,
);
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_fac", "uid_fac", "fac@kgkite.ac.in", "Faculty User", "faculty", "CSE", now, now,
);
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_stu", "uid_stu", "stu@kgkite.ac.in", "Student User", "student", "CSE", now, now,
);

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "crud-kid-1";
const jwksJson = JSON.stringify({ keys: [jwk] });

function makeJwt(uid, email) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  const hdr = b64({ alg: "RS256", typ: "JWT", kid: "crud-kid-1" });
  const pay = b64({
    sub: uid,
    user_id: uid,
    email,
    email_verified: true,
    aud: PROJECT_ID,
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    iat: nowSec - 60,
    exp: nowSec + 3600,
    auth_time: nowSec - 60,
  });
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${hdr}.${pay}`), privateKey).toString("base64url");
  return `${hdr}.${pay}.${sig}`;
}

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

const env = {
  ENVIRONMENT: "development",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  DEV_JWKS_JSON: jwksJson,
  ALLOWED_ORIGINS: ALLOWED_ORIGIN,
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_SIGNING_KEY: SIGNING_KEY,
  R2_ENABLED: "false",
  DISABLE_EMAIL_SENDING: "true",
  DB: d1,
};

async function callApi(method, pathAndQuery, { token, body } = {}) {
  const pathOnly = pathAndQuery.split("?")[0];
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto
    .createHmac("sha256", SIGNING_KEY)
    .update(`${method.toUpperCase()}|${pathOnly}|${HOST}|${ts}|${nonce}`)
    .digest("hex");

  const headers = {
    host: HOST,
    origin: ALLOWED_ORIGIN,
    "x-edge-host": HOST,
    "x-edge-timestamp": ts,
    "x-edge-nonce": nonce,
    "x-edge-signature": sig,
  };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";

  const res = await worker.fetch(
    new Request(`https://${HOST}${pathAndQuery}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
    env,
  );
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, data: json };
}

clearJwksCache();
const tokAdm = makeJwt("uid_adm", "adm@kgkite.ac.in");
const tokFac = makeJwt("uid_fac", "fac@kgkite.ac.in");
const tokStu = makeJwt("uid_stu", "stu@kgkite.ac.in");

// 1. Components CRUD + Restock + Duplicate Name Protection + Student 403
const stuCompCreate = await callApi("POST", "/api/components", {
  token: tokStu,
  body: { name: "Unauthorized Sensor", category: "Sensors", total_stock: 5 },
});
assert.equal(stuCompCreate.status, 403);

const comp1 = await callApi("POST", "/api/components", {
  token: tokFac,
  body: { name: "LoRaWAN Node SX1278", category: "Wireless", total_stock: 10, location: "Rack L1" },
});
assert.equal(comp1.status, 201);
const comp2 = await callApi("POST", "/api/components", {
  token: tokAdm,
  body: { name: "OLED Display 0.96", category: "Displays", total_stock: 8, location: "Rack D2" },
});
assert.equal(comp2.status, 201);

const comp3 = await callApi("POST", "/api/components", {
  token: tokAdm,
  body: { name: "Disposable Test Resistor", category: "Passives", total_stock: 10 },
});
assert.equal(comp3.status, 201);
assert.equal((await callApi("DELETE", `/api/components/${comp3.data.id}`, { token: tokAdm })).status, 200);

// Duplicate component name blocked on CREATE & UPDATE
assert.equal((await callApi("POST", "/api/components", {
  token: tokFac,
  body: { name: "lorawan node sx1278", category: "Wireless", total_stock: 2 },
})).status, 400);
assert.equal((await callApi("PUT", `/api/components/${comp2.data.id}`, {
  token: tokAdm,
  body: { name: "LoRaWAN Node SX1278" },
})).status, 400);

// Update + Restock
const compUpd = await callApi("PUT", `/api/components/${comp1.data.id}`, {
  token: tokFac,
  body: { location: "Rack L2", stock_delta: 5 },
});
assert.equal(compUpd.status, 200);
assert.equal(compUpd.data.total_stock, 15);
assert.equal(compUpd.data.available_stock, 15);
assert.equal(compUpd.data.location, "Rack L2");

const compList = await callApi("GET", "/api/components", { token: tokAdm });
assert.equal(compList.status, 200);
assert.ok(compList.data.items.some((c) => c.id === comp1.data.id && c.total_stock === 15));

// 2. Departments CRUD
assert.equal((await callApi("POST", "/api/departments", { token: tokStu, body: { name: "Mech" } })).status, 403);
const deptCreate = await callApi("POST", "/api/departments", { token: tokFac, body: { name: "Robotics & Automation" } });
assert.ok([200, 201].includes(deptCreate.status));
const deptUpd = await callApi("PUT", `/api/departments/${deptCreate.data.id}`, {
  token: tokAdm,
  body: { name: "Robotics & AI", is_active: false },
});
assert.equal(deptUpd.status, 200);
assert.equal(deptUpd.data.name, "Robotics & AI");
assert.equal(deptUpd.data.is_active, false);
assert.equal((await callApi("DELETE", `/api/departments/${deptCreate.data.id}`, { token: tokAdm })).status, 200);

// 3. Academic Years CRUD
assert.equal((await callApi("POST", "/api/academic-years", { token: tokStu, body: { name: "5th Year" } })).status, 403);
const yrCreate = await callApi("POST", "/api/academic-years", { token: tokFac, body: { name: "6th Year" } });
assert.ok([200, 201].includes(yrCreate.status), `yrCreate failed: ${yrCreate.status} ${JSON.stringify(yrCreate.data)}`);
const yrUpd = await callApi("PUT", `/api/academic-years/${yrCreate.data.id}`, {
  token: tokAdm,
  body: { name: "First Year", is_active: true },
});
assert.equal(yrUpd.status, 200);
assert.equal(yrUpd.data.name, "First Year");
assert.equal((await callApi("DELETE", `/api/academic-years/${yrCreate.data.id}`, { token: tokAdm })).status, 200);

// 4. Batches CRUD
const batchCreate = await callApi("POST", "/api/batches", { token: tokFac, body: { start_year: 2026, end_year: 2030 } });
assert.ok([200, 201].includes(batchCreate.status));
assert.equal(batchCreate.data.name, "2026–2030");
const batchUpd = await callApi("PUT", `/api/batches/${batchCreate.data.id}`, { token: tokAdm, body: { is_active: false } });
assert.equal(batchUpd.status, 200);
assert.equal(batchUpd.data.is_active, false);
assert.equal((await callApi("DELETE", `/api/batches/${batchCreate.data.id}`, { token: tokAdm })).status, 200);

// 5. Users / Profiles CRUD
assert.equal((await callApi("GET", "/api/admin/profiles", { token: tokStu })).status, 403);
const newProf = await callApi("POST", "/api/profiles/sync", {
  token: tokAdm,
  body: {
    id: "prof_stu_2",
    firebase_uid: "uid_stu_2",
    email: "student2@kgkite.ac.in",
    full_name: "Student Two",
    role: "student",
    department: "CSE",
    register_number: "22CS099",
  },
});
assert.equal(newProf.status, 200);
const profUpd = await callApi("PUT", "/api/profiles/prof_stu_2", {
  token: tokAdm,
  body: { full_name: "Student Two Updated", is_active: false },
});
assert.equal(profUpd.status, 200);
assert.equal(profUpd.data.user.full_name, "Student Two Updated");
assert.equal(profUpd.data.user.is_active, false);
assert.ok([200, 202].includes((await callApi("DELETE", "/api/profiles/prof_stu_2", { token: tokAdm })).status));

// 6. Purchase Orders CRUD (Faculty Create + Read, Admin Edit & Delete + Stock Rollback)
const poCreate = await callApi("POST", "/api/purchase-orders", {
  token: tokFac,
  body: {
    supplier_name: "Robocraze",
    component_id: comp1.data.id,
    component_name: "LoRaWAN Node SX1278",
    quantity: 4,
    unit_cost: 650,
  },
});
assert.ok([200, 201].includes(poCreate.status));
assert.equal((await callApi("PUT", `/api/purchase-orders/${poCreate.data.id}`, { token: tokStu, body: { quantity: 6 } })).status, 403);
assert.equal((await callApi("PUT", `/api/purchase-orders/${poCreate.data.id}`, { token: tokFac, body: { quantity: 6 } })).status, 200);
const poEdit = await callApi("PUT", `/api/purchase-orders/${poCreate.data.id}`, {
  token: tokAdm,
  body: { quantity: 6, supplier_name: "Robocraze India" },
});
assert.equal(poEdit.status, 200);
assert.equal((await callApi("DELETE", `/api/purchase-orders/${poCreate.data.id}`, { token: tokAdm })).status, 200);

// Verify stock returned to 15 after PO delete
const compAfterPoDel = await callApi("GET", "/api/components", { token: tokAdm });
assert.equal(compAfterPoDel.data.items.find((c) => c.id === comp1.data.id).total_stock, 15);

// 7. System Settings CRUD (students rejected with 403; faculty/admin allowed)
assert.equal((await callApi("PUT", "/api/system-settings", { token: tokStu, body: { max_borrow_days: 21 } })).status, 403);
const setPut = await callApi("PUT", "/api/system-settings", {
  token: tokAdm,
  body: { max_borrow_days: 21, max_items_per_student: 5, auto_approve_consumables: false, email_alerts: true },
});
assert.equal(setPut.status, 200);
const setGet = await callApi("GET", "/api/system-settings", { token: tokFac });
assert.equal(setGet.status, 200);
assert.equal(setGet.data.max_borrow_days, 21);
assert.equal(setGet.data.max_items_per_student, 5);

// 8. Multi-Item Borrow Request + Single Return Request + Partial Return Stock Update
const reqSub = await callApi("POST", "/api/requests/submit", {
  token: tokStu,
  body: {
    items: [
      { component_id: comp1.data.id, quantity: 3 },
      { component_id: comp2.data.id, quantity: 2 },
    ],
    notes: "Project Purpose: Smart Campus",
  },
});
assert.equal(reqSub.status, 201);
assert.equal(reqSub.data.items.length, 2);

const reqApp = await callApi("POST", `/api/requests/${reqSub.data.id}/approve`, {
  token: tokFac,
  body: { notes: "Approved for lab" },
});
assert.equal(reqApp.status, 200);

// Verify component deletion blocked while active loan exists
assert.equal((await callApi("DELETE", `/api/components/${comp1.data.id}`, { token: tokAdm })).status, 400);

const retSub = await callApi("POST", `/api/requests/${reqSub.data.id}/return-request`, {
  token: tokStu,
  body: {
    condition: "Good Working Condition",
    items: [
      { component_id: comp1.data.id, quantity: 2 },
      { component_id: comp2.data.id, quantity: 2 },
    ],
  },
});
assert.equal(retSub.status, 200);

// Duplicate return request against same original request must be blocked (409)
const dupRet = await callApi("POST", `/api/requests/${reqSub.data.id}/return-request`, {
  token: tokStu,
  body: {
    condition: "Good Working Condition",
    items: [{ component_id: comp1.data.id, quantity: 1 }],
  },
});
assert.ok([400, 409].includes(dupRet.status));

// Approve return -> stock restored
const retApp = await callApi("POST", `/api/return-requests/${retSub.data.id}/approve`, {
  token: tokFac,
  body: { remarks: "Verified & restocked" },
});
assert.equal(retApp.status, 200, JSON.stringify(retApp.data));
assert.equal(retApp.data.parent_status, "partially-returned");

// 9. Firebase Auth <-> D1 Profile Sync (Admin Create + Disable/Enable + RBAC)
const { privateKey: saPriv } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const saJson = JSON.stringify({
  client_email: "firebase-adminsdk@synthetic-track-a-dev.iam.gserviceaccount.com",
  private_key: saPriv.export({ type: "pkcs8", format: "pem" }).toString(),
  token_uri: "https://oauth2.googleapis.com/token",
});
let fbCreateCalled = false;
let fbDisableCalled = null;
const origFetchCrud = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = typeof url === "string" ? url : url.url;
  if (u === "https://oauth2.googleapis.com/token") {
    return new Response(JSON.stringify({ access_token: "crud_sa_tok", expires_in: 3600 }), { status: 200 });
  }
  if (u.endsWith("/accounts")) {
    fbCreateCalled = true;
    return new Response(JSON.stringify({ localId: "uid_new_fac_1" }), { status: 200 });
  }
  if (u.endsWith("/accounts:update")) {
    const b = JSON.parse(String(init.body || "{}"));
    fbDisableCalled = b.disableUser;
    return new Response(JSON.stringify({ localId: b.localId }), { status: 200 });
  }
  return origFetchCrud(url, init);
};

try {
  // Non-admin cannot create another user's profile
  assert.equal(
    (
      await callApi("POST", "/api/profiles/sync", {
        token: tokStu,
        body: { id: "prof_unauth", email: "x@kgkite.ac.in", role: "admin" },
      })
    ).status,
    403,
  );

  // Admin creates new Faculty with password -> creates Firebase Auth user + D1 profile with its own firebase_uid
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto
    .createHmac("sha256", SIGNING_KEY)
    .update(`POST|/api/profiles/sync|${HOST}|${ts}|${nonce}`)
    .digest("hex");
  const createProfRes = await worker.fetch(
    new Request(`https://${HOST}/api/profiles/sync`, {
      method: "POST",
      headers: {
        host: HOST,
        origin: ALLOWED_ORIGIN,
        authorization: `Bearer ${tokAdm}`,
        "x-edge-host": HOST,
        "x-edge-timestamp": ts,
        "x-edge-nonce": nonce,
        "x-edge-signature": sig,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        id: "prof_new_fac",
        email: "newfac@kgkite.ac.in",
        full_name: "New Faculty",
        role: "faculty",
        password: "TempPassword123!",
      }),
    }),
    {
      ENVIRONMENT: "development",
      FIREBASE_PROJECT_ID: PROJECT_ID,
      FIREBASE_SERVICE_ACCOUNT_JSON: saJson,
      DEV_JWKS_JSON: jwksJson,
      ALLOWED_ORIGINS: ALLOWED_ORIGIN,
      EDGE_REQUIRE_SIGNATURE: "true",
      EDGE_SIGNING_KEY: SIGNING_KEY,
      DB: d1,
    },
  );
  assert.equal(createProfRes.status, 200);
  const createdProf = await createProfRes.json();
  assert.equal(fbCreateCalled, true, "Admin profile creation with password must provision Firebase Auth");
  assert.equal(createdProf.firebase_uid, "uid_new_fac_1", "New profile must NOT inherit Admin's firebase_uid");

  // Admin disables user -> syncs disableUser: true to Firebase Auth + is_active: 0 to D1
  const ts2 = String(Math.floor(Date.now() / 1000));
  const nonce2 = `n-${crypto.randomUUID()}`;
  const sig2 = crypto
    .createHmac("sha256", SIGNING_KEY)
    .update(`PUT|/api/profiles/prof_new_fac|${HOST}|${ts2}|${nonce2}`)
    .digest("hex");
  const disRes = await worker.fetch(
    new Request(`https://${HOST}/api/profiles/prof_new_fac`, {
      method: "PUT",
      headers: {
        host: HOST,
        origin: ALLOWED_ORIGIN,
        authorization: `Bearer ${tokAdm}`,
        "x-edge-host": HOST,
        "x-edge-timestamp": ts2,
        "x-edge-nonce": nonce2,
        "x-edge-signature": sig2,
        "content-type": "application/json",
      },
      body: JSON.stringify({ is_active: false }),
    }),
    {
      ENVIRONMENT: "development",
      FIREBASE_PROJECT_ID: PROJECT_ID,
      FIREBASE_SERVICE_ACCOUNT_JSON: saJson,
      DEV_JWKS_JSON: jwksJson,
      ALLOWED_ORIGINS: ALLOWED_ORIGIN,
      EDGE_REQUIRE_SIGNATURE: "true",
      EDGE_SIGNING_KEY: SIGNING_KEY,
      DB: d1,
    },
  );
  assert.equal(disRes.status, 200);
  assert.equal(fbDisableCalled, true, "Disabling profile must sync disableUser=true to Firebase Auth");
  const disBody = await disRes.json();
  assert.equal(disBody.user.is_active, false);
} finally {
  globalThis.fetch = origFetchCrud;
}

console.log("ALL FACULTY & ADMIN CRUD + D1 PERSISTENCE + RBAC TESTS PASSED");
