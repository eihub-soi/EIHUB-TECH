import assert from "node:assert/strict";
import {
  checkLoginCooldown,
  clearLoginFailures,
  recordLoginFailure,
} from "./utils/loginThrottle.ts";

const email = "student@kgkite.ac.in";
clearLoginFailures(email);

// 1-4 wrong password attempts -> generic anti-enumeration error, no cooldown
for (let i = 1; i <= 4; i++) {
  const res = recordLoginFailure(email, "auth/wrong-password", 1000);
  assert.equal(res.retryAfterSec, 0);
  assert.equal(res.message, "Invalid ID/password");
  assert.equal(checkLoginCooldown(email, 1000).blocked, false);
}

// 5th wrong password attempt -> 30s cooldown
const res5 = recordLoginFailure(email, "auth/invalid-credential", 1000);
assert.equal(res5.retryAfterSec, 30);
assert.ok(res5.message.includes("30s"));
assert.deepEqual(checkLoginCooldown(email, 10_000), { blocked: true, retryAfterSec: 21 });
assert.deepEqual(checkLoginCooldown(email, 32_000), { blocked: false, retryAfterSec: 0 });

// Firebase auth/too-many-requests -> immediate 60s cooldown & clear message
clearLoginFailures(email);
const resFirebase = recordLoginFailure(email, "auth/too-many-requests", 5000);
assert.equal(resFirebase.retryAfterSec, 60);
assert.ok(resFirebase.message.includes("60s"));
assert.deepEqual(checkLoginCooldown(email, 25_000), { blocked: true, retryAfterSec: 40 });

// Successful login clears failures
clearLoginFailures(email);
assert.deepEqual(checkLoginCooldown(email, 25_000), { blocked: false, retryAfterSec: 0 });

console.log("ALL LOGIN PROTECTION TESTS PASSED");
