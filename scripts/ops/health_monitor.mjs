import assert from "node:assert/strict";

const SITE_URL = process.env.EIHUB_SITE_URL || "https://ei-hub.vercel.app";
const WORKER_URL = process.env.EIHUB_WORKER_URL || "https://eihub-track-a-worker-production.eihubsoi.workers.dev";
const MAX_DB_LATENCY_MS = Number(process.env.EIHUB_MAX_DB_LATENCY_MS || "2000");

async function sendHealthAlert(failures) {
  const apiKey = (process.env.BREVO_API_KEY || "").trim();
  const recipient = (process.env.OPS_ALERT_EMAIL || "eihubsoi@gmail.com").trim();
  if (!apiKey || !recipient) return;
  try {
    await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": apiKey, "content-type": "application/json" },
      body: JSON.stringify({
        sender: { name: "EI HUB Health Monitor", email: recipient },
        to: [{ email: recipient }],
        subject: "[EI HUB ALERT] Production Health Check Failed",
        textContent: [
          `Checked at: ${new Date().toISOString()}`,
          `Target site: ${SITE_URL}`,
          "",
          "Failures:",
          ...failures.map((f) => `- ${f}`),
        ].join("\n"),
      }),
    });
  } catch {
    // Non-fatal alert dispatch failure
  }
}

async function probe(url, expectedStatus) {
  const t0 = performance.now();
  const res = await fetch(url, { method: "GET" });
  const ms = Number((performance.now() - t0).toFixed(1));
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  assert.equal(res.status, expectedStatus, `${url} returned ${res.status}, expected ${expectedStatus}`);
  return { url, status: res.status, latency_ms: ms, json };
}

async function runHealthMonitor() {
  const checks = [];
  const failures = [];

  try {
    checks.push(await probe(`${SITE_URL}/`, 200));
  } catch (e) { failures.push(`Website /: ${e.message}`); }

  try {
    const h = await probe(`${SITE_URL}/api/health`, 200);
    assert.equal(h.json?.status, "ok", "Health status not ok");
    assert.equal(h.json?.database_connected, true, "D1 database_connected is false");
    assert.ok(Number(h.json?.db_latency_ms ?? 0) <= MAX_DB_LATENCY_MS, `D1 latency too high: ${h.json?.db_latency_ms}ms`);
    checks.push(h);
  } catch (e) { failures.push(`/api/health: ${e.message}`); }

  try {
    const ao = await probe(`${SITE_URL}/api/public/academic-options`, 200);
    assert.ok(Array.isArray(ao.json?.departments), "academic-options missing departments");
    checks.push({ url: ao.url, status: ao.status, latency_ms: ao.latency_ms, departments: ao.json.departments.length });
  } catch (e) { failures.push(`/api/public/academic-options: ${e.message}`); }

  try {
    checks.push(await probe(`${SITE_URL}/api/auth/me`, 401));
  } catch (e) { failures.push(`/api/auth/me: ${e.message}`); }

  try {
    checks.push(await probe(`${WORKER_URL}/api/health`, 403));
  } catch (e) { failures.push(`Direct Worker HMAC check: ${e.message}`); }

  const result = {
    status: failures.length === 0 ? "healthy" : "unhealthy",
    checked_at: new Date().toISOString(),
    checks,
    failures,
  };
  console.log(JSON.stringify(result, null, 2));

  if (failures.length > 0) {
    await sendHealthAlert(failures);
    process.exit(1);
  }
}

await runHealthMonitor();
