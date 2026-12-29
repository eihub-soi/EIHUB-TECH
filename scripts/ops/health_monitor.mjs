import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_SITE_URL = "https://ei-hub.vercel.app";
const DEFAULT_WORKER_URL = "https://eihub-track-a-worker-production.eihubsoi.workers.dev";
const DEFAULT_MAX_DB_LATENCY_MS = 2000;
const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_FAILURE_THRESHOLD = 2;
const RETRYABLE_STATUSES = new Set([500, 502, 503, 504]);

function defaultState() {
  return {
    consecutive_failures: 0,
    in_outage: false,
    first_failure_at: null,
    outage_alert_sent_at: null,
    last_checked_at: null,
    last_status: "healthy",
    last_failing_services: [],
  };
}

export function loadMonitorState(statePath, options = {}) {
  const restoreOutcome = String(options.cacheRestoreOutcome || "").trim().toLowerCase();
  if (restoreOutcome && restoreOutcome !== "success") {
    return {
      state: defaultState(),
      availability: "degraded",
      status: "restore_failed",
      reason: `Cache restoration did not succeed (outcome=${restoreOutcome}); running in degraded mode without prior outage history.`,
    };
  }
  if (!statePath || !fs.existsSync(statePath)) {
    return {
      state: defaultState(),
      availability: "initialized",
      status: "missing_cache",
      reason: "No previous monitoring state found; initialized default state without prior outage history.",
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
    return {
      state: { ...defaultState(), ...parsed },
      availability: "restored",
      status: "restored",
      reason: "Previous monitoring state restored.",
    };
  } catch (err) {
    return {
      state: defaultState(),
      availability: "degraded",
      status: "corrupted_state",
      reason: `Monitoring state could not be parsed (${err instanceof Error ? err.message : String(err)}); running in degraded mode.`,
    };
  }
}

export function saveMonitorState(statePath, state, options = {}) {
  if (!statePath) {
    return { saved: false, skipped: true, reason: "no_state_path" };
  }
  try {
    const mkdirImpl = options.mkdirImpl || ((dir) => fs.mkdirSync(dir, { recursive: true }));
    const writeFileImpl = options.writeFileImpl || ((p, content) => fs.writeFileSync(p, content, "utf8"));
    mkdirImpl(path.dirname(statePath));
    writeFileImpl(statePath, JSON.stringify(state, null, 2) + "\n");
    return { saved: true, skipped: false };
  } catch (err) {
    return {
      saved: false,
      skipped: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function formatDurationMs(ms) {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs > 0) return `${hrs}h ${remMins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

async function defaultSleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

async function sendBrevoEmail({ fetchImpl, apiKey, recipient, subject, textContent, dryRun }) {
  if (dryRun || !apiKey || !recipient) {
    return { sent: false, skipped: true, reason: dryRun ? "dry_run" : "missing_config" };
  }
  try {
    const res = await fetchImpl("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": apiKey, "content-type": "application/json" },
      body: JSON.stringify({
        sender: { name: "EI HUB Uptime Monitor", email: recipient },
        to: [{ email: recipient }],
        subject,
        textContent,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return { sent: false, skipped: false, error: `Brevo HTTP ${res.status}` };
    }
    return { sent: true, skipped: false };
  } catch (err) {
    return { sent: false, skipped: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function executeProbe(def, { fetchImpl, sleepImpl, timeoutMs, maxRetries }) {
  const t0 = performance.now();
  let lastError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetchImpl(def.url, {
        method: "GET",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      const latencyMs = Number((performance.now() - t0).toFixed(1));
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        // Non-JSON (e.g. HTML root)
      }

      if (res.status !== def.expectedStatus) {
        if (
          def.expectedStatus === 200 &&
          RETRYABLE_STATUSES.has(res.status) &&
          attempt < maxRetries
        ) {
          await sleepImpl(250 * 2 ** attempt);
          continue;
        }
        return {
          name: def.name,
          url: def.url,
          ok: false,
          expected_status: def.expectedStatus,
          status: res.status,
          latency_ms: latencyMs,
          attempts: attempt + 1,
          error: `Expected HTTP ${def.expectedStatus}, got ${res.status}`,
        };
      }

      if (def.validate) {
        def.validate({ status: res.status, text, json });
      }

      return {
        name: def.name,
        url: def.url,
        ok: true,
        expected_status: def.expectedStatus,
        status: res.status,
        latency_ms: latencyMs,
        attempts: attempt + 1,
        ...(json && typeof json.db_latency_ms === "number" ? { db_latency_ms: json.db_latency_ms } : {}),
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      const isValidationErr = err && err.name === "ProbeValidationError";
      if (!isValidationErr && attempt < maxRetries) {
        await sleepImpl(250 * 2 ** attempt);
        continue;
      }
      return {
        name: def.name,
        url: def.url,
        ok: false,
        expected_status: def.expectedStatus,
        status: null,
        latency_ms: Number((performance.now() - t0).toFixed(1)),
        attempts: attempt + 1,
        error: lastError,
      };
    }
  }

  return {
    name: def.name,
    url: def.url,
    ok: false,
    expected_status: def.expectedStatus,
    status: null,
    latency_ms: Number((performance.now() - t0).toFixed(1)),
    attempts: maxRetries + 1,
    error: lastError || "Unknown probe failure",
  };
}

function validationError(msg) {
  const err = new Error(msg);
  err.name = "ProbeValidationError";
  return err;
}

export async function runHealthMonitor(options = {}) {
  const siteUrl = (options.siteUrl || process.env.EIHUB_SITE_URL || DEFAULT_SITE_URL).replace(/\/+$/, "");
  const workerUrl = (options.workerUrl || process.env.EIHUB_WORKER_URL || DEFAULT_WORKER_URL).replace(/\/+$/, "");
  const maxDbLatencyMs = Number(options.maxDbLatencyMs ?? process.env.EIHUB_MAX_DB_LATENCY_MS ?? DEFAULT_MAX_DB_LATENCY_MS);
  const timeoutMs = Number(options.timeoutMs ?? process.env.EIHUB_PROBE_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  const maxRetries = Number(options.maxRetries ?? process.env.EIHUB_PROBE_RETRIES ?? 2);
  const failureThreshold = Math.max(1, Number(options.failureThreshold ?? process.env.EIHUB_FAILURE_THRESHOLD ?? DEFAULT_FAILURE_THRESHOLD));
  const statePath = options.statePath !== undefined ? options.statePath : (process.env.EIHUB_STATE_PATH || "");
  const dryRun = Boolean(options.dryRun ?? (process.argv.includes("--dry-run") || process.env.EIHUB_DRY_RUN === "true"));
  const runId = String(options.runId || process.env.GITHUB_RUN_ID || `local-${Date.now()}`);
  const runAttempt = String(options.runAttempt || process.env.GITHUB_RUN_ATTEMPT || "1");
  const cacheRestoreOutcome = String(options.cacheRestoreOutcome ?? process.env.EIHUB_CACHE_RESTORE_OUTCOME ?? "");
  const nowFn = options.nowFn || (() => new Date());
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const sleepImpl = options.sleepImpl || defaultSleep;
  const apiKey = String(options.brevoApiKey ?? process.env.BREVO_API_KEY ?? "").trim();
  const recipient = String(options.alertEmail ?? process.env.OPS_ALERT_EMAIL ?? "eihubsoi@gmail.com").trim();

  const probeDefs = [
    {
      name: "frontend_root",
      url: `${siteUrl}/`,
      expectedStatus: 200,
      validate({ text }) {
        if (!/ei hub/i.test(text) || !text.includes('id="root"')) {
          throw validationError("Frontend HTML missing expected EI HUB root container");
        }
      },
    },
    {
      name: "api_health",
      url: `${siteUrl}/api/health`,
      expectedStatus: 200,
      validate({ json }) {
        if (!json || json.status !== "ok") throw validationError("Health status not ok");
        if (json.database_connected !== true) throw validationError("D1 database_connected is false");
        if (Number(json.db_latency_ms ?? 0) > maxDbLatencyMs) {
          throw validationError(`D1 latency too high: ${json.db_latency_ms}ms`);
        }
      },
    },
    {
      name: "public_academic_options",
      url: `${siteUrl}/api/public/academic-options`,
      expectedStatus: 200,
      validate({ json }) {
        if (!json || !Array.isArray(json.departments)) {
          throw validationError("academic-options missing departments array");
        }
      },
    },
    {
      name: "auth_unauthenticated_guard",
      url: `${siteUrl}/api/auth/me`,
      expectedStatus: 401,
    },
    {
      name: "worker_edge_hmac_guard",
      url: `${workerUrl}/api/health`,
      expectedStatus: 403,
    },
  ];

  const checks = [];
  for (const def of probeDefs) {
    checks.push(await executeProbe(def, { fetchImpl, sleepImpl, timeoutMs, maxRetries }));
  }

  const failingChecks = checks.filter((c) => !c.ok);
  const nowDate = nowFn();
  const nowIso = nowDate.toISOString();
  const loadedState = loadMonitorState(statePath, { cacheRestoreOutcome });
  const prevState = loadedState.state;
  const isDegraded = loadedState.availability === "degraded";
  const nextState = { ...prevState, last_checked_at: nowIso };
  let alertAction = "none";
  let alertResult = { sent: false, skipped: true };

  if (failingChecks.length > 0) {
    nextState.consecutive_failures = (prevState.consecutive_failures || 0) + 1;
    nextState.first_failure_at = prevState.first_failure_at || nowIso;
    nextState.last_status = "unhealthy";
    nextState.last_failing_services = failingChecks.map((c) => c.name);

    if (isDegraded) {
      nextState.in_outage = false;
      nextState.outage_alert_sent_at = null;
      alertAction = "degraded_alert_suppressed";
    } else if (nextState.consecutive_failures >= failureThreshold && !prevState.in_outage) {
      nextState.in_outage = true;
      nextState.outage_alert_sent_at = nowIso;
      alertAction = "outage_alert";
      alertResult = await sendBrevoEmail({
        fetchImpl,
        apiKey,
        recipient,
        dryRun,
        subject: "[EI HUB ALERT] Production Outage Detected",
        textContent: [
          "Service: EI HUB TECH Production",
          `Run ID: ${runId} (attempt ${runAttempt})`,
          `First Failure (UTC): ${nextState.first_failure_at}`,
          `Detected At (UTC): ${nowIso}`,
          `Consecutive Failed Runs: ${nextState.consecutive_failures}`,
          "",
          "Failing Probes:",
          ...failingChecks.map(
            (c) => `- ${c.name} (${c.url}): status=${c.status ?? "network_error"}, latency=${c.latency_ms}ms, detail=${c.error}`,
          ),
        ].join("\n"),
      });
    } else if (prevState.in_outage) {
      alertAction = "outage_suppressed";
    } else {
      alertAction = "pending_threshold";
    }
  } else {
    nextState.last_status = "healthy";
    nextState.last_failing_services = [];

    if (isDegraded) {
      alertAction = "degraded_no_history";
    } else if (prevState.in_outage) {
      const startedAt = prevState.first_failure_at || prevState.outage_alert_sent_at || nowIso;
      const durationStr = formatDurationMs(nowDate.getTime() - new Date(startedAt).getTime());
      alertAction = "recovery_alert";
      alertResult = await sendBrevoEmail({
        fetchImpl,
        apiKey,
        recipient,
        dryRun,
        subject: "[EI HUB RECOVERY] Production Service Restored",
        textContent: [
          "Service: EI HUB TECH Production (Recovered)",
          `Run ID: ${runId} (attempt ${runAttempt})`,
          `Outage Start (UTC): ${startedAt}`,
          `Recovery Time (UTC): ${nowIso}`,
          `Total Outage Duration: ${durationStr}`,
          "",
          "Verified Probes:",
          ...checks.map((c) => `- ${c.name}: HTTP ${c.status} (${c.latency_ms}ms)`),
        ].join("\n"),
      });
    }

    nextState.consecutive_failures = 0;
    nextState.in_outage = false;
    nextState.first_failure_at = null;
    nextState.outage_alert_sent_at = null;
  }

  const saveResult = saveMonitorState(statePath, nextState, {
    mkdirImpl: options.mkdirImpl,
    writeFileImpl: options.writeFileImpl,
  });

  const persistenceNote = saveResult.saved
    ? "State written to local file; GitHub Actions cache persistence depends on the subsequent cache-save step."
    : saveResult.error
      ? "State persistence failed; current state may not survive to the next execution."
      : "State persistence skipped because no state path was configured.";

  return {
    status: failingChecks.length === 0 ? "healthy" : "unhealthy",
    checked_at: nowIso,
    run_id: runId,
    run_attempt: runAttempt,
    checks,
    failures: failingChecks.map((c) => `${c.name}: ${c.error}`),
    alert_action: alertAction,
    alert_result: alertResult,
    state_availability: {
      availability: loadedState.availability,
      status: loadedState.status,
      reason: loadedState.reason,
      degraded: isDegraded,
    },
    state_persistence: {
      restored: loadedState.availability === "restored",
      saved: saveResult.saved,
      skipped: saveResult.skipped,
      ...(saveResult.error ? { error: saveResult.error } : {}),
      ...(saveResult.reason ? { reason: saveResult.reason } : {}),
      note: persistenceNote,
    },
    state: nextState,
  };
}

const isCli =
  typeof process !== "undefined" &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCli) {
  const result = await runHealthMonitor();
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== "healthy") {
    process.exit(1);
  }
}
