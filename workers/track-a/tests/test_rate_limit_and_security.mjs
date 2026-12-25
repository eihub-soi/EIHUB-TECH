import assert from "node:assert/strict";
import {
  checkAuthenticatedRateLimit,
  checkPreAuthRateLimit,
  clearRateLimitBucketsForTests,
  recordAuthFailure,
} from "../src/rate_limit.ts";

clearRateLimitBucketsForTests();

// 1. Pre-auth sensitive endpoint rate limit
const otpReq = new Request("https://testcase-ei.vercel.app/api/auth/otp", {
  method: "POST",
  headers: { "cf-connecting-ip": "203.0.113.10" },
});
for (let i = 0; i < 3; i++) {
  assert.equal(checkPreAuthRateLimit(otpReq, { AUTH_RATE_LIMIT_MAX: "5" }).allowed, true);
}
const otpBlocked = checkPreAuthRateLimit(otpReq, { AUTH_RATE_LIMIT_MAX: "5" });
assert.equal(otpBlocked.allowed, false);
assert.equal(otpBlocked.scope, "pre_auth_sensitive");
assert.ok(otpBlocked.retryAfter >= 1);

// 2. Authenticated tier isolation across users behind shared campus NAT IP
clearRateLimitBucketsForTests();
const uploadReq = new Request("https://testcase-ei.vercel.app/api/imports/components/analyze", {
  method: "POST",
  headers: { "cf-connecting-ip": "198.51.100.1", authorization: "Bearer token_a" },
});
for (let i = 0; i < 10; i++) {
  const resA = await checkAuthenticatedRateLimit(uploadReq, "ei-hub", "stu_a", { RATE_LIMIT_MAX: "100" });
  assert.equal(resA.allowed, true);
  assert.equal(resA.limit, 30);
}
const blockedA = await checkAuthenticatedRateLimit(uploadReq, "ei-hub", "stu_a", { RATE_LIMIT_MAX: "100" });
assert.equal(blockedA.allowed, false);
assert.equal(blockedA.limit, 10);
assert.equal(blockedA.remaining, 0);

// User B on same campus NAT IP must NOT be blocked by User A's flood
const resB = await checkAuthenticatedRateLimit(uploadReq, "ei-hub", "stu_b", { RATE_LIMIT_MAX: "100" });
assert.equal(resB.allowed, true);

// 3. Auth failure lockout
clearRateLimitBucketsForTests();
const badReq = new Request("https://testcase-ei.vercel.app/api/profiles", {
  headers: { "cf-connecting-ip": "203.0.113.99" },
});
for (let i = 0; i < 10; i++) {
  recordAuthFailure(badReq, { AUTH_FAIL_LIMIT: "10" });
}
const failBlocked = checkPreAuthRateLimit(badReq, { AUTH_FAIL_LIMIT: "10" });
assert.equal(failBlocked.allowed, false);
assert.equal(failBlocked.scope, "auth_failure");

console.log("ALL RATE LIMIT & LOGIN PROTECTION TESTS PASSED");
