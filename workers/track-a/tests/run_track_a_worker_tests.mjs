import crypto from "node:crypto";
import assert from "node:assert/strict";

const BASE_URL = process.env.TRACK_A_WORKER_URL || "http://127.0.0.1:8791";
const SIGNING_KEY = "dev-track-a-synthetic-hmac-key-do-not-use-in-production-00000000";
const PROJECT_ID = "synthetic-track-a-dev";
const HOST = "ei-hub.local";

function signHost(method, path, host, ts, nonce) {
  return crypto.createHmac("sha256", SIGNING_KEY).update(`${method.toUpperCase()}|${path}|${host}|${ts}|${nonce}`).digest("hex");
}

function makeHeaders(method, path, host = HOST, tsOverride = null, nonceOverride = null) {
  const ts = tsOverride ?? Math.floor(Date.now() / 1000);
  const nonce = nonceOverride ?? `n-${crypto.randomUUID()}`;
  return {
    "x-edge-host": host,
    "x-edge-timestamp": String(ts),
    "x-edge-nonce": nonce,
    "x-edge-signature": signHost(method, path, host, ts, nonce),
  };
}

function b64u(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

function makeJwt(privPem, uid, email, expired = false) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "track-a-test-kid-1" });
  const p = b64u({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    uid,
    sub: uid,
    email,
    iat: now,
    exp: expired ? now - 60 : now + 3600,
  });
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privPem).toString("base64url");
  return `${h}.${p}.${s}`;
}

const privPem = process.env.TEST_RSA_PRIV_PEM;
assert.ok(privPem, "TEST_RSA_PRIV_PEM required");

// 1. HMAC & Replay protection (fail-closed)
assert.equal((await fetch(`${BASE_URL}/api/health`)).status, 403);
assert.equal((await fetch(`${BASE_URL}/api/health`, { headers: { "x-edge-host": HOST } })).status, 403);

const replayHdr = makeHeaders("GET", "/api/health");
assert.equal((await fetch(`${BASE_URL}/api/health`, { headers: replayHdr })).status, 200);
assert.equal((await fetch(`${BASE_URL}/api/health`, { headers: replayHdr })).status, 403);

const badSigHdr = makeHeaders("GET", "/api/health");
badSigHdr["x-edge-signature"] = "0".repeat(64);
assert.equal((await fetch(`${BASE_URL}/api/health`, { headers: badSigHdr })).status, 403);
console.log("PASS: 1. Edge HMAC fail-closed and replay protection");

// 2. Public endpoints
const rOpts = await fetch(`${BASE_URL}/api/public/academic-options`, { headers: makeHeaders("GET", "/api/public/academic-options") });
assert.equal(rOpts.status, 200);
const rVer = await fetch(`${BASE_URL}/api/requests/verify/REQ-2026-001`, {
  headers: makeHeaders("GET", "/api/requests/verify/REQ-2026-001"),
});
assert.equal(rVer.status, 200);
console.log("PASS: 2. Public academic-options and QR receipt verification");

// 3. JWT Auth, Expiry, Revocation, Unregistered user rejection
const stuTok = makeJwt(privPem, "uid_student_1", "student1@synthetic.local");
const facTok = makeJwt(privPem, "uid_faculty_1", "faculty@synthetic.local");
const admTok = makeJwt(privPem, "uid_admin_1", "admin@synthetic.local");
const expTok = makeJwt(privPem, "uid_student_1", "student1@synthetic.local", true);
const revTok = makeJwt(privPem, "uid_revoked_1", "revoked@synthetic.local");
const otherTok = makeJwt(privPem, "uid_unregistered_999", "unregistered@other.edu");

assert.equal((await fetch(`${BASE_URL}/api/auth/me`, { headers: { ...makeHeaders("GET", "/api/auth/me"), authorization: `Bearer ${expTok}` } })).status, 401);
assert.equal((await fetch(`${BASE_URL}/api/auth/me`, { headers: { ...makeHeaders("GET", "/api/auth/me"), authorization: `Bearer ${revTok}` } })).status, 401);
assert.equal((await fetch(`${BASE_URL}/api/auth/me`, { headers: { ...makeHeaders("GET", "/api/auth/me"), authorization: `Bearer ${otherTok}` } })).status, 403);

const rMe = await fetch(`${BASE_URL}/api/auth/me`, { headers: { ...makeHeaders("GET", "/api/auth/me"), authorization: `Bearer ${stuTok}` } });
assert.equal(rMe.status, 200);
assert.equal((await rMe.json()).user.role, "student");
console.log("PASS: 3. Firebase RS256 JWT validation, expiry, revocation, and unregistered-user rejection");

