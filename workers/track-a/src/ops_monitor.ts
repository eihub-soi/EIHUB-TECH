export interface OpsMetricsSnapshot {
  isolate_started_at: string;
  total_requests: number;
  status_counts: {
    s2xx_3xx: number;
    s401: number;
    s403: number;
    s429: number;
    s500: number;
    s502: number;
    s503: number;
    s504: number;
  };
  auth_failures: number;
  worker_exceptions: number;
  db_failures: number;
  avg_latency_ms: number;
  p95_latency_ms: number;
}

export interface CronRunRecord {
  ran_at: string;
  duration_ms: number;
  status: "ok" | "partial_failure" | "failed";
  jobs: Record<string, { ok: boolean; duration_ms: number; error?: string }>;
}

const isolateStartedAt = new Date().toISOString();
let totalRequests = 0;
let s2xx3xx = 0;
let s401 = 0;
let s403 = 0;
let s429 = 0;
let s500 = 0;
let s502 = 0;
let s503 = 0;
let s504 = 0;
let authFailures = 0;
let workerExceptions = 0;
let dbFailures = 0;
const latencySamples: number[] = [];
const MAX_LATENCY_SAMPLES = 200;
const alertCooldowns = new Map<string, number>();
let recent5xxTimestamps: number[] = [];
let consecutiveEmailFailures = 0;

const FIVE_XX_WINDOW_MS = 5 * 60 * 1000;
const FIVE_XX_THRESHOLD = 3;
const EMAIL_FAIL_THRESHOLD = 3;

export interface PersistentTelemetryEvent {
  category:
    | "api_request"
    | "api_5xx"
    | "auth_401"
    | "auth_403"
    | "rate_limit_429"
    | "worker_exception"
    | "db_failure"
    | "cron_run"
    | "cron_failure"
    | "email_delivery"
    | "email_failure";
  routeGroup: string;
  method: string;
  environment?: string;
  status: number;
  latencyMs: number;
  isException?: boolean;
  isDbFailure?: boolean;
  cronFailed?: boolean;
  emailFailed?: boolean;
}

/**
 * Collapses UUIDs, numeric IDs, and long tokens in URL paths into `:id`
 * so Analytics Engine blobs never capture user IDs, emails, or tokens.
 */
export function normalizeRouteGroup(rawPath: string): string {
  const pathOnly = String(rawPath || "/").split("?")[0].split("#")[0];
  return (
    pathOnly
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id")
      .replace(/\/[0-9]{2,}(?=\/|$)/g, "/:id")
      .replace(/\/[A-Za-z0-9_-]{24,}(?=\/|$)/g, "/:token")
      .slice(0, 120) || "/"
  );
}

/**
 * Emits a non-blocking, PII-free telemetry point to Cloudflare Workers Analytics Engine
 * when the OPS_ANALYTICS binding is configured. Never throws and never writes to D1.
 */
export function emitPersistentTelemetry(
  dataset: AnalyticsEngineDataset | undefined,
  event: PersistentTelemetryEvent,
): boolean {
  if (!dataset || typeof dataset.writeDataPoint !== "function") {
    return false;
  }
  try {
    const safeCategory = String(event.category || "api_request").slice(0, 96);
    const safeRoute = sanitizeAlertLine(normalizeRouteGroup(event.routeGroup)).slice(0, 120);
    const safeMethod = String(event.method || "GET").toUpperCase().slice(0, 16);
    const safeEnv = String(event.environment || "production").toLowerCase().slice(0, 32);
    const status = Number.isFinite(event.status) ? event.status : 0;
    const latency = Number.isFinite(event.latencyMs) && event.latencyMs >= 0 ? event.latencyMs : 0;
    const is5xx = status >= 500 ? 1 : 0;

    dataset.writeDataPoint({
      indexes: [safeCategory],
      blobs: [safeRoute, safeMethod, safeEnv],
      doubles: [
        status,
        latency,
        is5xx,
        event.isException ? 1 : 0,
        event.isDbFailure ? 1 : 0,
        event.cronFailed ? 1 : 0,
        event.emailFailed ? 1 : 0,
      ],
    });
    return true;
  } catch {
    return false;
  }
}

export function sanitizeAlertLine(raw: string): string {
  return String(raw || "")
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[EMAIL_REDACTED]")
    .replace(/xkeysib-[A-Za-z0-9-]+/gi, "[KEY_REDACTED]")
    .slice(0, 300);
}

export function recordApiTelemetry(status: number, latencyMs: number, opts?: { isException?: boolean; isDbFailure?: boolean }): void {
  totalRequests += 1;
  if (status >= 200 && status < 400) s2xx3xx += 1;
  else if (status === 401) {
    s401 += 1;
    authFailures += 1;
  } else if (status === 403) {
    s403 += 1;
    authFailures += 1;
  } else if (status === 429) s429 += 1;
  else if (status === 500) s500 += 1;
  else if (status === 502) s502 += 1;
  else if (status === 503) s503 += 1;
  else if (status === 504) s504 += 1;

  if (opts?.isException) workerExceptions += 1;
  if (opts?.isDbFailure) dbFailures += 1;

  if (Number.isFinite(latencyMs) && latencyMs >= 0) {
    latencySamples.push(latencyMs);
    if (latencySamples.length > MAX_LATENCY_SAMPLES) {
      latencySamples.shift();
    }
  }
}

