import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runHealthMonitor } from "./health_monitor.mjs";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "eihub-uptime-test-"));
const noSleep = async () => {};

function makeMockFetch(overrides = {}, emailLog = []) {
  const attemptCounts = new Map();
  const mockFetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith("https://api.brevo.com/")) {
      const body = JSON.parse(String(init?.body || "{}"));
      emailLog.push(body);
      if (overrides.brevoStatus) {
        return new Response("err", { status: overrides.brevoStatus });
      }
      return new Response(JSON.stringify({ messageId: "ok" }), { status: 201 });
    }

    const n = (attemptCounts.get(u) || 0) + 1;
    attemptCounts.set(u, n);
    if (overrides[u]) {
      return overrides[u](n, init);
    }

    if (u.endsWith("/api/health") && u.includes("workers.dev")) {
      return new Response(JSON.stringify({ detail: "Missing edge signature." }), { status: 403 });
    }
    if (u.endsWith("/api/health")) {
      return new Response(JSON.stringify({ status: "ok", database_connected: true, db_latency_ms: 42 }), { status: 200 });
    }
    if (u.endsWith("/api/public/academic-options")) {
      return new Response(JSON.stringify({ departments: [{ id: "d1", name: "ECE" }] }), { status: 200 });
    }
    if (u.endsWith("/api/auth/me")) {
      return new Response(JSON.stringify({ detail: "Missing Bearer authorization token." }), { status: 401 });
    }
    if (u.endsWith("/")) {
      return new Response('<html><title>EI HUB</title><body><div id="root"></div></body></html>', { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  mockFetch.attemptCounts = attemptCounts;
  return mockFetch;
}

const baseOpts = (stateFile, fetchImpl, extra = {}) => ({
  siteUrl: "https://ei-hub.vercel.app",
  workerUrl: "https://eihub-track-a-worker-production.eihubsoi.workers.dev",
  statePath: stateFile,
  fetchImpl,
  sleepImpl: noSleep,
  brevoApiKey: "xkeysib-test-not-real",
  alertEmail: "ops@example.com",
  dryRun: false,
  failureThreshold: 2,
  ...extra,
});

// 1. All probes healthy (including expected 401 and 403)
{
  const emails = [];
  const stateFile = path.join(tmpDir, "s1.json");
  const r = await runHealthMonitor(baseOpts(stateFile, makeMockFetch({}, emails)));
  assert.equal(r.status, "healthy");
  assert.equal(r.checks.length, 5);
  assert.equal(r.checks.find((c) => c.name === "auth_unauthenticated_guard")?.status, 401);
  assert.equal(r.checks.find((c) => c.name === "worker_edge_hmac_guard")?.status, 403);
  assert.equal(r.alert_action, "none");
  assert.equal(emails.length, 0);
}

// 2. Frontend unavailable (503)
{
  const stateFile = path.join(tmpDir, "s2.json");
  const f = makeMockFetch({ "https://ei-hub.vercel.app/": () => new Response("down", { status: 503 }) });
  const r = await runHealthMonitor(baseOpts(stateFile, f, { failureThreshold: 1 }));
  assert.equal(r.status, "unhealthy");
  assert.ok(r.failures[0].includes("frontend_root"));
  assert.equal(f.attemptCounts.get("https://ei-hub.vercel.app/"), 3, "503 must retry up to 3 attempts");
}

// 3. Worker unavailable (502) & D1 disconnected
{
  const stateFile = path.join(tmpDir, "s3.json");
  const r502 = await runHealthMonitor(baseOpts(stateFile, makeMockFetch({
    "https://ei-hub.vercel.app/api/health": () => new Response("bad gateway", { status: 502 }),
  })));
  assert.equal(r502.status, "unhealthy");

  const rD1 = await runHealthMonitor(baseOpts(stateFile, makeMockFetch({
    "https://ei-hub.vercel.app/api/health": () => new Response(JSON.stringify({ status: "ok", database_connected: false }), { status: 200 }),
  })));
  assert.equal(rD1.status, "unhealthy");
  assert.ok(rD1.failures.some((x) => x.includes("database_connected is false")));
}

// 4. HTTP 500 & HTTP 429 (429 must NOT retry)
{
  const stateFile = path.join(tmpDir, "s4.json");
  const f500 = makeMockFetch({ "https://ei-hub.vercel.app/api/public/academic-options": () => new Response("err", { status: 500 }) });
  const r500 = await runHealthMonitor(baseOpts(stateFile, f500));
  assert.equal(r500.status, "unhealthy");
  assert.equal(f500.attemptCounts.get("https://ei-hub.vercel.app/api/public/academic-options"), 3);

  const f429 = makeMockFetch({ "https://ei-hub.vercel.app/api/public/academic-options": () => new Response("rl", { status: 429 }) });
  const r429 = await runHealthMonitor(baseOpts(stateFile, f429));
  assert.equal(r429.status, "unhealthy");
  assert.equal(f429.attemptCounts.get("https://ei-hub.vercel.app/api/public/academic-options"), 1, "429 must not retry");
}

// 5. Timeout & transient network failure recovery on retry
{
  const stateFile = path.join(tmpDir, "s5.json");
  const fTimeout = makeMockFetch({
    "https://ei-hub.vercel.app/": () => { throw Object.assign(new Error("The operation timed out"), { name: "AbortError" }); },
  });
  const rTimeout = await runHealthMonitor(baseOpts(stateFile, fTimeout));
  assert.equal(rTimeout.status, "unhealthy");
  assert.equal(fTimeout.attemptCounts.get("https://ei-hub.vercel.app/"), 3);

  const fTransient = makeMockFetch({
    "https://ei-hub.vercel.app/": (attempt) => {
      if (attempt === 1) throw new Error("ECONNRESET");
      return new Response('<html><title>EI HUB</title><body><div id="root"></div></body></html>', { status: 200 });
    },
  });
  const rTransient = await runHealthMonitor(baseOpts(stateFile, fTransient));
  assert.equal(rTransient.status, "healthy");
  assert.equal(fTransient.attemptCounts.get("https://ei-hub.vercel.app/"), 2);
}

// 6. Consecutive failure threshold, duplicate suppression, recovery alert, duration & state persistence
{
  const emails = [];
  const stateFile = path.join(tmpDir, "s6.json");
  const downFetch = makeMockFetch({ "https://ei-hub.vercel.app/api/health": () => new Response("down", { status: 503 }) }, emails);
  const upFetch = makeMockFetch({}, emails);
  const t0 = new Date("2026-12-29T10:00:00.000Z").getTime();

  // Run 1: 1st failure -> pending_threshold, 0 emails
  const r1 = await runHealthMonitor(baseOpts(stateFile, downFetch, { nowFn: () => new Date(t0) }));
  assert.equal(r1.alert_action, "pending_threshold");
  assert.equal(emails.length, 0);

  // Run 2 (+5m): 2nd consecutive failure -> outage_alert, 1 email
  const r2 = await runHealthMonitor(baseOpts(stateFile, downFetch, { nowFn: () => new Date(t0 + 5 * 60_000) }));
  assert.equal(r2.alert_action, "outage_alert");
  assert.equal(emails.length, 1);
  assert.match(emails[0].subject, /Outage Detected/);
  assert.ok(!emails[0].textContent.includes("xkeysib-test-not-real"), "Secret must not appear in alert");

  // Run 3 (+10m): still down -> outage_suppressed, still 1 email
  const r3 = await runHealthMonitor(baseOpts(stateFile, downFetch, { nowFn: () => new Date(t0 + 10 * 60_000) }));
  assert.equal(r3.alert_action, "outage_suppressed");
  assert.equal(emails.length, 1);

  // Run 4 (+15m): recovered -> recovery_alert with 15m 0s duration, 2 emails total
  const r4 = await runHealthMonitor(baseOpts(stateFile, upFetch, { nowFn: () => new Date(t0 + 15 * 60_000) }));
  assert.equal(r4.status, "healthy");
  assert.equal(r4.alert_action, "recovery_alert");
  assert.equal(emails.length, 2);
  assert.match(emails[1].subject, /Service Restored/);
  assert.match(emails[1].textContent, /15m 0s/);

  // Run 5 (+20m): stays healthy -> recovery suppressed, still 2 emails
  const r5 = await runHealthMonitor(baseOpts(stateFile, upFetch, { nowFn: () => new Date(t0 + 20 * 60_000) }));
  assert.equal(r5.alert_action, "none");
  assert.equal(emails.length, 2);
}

// 7. Dry-run mode sends zero emails even on outage
{
  const emails = [];
  const stateFile = path.join(tmpDir, "s7.json");
  const downFetch = makeMockFetch({ "https://ei-hub.vercel.app/": () => new Response("down", { status: 503 }) }, emails);
  const r = await runHealthMonitor(baseOpts(stateFile, downFetch, { failureThreshold: 1, dryRun: true }));
  assert.equal(r.alert_action, "outage_alert");
  assert.equal(r.alert_result.skipped, true);
  assert.equal(emails.length, 0);
}

// 8. Workflow cache key format, run-attempt uniqueness, restore-keys, and non-blocking cache steps
{
  const workflowPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.github/workflows/uptime-monitor.yml");
  const wf = fs.readFileSync(workflowPath, "utf8");
  const keys = [...wf.matchAll(/key:\s*(uptime-state-[^\r\n]+)/g)].map((m) => m[1].trim());
  assert.equal(keys.length, 2, "Workflow must define both restore and save cache keys");
  assert.equal(keys[0], "uptime-state-${{ github.run_id }}-${{ github.run_attempt }}");
  assert.equal(keys[0], keys[1], "Restore and save cache keys must match identically");
  assert.match(wf, /restore-keys:\s*\|\r?\n\s*uptime-state-/);
  assert.match(wf, /cancel-in-progress:\s*false/);
  assert.match(wf, /cron:\s*['"]\*\/5 \* \* \* \*['"]/);
  const continueCount = (wf.match(/continue-on-error:\s*true/g) || []).length;
  assert.ok(continueCount >= 3, "Restore, monitor, and save steps must all have continue-on-error: true");
  assert.match(wf, /EIHUB_CACHE_RESTORE_OUTCOME:\s*\$\{\{\s*steps\.cache-restore\.outcome\s*\}\}/);
}

// 9. Missing previous cache initializes default state cleanly
{
  const stateFile = path.join(tmpDir, "missing.json");
  const r = await runHealthMonitor(baseOpts(stateFile, makeMockFetch()));
  assert.equal(r.status, "healthy");
  assert.equal(r.state_availability.availability, "initialized");
  assert.equal(r.state_availability.status, "missing_cache");
  assert.equal(r.state_availability.degraded, false);
  assert.equal(r.state_persistence.restored, false);
  assert.equal(r.state_persistence.saved, true);
}

// 10. Cache restoration failure does not block probes, marks degraded, suppresses alerts, and avoids false recovery
{
  const emails = [];
  const stateFile = path.join(tmpDir, "restore-fail.json");
  // Even if a prior file existed with in_outage: true, restore failure must not trust it
  fs.writeFileSync(stateFile, JSON.stringify({ in_outage: true, consecutive_failures: 3, first_failure_at: "2026-12-29T00:00:00.000Z" }));

  // 10a. Healthy probes with restore failure -> all 5 probes run, no false recovery email
  const rHealthy = await runHealthMonitor(baseOpts(stateFile, makeMockFetch({}, emails), {
    cacheRestoreOutcome: "failure",
  }));
  assert.equal(rHealthy.status, "healthy");
  assert.equal(rHealthy.checks.length, 5);
  assert.equal(rHealthy.state_availability.availability, "degraded");
  assert.equal(rHealthy.state_availability.status, "restore_failed");
  assert.equal(rHealthy.state_availability.degraded, true);
  assert.equal(rHealthy.alert_action, "degraded_no_history");
  assert.equal(emails.length, 0);

  // 10b. Failing probes with restore failure -> all 5 probes run, degraded_alert_suppressed, 0 emails
  const downFetch = makeMockFetch({ "https://ei-hub.vercel.app/api/health": () => new Response("down", { status: 503 }) }, emails);
  const rDown = await runHealthMonitor(baseOpts(stateFile, downFetch, {
    cacheRestoreOutcome: "failure",
    failureThreshold: 1,
  }));
  assert.equal(rDown.status, "unhealthy");
  assert.equal(rDown.checks.length, 5);
  assert.equal(rDown.state_availability.degraded, true);
  assert.equal(rDown.alert_action, "degraded_alert_suppressed");
  assert.equal(emails.length, 0);
}

// 11. Save failure preserves probe results and never falsely claims persistence succeeded
{
  const stateFile = path.join(tmpDir, "save-fail.json");
  const rSaveFail = await runHealthMonitor(baseOpts(stateFile, makeMockFetch(), {
    writeFileImpl: () => { throw new Error("ENOSPC: disk full"); },
  }));
  assert.equal(rSaveFail.status, "healthy");
  assert.equal(rSaveFail.checks.length, 5);
  assert.equal(rSaveFail.state_persistence.saved, false);
  assert.equal(rSaveFail.state_persistence.skipped, false);
  assert.match(rSaveFail.state_persistence.error, /ENOSPC/);
  assert.match(rSaveFail.state_persistence.note, /may not survive/);

  // No statePath configured -> saved must be false, skipped true
  const rNoPath = await runHealthMonitor(baseOpts("", makeMockFetch()));
  assert.equal(rNoPath.state_persistence.saved, false);
  assert.equal(rNoPath.state_persistence.skipped, true);
}

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log("PASS: All 26 uptime health-monitor isolated tests passed.");