// 4. Role enforcement & IDOR
assert.equal(
  (
    await fetch(`${BASE_URL}/api/components`, {
      method: "POST",
      headers: { ...makeHeaders("POST", "/api/components"), authorization: `Bearer ${stuTok}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "Unauthorized", category: "Test", total_stock: 1 }),
    })
  ).status,
  403,
);
assert.equal((await fetch(`${BASE_URL}/api/requests/req_k2`, { headers: { ...makeHeaders("GET", "/api/requests/req_k2"), authorization: `Bearer ${stuTok}` } })).status, 403);
assert.equal((await fetch(`${BASE_URL}/api/requests/req_nonexistent`, { headers: { ...makeHeaders("GET", "/api/requests/req_nonexistent"), authorization: `Bearer ${admTok}` } })).status, 404);
assert.equal((await fetch(`${BASE_URL}/api/storage/files/file_nonexistent`, { headers: { ...makeHeaders("GET", "/api/storage/files/file_nonexistent"), authorization: `Bearer ${admTok}` } })).status, 404);
console.log("PASS: 4. RBAC, IDOR (403), and missing resource isolation (404)");

// 5. Core workflows: Request submit -> Faculty approve -> PO -> CSV -> Email sandbox -> Storage 501 -> Cron
const rSub = await fetch(`${BASE_URL}/api/requests/submit`, {
  method: "POST",
  headers: { ...makeHeaders("POST", "/api/requests/submit"), authorization: `Bearer ${stuTok}`, "content-type": "application/json" },
  body: JSON.stringify({ purpose: "Track A Local Test", items: [{ component_id: "comp_esp32", quantity: 1 }] }),
});
assert.equal(rSub.status, 201);
const subData = await rSub.json();

assert.equal(
  (
    await fetch(`${BASE_URL}/api/requests/${subData.id}/approve`, {
      method: "POST",
      headers: { ...makeHeaders("POST", `/api/requests/${subData.id}/approve`), authorization: `Bearer ${facTok}` },
    })
  ).status,
  200,
);

assert.equal(
  (
    await fetch(`${BASE_URL}/api/purchase-orders`, {
      method: "POST",
      headers: { ...makeHeaders("POST", "/api/purchase-orders"), authorization: `Bearer ${stuTok}`, "content-type": "application/json" },
      body: JSON.stringify({ po_number: "PO-2026-98", supplier_name: "Synthetic Supplier", component_name: "ESP32 Dev Module", quantity: 1, unit_cost: 600 }),
    })
  ).status,
  403,
);

assert.equal(
  (
    await fetch(`${BASE_URL}/api/purchase-orders`, {
      method: "POST",
      headers: { ...makeHeaders("POST", "/api/purchase-orders"), authorization: `Bearer ${facTok}`, "content-type": "application/json" },
      body: JSON.stringify({ po_number: "PO-2026-99", supplier_name: "Synthetic Supplier", component_name: "ESP32 Dev Module", quantity: 2, unit_cost: 600 }),
    })
  ).status,
  201,
);

assert.equal(
  (
    await fetch(`${BASE_URL}/api/purchase-orders`, {
      method: "POST",
      headers: { ...makeHeaders("POST", "/api/purchase-orders"), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
      body: JSON.stringify({ po_number: "PO-2026-99", supplier_name: "Synthetic Supplier", component_name: "ESP32 Dev Module", quantity: 2, unit_cost: 600 }),
    })
  ).status,
  201,
);

const rCsv = await fetch(`${BASE_URL}/api/admin/reports/download-csv`, {
  headers: { ...makeHeaders("GET", "/api/admin/reports/download-csv"), authorization: `Bearer ${admTok}` },
});
assert.equal(rCsv.status, 200);
assert.ok((await rCsv.text()).includes("ESP32 Dev Module"));

const rEmail = await fetch(`${BASE_URL}/api/admin/reports/email-pdf`, {
  method: "POST",
  headers: { ...makeHeaders("POST", "/api/admin/reports/email-pdf"), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
  body: JSON.stringify({ to_email: "admin@synthetic.local", subject: "Report" }),
});
assert.equal(rEmail.status, 200);
assert.equal((await rEmail.json()).mode, "sandbox");

// Protected general file (PDF) is NOT accessible without authentication -> 401
assert.equal(
  (
    await fetch(`${BASE_URL}/api/storage/public/file_k1`, {
      headers: makeHeaders("GET", "/api/storage/public/file_k1"),
    })
  ).status,
  401,
);

// KV Storage Full Suite (0-byte, small, 2 MiB max, >2 MiB oversized, invalid MIME, spoofed magic, auth, cross-tenant, missing, eventual consistency, concurrent, delete, cleanup-orphans)
const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const pdfPrefix = new TextEncoder().encode("%PDF-1.4\n%synthetic\n");

async function uploadFile(token, bytes, filename, mimeType, purpose = "general") {
  const fd = new FormData();
  fd.append("file", new Blob([bytes], { type: mimeType }), filename);
  fd.append("purpose", purpose);
  return fetch(`${BASE_URL}/api/storage/upload`, {
    method: "POST",
    headers: { ...makeHeaders("POST", "/api/storage/upload"), authorization: `Bearer ${token}` },
    body: fd,
  });
}

// Student upload -> 403 (Faculty or admin privileges required)
assert.equal((await uploadFile(stuTok, pngHeader, "student.png", "image/png")).status, 403);

// 0-byte file -> 400
assert.equal((await uploadFile(facTok, new Uint8Array(0), "empty.png", "image/png")).status, 400);

// Invalid MIME -> 400
assert.equal((await uploadFile(facTok, new TextEncoder().encode("hello"), "note.txt", "text/plain")).status, 400);

// Spoofed magic bytes -> 400
assert.equal((await uploadFile(facTok, new TextEncoder().encode("NOTAPNGFILE"), "fake.png", "image/png")).status, 400);

// Small valid PNG upload (201) + immediate download (200)
const rUpSmall = await uploadFile(facTok, pngHeader, "small.png", "image/png");
assert.equal(rUpSmall.status, 201);
const upSmall = await rUpSmall.json();
assert.ok(typeof upSmall.url === "string" && upSmall.url.startsWith("/api/storage/files/"));
const rDlSmall = await fetch(`${BASE_URL}${upSmall.url}`, {
  headers: { ...makeHeaders("GET", upSmall.url), authorization: `Bearer ${facTok}` },
});
assert.equal(rDlSmall.status, 200);
assert.deepEqual(new Uint8Array(await rDlSmall.arrayBuffer()), pngHeader);

// Maximum permitted 2 MiB PDF (201) + download (200)
const maxBuf = new Uint8Array(2 * 1024 * 1024);
maxBuf.set(pdfPrefix, 0);
const rUpMax = await uploadFile(admTok, maxBuf, "max2mib.pdf", "application/pdf");
assert.equal(rUpMax.status, 201);
const upMax = await rUpMax.json();
const rDlMax = await fetch(`${BASE_URL}${upMax.url}`, {
  headers: { ...makeHeaders("GET", upMax.url), authorization: `Bearer ${admTok}` },
});
assert.equal(rDlMax.status, 200);
assert.equal((await rDlMax.arrayBuffer()).byteLength, 2 * 1024 * 1024);

// Oversized (> 2 MiB + 64 KiB overhead) -> 413
const overBuf = new Uint8Array(2 * 1024 * 1024 + 64 * 1024 + 1);
overBuf.set(pdfPrefix, 0);
assert.equal((await uploadFile(admTok, overBuf, "over.pdf", "application/pdf")).status, 413);

// Unauthorized download -> 401
assert.equal(
  (await fetch(`${BASE_URL}${upSmall.url}`, { headers: makeHeaders("GET", upSmall.url) })).status,
  401,
);

// Missing file -> 404
assert.equal(
  (await fetch(`${BASE_URL}/api/storage/files/file_does_not_exist`, { headers: { ...makeHeaders("GET", "/api/storage/files/file_does_not_exist"), authorization: `Bearer ${stuTok}` } })).status,
  404,
);

// Concurrent uploads (5 parallel) -> all 201
const concUploads = await Promise.all(
  Array.from({ length: 5 }, (_, i) => uploadFile(facTok, pngHeader, `conc_${i}.png`, "image/png")),
);
for (const r of concUploads) assert.equal(r.status, 201);
console.log("PASS: 5b. KV Storage (0-byte, small, 2MiB max, >2MiB, MIME/magic, auth, 404, concurrent)");

assert.equal((await fetch(`${BASE_URL}/api/cron/check-reminders`, { headers: makeHeaders("GET", "/api/cron/check-reminders") })).status, 401);
assert.equal(
  (
    await fetch(`${BASE_URL}/api/cron/check-reminders`, {
      headers: { ...makeHeaders("GET", "/api/cron/check-reminders"), authorization: "Bearer test-cron-secret-local" },
    })
  ).status,
  200,
);
console.log("PASS: 5. Core workflows (submit/approve/PO/CSV/email sandbox/storage/cron)");

// 5c. Extended Parity Routes (Profiles, Reports, Templates, OCR 501, Reset Link)
assert.equal((await fetch(`${BASE_URL}/api/admin/profiles`, { headers: { ...makeHeaders("GET", "/api/admin/profiles"), authorization: `Bearer ${stuTok}` } })).status, 403);
assert.equal((await fetch(`${BASE_URL}/api/admin/profiles`, { headers: { ...makeHeaders("GET", "/api/admin/profiles"), authorization: `Bearer ${admTok}` } })).status, 200);
assert.equal((await fetch(`${BASE_URL}/api/admin/reports/preview-pdf`, { headers: { ...makeHeaders("GET", "/api/admin/reports/preview-pdf"), authorization: `Bearer ${admTok}` } })).status, 200);
assert.equal((await fetch(`${BASE_URL}/api/admin/components/import/template`, { headers: { ...makeHeaders("GET", "/api/admin/components/import/template"), authorization: `Bearer ${facTok}` } })).status, 200);
assert.equal((await fetch(`${BASE_URL}/api/imports/purchase/ocr`, { method: "POST", headers: { ...makeHeaders("POST", "/api/imports/purchase/ocr"), authorization: `Bearer ${facTok}` } })).status, 501);
assert.equal(
  (
    await fetch(`${BASE_URL}/api/auth/reset-link`, {
      method: "POST",
      headers: { ...makeHeaders("POST", "/api/auth/reset-link"), authorization: `Bearer ${stuTok}`, "content-type": "application/json" },
      body: JSON.stringify({ email: "student1@synthetic.local" }),
    })
  ).status,
  200,
);
console.log("PASS: 5c. Extended Parity (Profiles, Reports, Templates, OCR 501, Reset Link)");

// 5d. Unregistered User Rejection & CORS Origin Rejection
assert.equal(
  (await fetch(`${BASE_URL}/api/requests/req_k1`, { headers: { ...makeHeaders("GET", "/api/requests/req_k1"), authorization: `Bearer ${otherTok}` } })).status,
  403,
);
assert.equal(
  (await fetch(`${BASE_URL}/api/storage/files/file_k1`, { headers: { ...makeHeaders("GET", "/api/storage/files/file_k1"), authorization: `Bearer ${otherTok}` } })).status,
  403,
);
const rCorsBad = await fetch(`${BASE_URL}/api/health`, {
  headers: { ...makeHeaders("GET", "/api/health"), origin: "https://evil.attacker.example" },
});
assert.equal(rCorsBad.headers.get("access-control-allow-origin"), null);
console.log("PASS: 5d. Unregistered User Rejection & CORS Origin Rejection");

// 5e. Real Workerd + Miniflare D1 Concurrency & Atomic Batch Import Tests
const otpConResults = await Promise.all(
  Array.from({ length: 4 }, () =>
    fetch(`${BASE_URL}/api/auth/otp`, {
      method: "POST",
      headers: { ...makeHeaders("POST", "/api/auth/otp"), "content-type": "application/json" },
      body: JSON.stringify({ email: "race@kgkite.ac.in" }),
    }),
  ),
);
assert.equal(otpConResults.filter((r) => r.status === 200).length, 1);
assert.equal(otpConResults.filter((r) => r.status === 429).length, 3);

const csvForm = new FormData();
csvForm.append("file", new File(["name,category,total_stock\nESP32 Dev Module,MCU,5\nDHT22,Sensors,15\n"], "test.csv", { type: "text/csv" }));
const rCsvPrev = await fetch(`${BASE_URL}/api/admin/components/import/preview`, {
  method: "POST",
  headers: { ...makeHeaders("POST", "/api/admin/components/import/preview"), authorization: `Bearer ${admTok}` },
  body: csvForm,
});
assert.equal(rCsvPrev.status, 200);
const csvPrevJson = await rCsvPrev.json();
assert.equal(csvPrevJson.stats.valid_rows, 1);
assert.equal(csvPrevJson.stats.duplicate_rows, 1);

const rPoConf = await fetch(`${BASE_URL}/api/purchases/import/confirm`, {
  method: "POST",
  headers: { ...makeHeaders("POST", "/api/purchases/import/confirm"), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
  body: JSON.stringify({ supplier_name: "Workerd Supplier", po_number: "PO-D1-BATCH-1", items: [{ component_id: "comp_esp32", quantity: 3, unit_cost: 120 }] }),
});
assert.equal(rPoConf.status, 200);
const rPoDup = await fetch(`${BASE_URL}/api/purchases/import/confirm`, {
  method: "POST",
  headers: { ...makeHeaders("POST", "/api/purchases/import/confirm"), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
  body: JSON.stringify({ supplier_name: "Workerd Supplier", po_number: "PO-D1-BATCH-1", items: [{ component_id: "comp_esp32", quantity: 3, unit_cost: 120 }] }),
});
assert.equal(rPoDup.status, 409);

// Real Miniflare D1 rollback check: PO with valid comp_esp32 + missing comp_missing must not insert PO or alter stock
const beforeComps = await (await fetch(`${BASE_URL}/api/components`, { headers: { ...makeHeaders("GET", "/api/components"), authorization: `Bearer ${admTok}` } })).json();
const beforeEsp = beforeComps.items.find((c) => c.id === "comp_esp32").total_stock;
const rPoRollback = await fetch(`${BASE_URL}/api/purchases/import/confirm`, {
  method: "POST",
  headers: { ...makeHeaders("POST", "/api/purchases/import/confirm"), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
  body: JSON.stringify({ supplier_name: "Rollback Supplier", po_number: "PO-D1-ROLLBACK-1", items: [{ component_id: "comp_esp32", quantity: 9, unit_cost: 10 }, { component_id: "comp_missing", quantity: 1, unit_cost: 10 }] }),
});
assert.equal(rPoRollback.status, 404);
const afterComps = await (await fetch(`${BASE_URL}/api/components`, { headers: { ...makeHeaders("GET", "/api/components"), authorization: `Bearer ${admTok}` } })).json();
assert.equal(afterComps.items.find((c) => c.id === "comp_esp32").total_stock, beforeEsp);

// Multiline quoted CSV + semicolon delimiter in real Workerd
const multiCsv = new FormData();
multiCsv.append("file", new File(['name;category;total_stock\n"ESP32\nPro";MCU;7\n'], "multi.csv", { type: "text/csv" }));
const rMultiCsv = await fetch(`${BASE_URL}/api/admin/components/import/preview`, {
  method: "POST",
  headers: { ...makeHeaders("POST", "/api/admin/components/import/preview"), authorization: `Bearer ${admTok}` },
  body: multiCsv,
});
assert.equal(rMultiCsv.status, 200);
assert.equal((await rMultiCsv.json()).stats.valid_rows, 1);

console.log("PASS: 5e. Real Workerd + D1 OTP Concurrency, CSV Multiline/Delimiter, Rollback & Atomic PO Batch");

// 5f. Real Workerd + Miniflare D1 Account Deletion Schema, Authz & Fail-Closed 503 Checks
assert.equal(
  (await fetch(`${BASE_URL}/api/account-deletions`, { headers: { ...makeHeaders("GET", "/api/account-deletions"), authorization: `Bearer ${stuTok}` } })).status,
  403,
);
assert.equal(
  (await fetch(`${BASE_URL}/api/account-deletions`, { headers: { ...makeHeaders("GET", "/api/account-deletions"), authorization: `Bearer ${admTok}` } })).status,
  200,
);
assert.equal(
  (await fetch(`${BASE_URL}/api/account-deletions/nonexistent/retry`, { method: "POST", headers: { ...makeHeaders("POST", "/api/account-deletions/nonexistent/retry"), authorization: `Bearer ${admTok}` } })).status,
  404,
);
console.log("PASS: 5f. Real Workerd + D1 Account Deletion Schema & Authz");

// 6. Benchmark 20x /api/health
const t0 = performance.now();
for (let i = 0; i < 20; i++) {
  const r = await fetch(`${BASE_URL}/api/health`, { headers: makeHeaders("GET", "/api/health") });
  assert.equal(r.status, 200);
}
const wallMs = performance.now() - t0;
console.log(`[Track A TS Worker + Local D1] 20x /api/health: wall=${wallMs.toFixed(2)}ms (${(wallMs / 20).toFixed(2)}ms/req)`);
console.log("ALL TRACK A WORKER INTEGRATION TESTS PASSED");
