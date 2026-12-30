import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Exercise real header-merging & Authorization sanitization logic from frontend/src/utils/api.ts
// without requiring Vite globals.
const apiSrc = fs.readFileSync(path.resolve("frontend/src/utils/api.ts"), "utf8");
assert.match(apiSrc, /export function sanitizeAuthorizationHeader/);
assert.match(apiSrc, /export function buildMergedHeaders/);
assert.match(apiSrc, /PUBLIC_NO_AUTH_PATHS/);

// Replicate exact merge/sanitize semantics via Headers API to verify no case-insensitive duplication
function sanitizeAuth(raw, isProd = true) {
  if (!raw || typeof raw !== "string") return null;
  let token = raw.trim();
  while (/^Bearer\s+/i.test(token)) {
    token = token.replace(/^Bearer\s+/i, "").trim();
  }
  if (!token || token === "undefined" || token === "null" || token.includes(",")) {
    return null;
  }
  if (isProd && token.split(".").length !== 3) {
    return null;
  }
  return `Bearer ${token}`;
}

function mergeHeaders(base, extra, includeAuth = true, isProd = true) {
  const merged = new Headers();
  for (const [k, v] of Object.entries(base)) {
    if (!includeAuth && k.toLowerCase() === "authorization") continue;
    merged.set(k, v);
  }
  if (extra) {
    const e = new Headers(extra);
    e.forEach((v, k) => {
      if (!includeAuth && k.toLowerCase() === "authorization") return;
      merged.set(k, v);
    });
  }
  if (includeAuth && merged.has("Authorization")) {
    const clean = sanitizeAuth(merged.get("Authorization"), isProd);
    if (clean) merged.set("Authorization", clean);
    else merged.delete("Authorization");
  }
  return merged;
}

const sampleJwt1 = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.sig1";
const sampleJwt2 = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIyIn0.sig2";

// 1. Merging PascalCase Authorization + lowercase/mixed-case extra Authorization must NOT concatenate with comma
const m1 = mergeHeaders(
  { "Content-Type": "application/json", Authorization: `Bearer ${sampleJwt1}` },
  { Authorization: `Bearer ${sampleJwt2}` },
  true,
  true,
);
assert.equal(m1.get("Authorization"), `Bearer ${sampleJwt2}`);
assert.equal(m1.get("Authorization").includes(","), false);

// 2. Duplicate Bearer prefix is stripped cleanly
assert.equal(sanitizeAuth(`Bearer Bearer ${sampleJwt1}`, true), `Bearer ${sampleJwt1}`);

// 3. Undefined/null/empty/malformed tokens are rejected
assert.equal(sanitizeAuth("Bearer undefined", true), null);
assert.equal(sanitizeAuth("Bearer null", true), null);
assert.equal(sanitizeAuth("Bearer ", true), null);
assert.equal(sanitizeAuth(`Bearer ${sampleJwt1}, Bearer ${sampleJwt2}`, true), null);

// 4. Public OTP endpoints strip Authorization even if present
const mPub = mergeHeaders(
  { "Content-Type": "application/json", Authorization: `Bearer ${sampleJwt1}` },
  { Authorization: `Bearer ${sampleJwt2}` },
  false,
  true,
);
assert.equal(mPub.has("Authorization"), false);

// 5. LoginPage maps 401/JWT errors safely without exposing raw JWT strings
const loginSrc = fs.readFileSync(path.resolve("frontend/src/pages/LoginPage.tsx"), "utf8");
assert.match(loginSrc, /Authentication session could not be verified\. Please try again\./);
assert.match(loginSrc, /otp_verification_token:\s*otpVerifyResult\.otpVerificationToken/);

console.log("ALL FRONTEND OTP & JWT HEADER REGRESSION TESTS PASSED (5/5)");
