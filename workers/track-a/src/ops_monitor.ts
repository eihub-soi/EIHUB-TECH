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
  },
  alertKey: string,
  subject: string,
  summaryLines: string[],
): Promise<{ sent: boolean; reason?: string }> {
  const now = Date.now();
  const lastSent = alertCooldowns.get(alertKey) ?? 0;
  if (now - lastSent < 15 * 60 * 1000) {
    return { sent: false, reason: "cooldown_active" };
  }

  const recipient = (env.OPS_ALERT_EMAIL || env.BREVO_SENDER_EMAIL || "").trim();
  const apiKey = (env.BREVO_API_KEY || "").trim();
  if (!recipient || !apiKey || String(env.DISABLE_EMAIL_SENDING || "").toLowerCase() === "true") {
    return { sent: false, reason: "email_not_configured_or_disabled" };
  }

  alertCooldowns.set(alertKey, now);
  const envLabel = (env.ENVIRONMENT || "production").toUpperCase();
  const bodyText = [
    `EI HUB Production Reliability Alert [${envLabel}]`,
    `Alert Key: ${alertKey}`,
    `Timestamp (UTC): ${new Date(now).toISOString()}`,
    "",
    ...summaryLines.map((l) => String(l).slice(0, 300)),
  ].join("\n");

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
        subject: `[EI HUB OPS] ${subject}`.slice(0, 140),
        textContent: bodyText,
      }),
    });
    if (!res.ok) {
      return { sent: false, reason: `brevo_http_${res.status}` };
    }
    return { sent: true };
  } catch {
    return { sent: false, reason: "brevo_network_error" };
  }
}