export function getOpsMetricsSnapshot(): OpsMetricsSnapshot {
  const sorted = [...latencySamples].sort((a, b) => a - b);
  const avg = sorted.length > 0 ? sorted.reduce((a, b) => a + b, 0) / sorted.length : 0;
  const p95 = sorted.length > 0 ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : 0;
  return {
    isolate_started_at: isolateStartedAt,
    total_requests: totalRequests,
    status_counts: {
      s2xx_3xx: s2xx3xx,
      s401,
      s403,
      s429,
      s500,
      s502,
      s503,
      s504,
    },
    auth_failures: authFailures,
    worker_exceptions: workerExceptions,
    db_failures: dbFailures,
    avg_latency_ms: Number(avg.toFixed(2)),
    p95_latency_ms: Number(p95.toFixed(2)),
  };
}

export function resetOpsMetricsForTests(): void {
  totalRequests = 0;
  s2xx3xx = 0;
  s401 = 0;
  s403 = 0;
  s429 = 0;
  s500 = 0;
  s502 = 0;
  s503 = 0;
  s504 = 0;
  authFailures = 0;
  workerExceptions = 0;
  dbFailures = 0;
  latencySamples.length = 0;
  alertCooldowns.clear();
  recent5xxTimestamps = [];
  consecutiveEmailFailures = 0;
}

export async function saveCronRunRecord(kv: KVNamespace | undefined, record: CronRunRecord): Promise<void> {
  if (!kv) return;
  try {
    await kv.put("ops:cron:last", JSON.stringify(record));
  } catch {
    // Non-fatal KV write error
  }
}

export async function readOpsKvRecord<T>(kv: KVNamespace | undefined, key: string): Promise<T | null> {
  if (!kv) return null;
  try {
    const raw = await kv.get(key, "arrayBuffer");
    if (!raw) return null;
    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
    return text ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
}

/**
 * Sends a sanitized operational failure alert via Brevo (no PII, tokens, or student data).
 * Enforces a 15-minute cooldown per alertKey to prevent alert storms.
 */
export async function sendOpsAlertEmail(
  env: {
    BREVO_API_KEY?: string;
    BREVO_SENDER_EMAIL?: string;
    OPS_ALERT_EMAIL?: string;
    DISABLE_EMAIL_SENDING?: string;
    ENVIRONMENT?: string;
    FILES_KV?: KVNamespace;
  },
  alertKey: string,
  subject: string,
  summaryLines: string[],
  options?: { requestId?: string; service?: string },
): Promise<{ sent: boolean; reason?: string }> {
  const now = Date.now();
  const lastSent = alertCooldowns.get(alertKey) ?? 0;
  if (now - lastSent < 15 * 60 * 1000) {
    return { sent: false, reason: "cooldown_active" };
  }

  // Shared cross-isolate cooldown via KV when available
  const kvCooldownKey = `ops:alert:cooldown:${alertKey}`;
  if (env.FILES_KV) {
    try {
      const existing = await env.FILES_KV.get(kvCooldownKey);
      if (existing) {
        alertCooldowns.set(alertKey, now);
        return { sent: false, reason: "cooldown_active" };
      }
    } catch {
      // Non-fatal KV read failure
    }
  }

  const envName = (env.ENVIRONMENT || "production").toLowerCase();
  // Never route staging alerts to production sender fallback unless OPS_ALERT_EMAIL is explicitly configured
  const recipient = (
    envName === "staging"
      ? env.OPS_ALERT_EMAIL || ""
      : env.OPS_ALERT_EMAIL || env.BREVO_SENDER_EMAIL || ""
  ).trim();
  const apiKey = (env.BREVO_API_KEY || "").trim();
  if (!recipient || !apiKey || String(env.DISABLE_EMAIL_SENDING || "").toLowerCase() === "true") {
    return { sent: false, reason: "email_not_configured_or_disabled" };
  }

  alertCooldowns.set(alertKey, now);
  if (env.FILES_KV) {
    await env.FILES_KV.put(kvCooldownKey, String(now), { expirationTtl: 900 }).catch(() => {});
  }
  const envLabel = envName.toUpperCase();
  const serviceName = options?.service || "eihub-track-a-worker";
  const bodyText = [
    `EI HUB Operational Reliability Alert [${envLabel}]`,
    `Service: ${serviceName}`,
    `Alert Key: ${alertKey}`,
    ...(options?.requestId ? [`Request ID: ${options.requestId}`] : []),
    `Timestamp (UTC): ${new Date(now).toISOString()}`,
    "",
    ...summaryLines.map((l) => sanitizeAlertLine(l)),
  ].join("\n");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": apiKey,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        sender: { name: "EI HUB Ops Monitor", email: env.BREVO_SENDER_EMAIL || recipient },
        to: [{ email: recipient }],
        subject: `[EI HUB OPS][${envLabel}] ${subject}`.slice(0, 140),
        textContent: bodyText,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return { sent: false, reason: `brevo_http_${res.status}` };
    }
    return { sent: true };
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === "AbortError";
    return { sent: false, reason: isTimeout ? "brevo_timeout" : "brevo_network_error" };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkAndAlertTelemetry(
  env: {
    BREVO_API_KEY?: string;
    BREVO_SENDER_EMAIL?: string;
    OPS_ALERT_EMAIL?: string;
    DISABLE_EMAIL_SENDING?: string;
    ENVIRONMENT?: string;
  },
  status: number,
  path: string,
  requestId: string,
  opts?: { isException?: boolean; errorMessage?: string },
): Promise<{ alerted: boolean; alertKey?: string; reason?: string }> {
  // Never alert on ordinary 2xx/3xx/4xx responses
  if (status < 500) {
    return { alerted: false, reason: "non_5xx_ignored" };
  }

  const now = Date.now();
  recent5xxTimestamps = recent5xxTimestamps.filter((t) => now - t < FIVE_XX_WINDOW_MS);
  recent5xxTimestamps.push(now);

  if (opts?.isException) {
    const res = await sendOpsAlertEmail(
      env,
      "worker_exception",
      "Unhandled Worker Exception",
      [
        `Path: ${path}`,
        `HTTP Status: ${status}`,
        `Error: ${opts.errorMessage || "Unknown worker exception"}`,
      ],
      { requestId },
    );
    return { alerted: res.sent, alertKey: "worker_exception", reason: res.reason };
  }

  if (status === 503 && path === "/api/health") {
    const res = await sendOpsAlertEmail(
      env,
      "db_connectivity_failure",
      "Database Connectivity Failure (/api/health 503)",
      [
        `Path: ${path}`,
        `HTTP Status: 503`,
        `Detail: ${opts?.errorMessage || "D1 health check failed"}`,
      ],
      { requestId },
    );
    return { alerted: res.sent, alertKey: "db_connectivity_failure", reason: res.reason };
  }

  if ((status === 502 || status === 503) && path.startsWith("/api/auth/")) {
    const res = await sendOpsAlertEmail(
      env,
      "auth_infra_failure",
      "Authentication Infrastructure Failure",
      [
        `Path: ${path}`,
        `HTTP Status: ${status}`,
        `Detail: ${opts?.errorMessage || "Auth provider or key verification unavailable"}`,
      ],
      { requestId },
    );
    return { alerted: res.sent, alertKey: "auth_infra_failure", reason: res.reason };
  }

  if (recent5xxTimestamps.length >= FIVE_XX_THRESHOLD) {
    const res = await sendOpsAlertEmail(
      env,
      "http_5xx_spike",
      `Repeated HTTP 5xx Spike (${recent5xxTimestamps.length} in 5m)`,
      [
        `Latest Path: ${path}`,
        `Latest Status: ${status}`,
        `5xx Count (5m window): ${recent5xxTimestamps.length}`,
      ],
      { requestId },
    );
    return { alerted: res.sent, alertKey: "http_5xx_spike", reason: res.reason };
  }

  return { alerted: false, reason: "below_5xx_threshold" };
}

export async function recordEmailDeliveryOutcome(
  env: {
    BREVO_API_KEY?: string;
    BREVO_SENDER_EMAIL?: string;
    OPS_ALERT_EMAIL?: string;
    DISABLE_EMAIL_SENDING?: string;
    ENVIRONMENT?: string;
    OPS_ANALYTICS?: AnalyticsEngineDataset;
  },
  sent: boolean,
  status: string,
): Promise<{ alerted: boolean; reason?: string }> {
  emitPersistentTelemetry(env.OPS_ANALYTICS, {
    category: sent ? "email_delivery" : "email_failure",
    routeGroup: "/internal/email/brevo",
    method: "POST",
    environment: env.ENVIRONMENT,
    status: sent ? 200 : 502,
    latencyMs: 0,
    emailFailed: !sent,
  });
  if (sent) {
    consecutiveEmailFailures = 0;
    return { alerted: false };
  }
  consecutiveEmailFailures += 1;
  if (consecutiveEmailFailures >= EMAIL_FAIL_THRESHOLD) {
    const res = await sendOpsAlertEmail(
      env,
      "email_delivery_failure",
      `Repeated Email Delivery Failures (${consecutiveEmailFailures} consecutive)`,
      [
        `Latest Delivery Status: ${status}`,
        `Consecutive Failures: ${consecutiveEmailFailures}`,
      ],
    );
    return { alerted: res.sent, reason: res.reason };
  }
  return { alerted: false, reason: "below_email_fail_threshold" };
}
