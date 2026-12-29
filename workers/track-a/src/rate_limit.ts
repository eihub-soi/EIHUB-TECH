export interface RateLimitResult {
  allowed: boolean;
  retryAfter: number;
  limit?: number;
  remaining?: number;
  scope: "pre_auth_ip" | "pre_auth_sensitive" | "auth_failure" | "authenticated_user";
}

interface Bucket {
  count: number;
  expiresAt: number;
}

const minuteBuckets = new Map<string, Bucket>();
const burstBuckets = new Map<string, Bucket>();
const authFailBuckets = new Map<string, Bucket>();

const MINUTE_WINDOW_SEC = 60;
const BURST_WINDOW_SEC = 5;
const MAX_BUCKETS = 10_000;

const AUTH_SENSITIVE_PATHS = new Set([
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  "/api/auth/reset-link",
  "/api/auth/otp",
  "/api/auth/otp/verify",
  "/api/auth/verify-otp",
  "/api/profiles/sync",
]);

function pruneExpired(store: Map<string, Bucket>, now: number): void {
  if (store.size <= MAX_BUCKETS) return;
  for (const [k, v] of store.entries()) {
    if (now >= v.expiresAt) store.delete(k);
  }
}

function consumeBucket(
  store: Map<string, Bucket>,
  key: string,
  limit: number,
  windowSec: number,
  now: number,
): { allowed: boolean; retryAfter: number; remaining: number } {
  pruneExpired(store, now);
  const cur = store.get(key);
  if (!cur || now >= cur.expiresAt) {
    store.set(key, { count: 1, expiresAt: now + windowSec });
    return { allowed: true, retryAfter: 0, remaining: Math.max(0, limit - 1) };
  }
  cur.count += 1;
  if (cur.count > limit) {
    return { allowed: false, retryAfter: Math.max(1, cur.expiresAt - now), remaining: 0 };
  }
  return { allowed: true, retryAfter: 0, remaining: Math.max(0, limit - cur.count) };
}

export function extractClientIp(request: Request): string {
  const cfIp = (request.headers.get("cf-connecting-ip") || "").trim();
  if (cfIp && cfIp.length <= 64 && /^[0-9a-fA-F:.]+$/.test(cfIp)) {
    return cfIp;
  }
  const xff = (request.headers.get("x-forwarded-for") || "").split(",")[0].trim();
  if (xff && xff.length <= 64 && /^[0-9a-fA-F:.]+$/.test(xff)) {
    return xff;
  }
  return "missing-ip";
}

export function getRouteGroup(pathname: string): string {
  const parts = pathname.split("/").filter(Boolean).slice(0, 2);
  return parts.length > 0 ? `/${parts.join("/")}` : "/";
}

export function isSensitiveAuthPath(pathname: string): boolean {
  return AUTH_SENSITIVE_PATHS.has(pathname);
}

export async function hashIdentityForKey(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < 8; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Layer 1 (Pre-Auth):
 * - Tight IP + burst limits on sensitive auth endpoints (login, OTP, password reset).
 * - IP + burst limits on unauthenticated requests.
 * - High shared-NAT IP safety ceiling when a Bearer token is present so campus users
 *   sharing one NAT IP are isolated in Layer 2 rather than blocked by a single IP bucket.
 * - Rejects IPs that have exceeded the auth-failure threshold.
 */
export function checkPreAuthRateLimit(
  request: Request,
  env: { RATE_LIMIT_MAX?: string; AUTH_RATE_LIMIT_MAX?: string; NAT_IP_CEILING?: string; AUTH_FAIL_LIMIT?: string },
): RateLimitResult {
  const now = Math.floor(Date.now() / 1000);
  const ip = extractClientIp(request);
  const pathname = new URL(request.url).pathname;
  const routeGroup = getRouteGroup(pathname);

  // Check if this IP is currently throttled due to repeated auth failures
  const failLimit = Math.max(10, Number(env.AUTH_FAIL_LIMIT || "60"));
  const failBucket = authFailBuckets.get(`fail:${ip}`);
  if (failBucket && now < failBucket.expiresAt && failBucket.count >= failLimit) {
    return {
      allowed: false,
      retryAfter: Math.max(1, failBucket.expiresAt - now),
      scope: "auth_failure",
    };
  }

  if (isSensitiveAuthPath(pathname)) {
    const authMax = Math.max(5, Number(env.AUTH_RATE_LIMIT_MAX || "20"));
    const authBurst = Math.max(3, Math.min(10, Math.ceil(authMax / 2)));
    const b = consumeBucket(burstBuckets, `auth_burst:${ip}:${pathname}`, authBurst, BURST_WINDOW_SEC, now);
    if (!b.allowed) return { allowed: false, retryAfter: b.retryAfter, scope: "pre_auth_sensitive" };
    const m = consumeBucket(minuteBuckets, `auth_min:${ip}:${pathname}`, authMax, MINUTE_WINDOW_SEC, now);
    if (!m.allowed) return { allowed: false, retryAfter: m.retryAfter, scope: "pre_auth_sensitive" };
    return { allowed: true, retryAfter: 0, scope: "pre_auth_sensitive" };
  }

  const authHeader = request.headers.get("authorization") || "";
  const hasBearer = authHeader.startsWith("Bearer ") && authHeader.length > 12;

  if (hasBearer) {
    // High shared-NAT IP ceiling so concurrent campus users behind one NAT IP are governed by Layer 2
    const natCeiling = Math.max(200, Number(env.NAT_IP_CEILING || "10000"));
    const natBurst = Math.max(100, Math.ceil(natCeiling / 4));
    const b = consumeBucket(burstBuckets, `nat_burst:${ip}`, natBurst, BURST_WINDOW_SEC, now);
    if (!b.allowed) return { allowed: false, retryAfter: b.retryAfter, scope: "pre_auth_ip" };
    const m = consumeBucket(minuteBuckets, `nat_min:${ip}`, natCeiling, MINUTE_WINDOW_SEC, now);
    if (!m.allowed) return { allowed: false, retryAfter: m.retryAfter, scope: "pre_auth_ip" };
    return { allowed: true, retryAfter: 0, scope: "pre_auth_ip" };
  }

  // Unauthenticated non-auth endpoints: strict IP protection
  const unauthMax = Math.max(5, Number(env.RATE_LIMIT_MAX || "100"));
  const unauthBurst = Math.max(5, Math.min(40, Math.ceil(unauthMax / 3)));
  const b = consumeBucket(burstBuckets, `ip_burst:${ip}:${routeGroup}`, unauthBurst, BURST_WINDOW_SEC, now);
  if (!b.allowed) return { allowed: false, retryAfter: b.retryAfter, scope: "pre_auth_ip" };
  const m = consumeBucket(minuteBuckets, `ip_min:${ip}:${routeGroup}`, unauthMax, MINUTE_WINDOW_SEC, now);
  if (!m.allowed) return { allowed: false, retryAfter: m.retryAfter, scope: "pre_auth_ip" };
  return { allowed: true, retryAfter: 0, scope: "pre_auth_ip" };
}

function resolveAuthenticatedTierLimits(pathname: string, defaultMax: number): {
  tier: string;
  maxPerMin: number;
  burstPer5s: number;
} {
  if (
    pathname.startsWith("/api/storage/upload") ||
    pathname.startsWith("/api/imports/") ||
    pathname.startsWith("/api/admin/components/import") ||
    pathname.startsWith("/api/purchases/import")
  ) {
    const maxPerMin = Math.min(defaultMax, 30);
    return { tier: "upload", maxPerMin, burstPer5s: Math.max(5, Math.min(10, Math.ceil(maxPerMin / 3))) };
  }
  if (
    pathname.startsWith("/api/admin/profiles") ||
    pathname.startsWith("/api/audit-logs") ||
    pathname.startsWith("/api/reports")
  ) {
    const maxPerMin = Math.min(defaultMax, 60);
    return { tier: "search", maxPerMin, burstPer5s: Math.max(10, Math.min(20, Math.ceil(maxPerMin / 3))) };
  }
  return {
    tier: "standard",
    maxPerMin: defaultMax,
    burstPer5s: Math.max(10, Math.min(50, Math.ceil(defaultMax / 3))),
  };
}

/**
 * Layer 2 (Post-Auth):
 * Keyed strictly by scopeKey + hashed verified userId + routeGroup + endpoint tier.
 * Prevents one user on a shared campus NAT IP from exhausting another user's allowance.
 */
export async function checkAuthenticatedRateLimit(
  request: Request,
  scopeKey: string,
  verifiedUserId: string,
  env: { RATE_LIMIT_MAX?: string; FILES_KV?: { get: (k: string) => Promise<string | null>; put: (k: string, v: string, o?: { expirationTtl?: number }) => Promise<void> } },
): Promise<RateLimitResult> {
  const now = Math.floor(Date.now() / 1000);
  const pathname = new URL(request.url).pathname;
  const routeGroup = getRouteGroup(pathname);
  const userHash = await hashIdentityForKey(`${scopeKey}:${verifiedUserId}`);
  const baseMax = Math.max(10, Number(env.RATE_LIMIT_MAX || "100"));
  const { tier, maxPerMin, burstPer5s } = resolveAuthenticatedTierLimits(pathname, baseMax);

  const b = consumeBucket(
    burstBuckets,
    `u_burst:${scopeKey}:${userHash}:${routeGroup}:${tier}`,
    burstPer5s,
    BURST_WINDOW_SEC,
    now,
  );
  if (!b.allowed) {
    return { allowed: false, retryAfter: b.retryAfter, limit: burstPer5s, remaining: 0, scope: "authenticated_user" };
  }

  const m = consumeBucket(
    minuteBuckets,
    `u_min:${scopeKey}:${userHash}:${routeGroup}:${tier}`,
    maxPerMin,
    MINUTE_WINDOW_SEC,
    now,
  );
  if (!m.allowed) {
    return { allowed: false, retryAfter: m.retryAfter, limit: maxPerMin, remaining: 0, scope: "authenticated_user" };
  }

  return { allowed: true, retryAfter: 0, limit: maxPerMin, remaining: m.remaining, scope: "authenticated_user" };
}

export async function checkPreAuthRateLimitPersistent(
  request: Request,
  env: {
    RATE_LIMIT_MAX?: string;
    AUTH_RATE_LIMIT_MAX?: string;
    NAT_IP_CEILING?: string;
    AUTH_FAIL_LIMIT?: string;
    FILES_KV?: {
      get: (k: string) => Promise<string | null>;
      put: (k: string, v: string, o?: { expirationTtl?: number }) => Promise<void>;
    };
  },
): Promise<RateLimitResult> {
  const localRes = checkPreAuthRateLimit(request, env);
  if (!localRes.allowed) return localRes;

  const pathname = new URL(request.url).pathname;
  if (!env.FILES_KV || !isSensitiveAuthPath(pathname)) {
    return localRes;
  }

  try {
    const ip = extractClientIp(request);
    const ipHash = await hashIdentityForKey(ip);
    const failLimit = Math.max(10, Number(env.AUTH_FAIL_LIMIT || "60"));
    const failRaw = await env.FILES_KV.get(`rl_fail:${ipHash}`);
    const failCount = failRaw ? Number(failRaw) : 0;
    if (Number.isFinite(failCount) && failCount >= failLimit) {
      return { allowed: false, retryAfter: MINUTE_WINDOW_SEC, scope: "auth_failure" };
    }

    const authMax = Math.max(5, Number(env.AUTH_RATE_LIMIT_MAX || "20"));
    const sensKey = `rl_sens:${ipHash}:${pathname}`;
    const sensRaw = await env.FILES_KV.get(sensKey);
    const sensCount = sensRaw ? Number(sensRaw) : 0;
    if (Number.isFinite(sensCount) && sensCount >= authMax) {
      return { allowed: false, retryAfter: MINUTE_WINDOW_SEC, scope: "pre_auth_sensitive" };
    }
    await env.FILES_KV.put(sensKey, String((Number.isFinite(sensCount) ? sensCount : 0) + 1), {
      expirationTtl: MINUTE_WINDOW_SEC,
    });
  } catch {
    // Fail open to isolate in-memory limit if KV is temporarily unavailable
  }

  return localRes;
}

export async function recordAuthFailure(
  request: Request,
  env?: {
    AUTH_FAIL_LIMIT?: string;
    FILES_KV?: {
      get: (k: string) => Promise<string | null>;
      put: (k: string, v: string, o?: { expirationTtl?: number }) => Promise<void>;
    };
  },
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const ip = extractClientIp(request);
  const failLimit = Math.max(10, Number(env?.AUTH_FAIL_LIMIT || "60"));
  const bucket = consumeBucket(authFailBuckets, `fail:${ip}`, failLimit, MINUTE_WINDOW_SEC, now);

  if (env?.FILES_KV && (bucket.remaining === 0 || authFailBuckets.get(`fail:${ip}`)?.count === 1 || (authFailBuckets.get(`fail:${ip}`)?.count ?? 0) % 5 === 0)) {
    try {
      const ipHash = await hashIdentityForKey(ip);
      const kvKey = `rl_fail:${ipHash}`;
      const existing = Number((await env.FILES_KV.get(kvKey)) || "0");
      const nextCount = Math.max(Number.isFinite(existing) ? existing + 1 : 1, authFailBuckets.get(`fail:${ip}`)?.count ?? 1);
      await env.FILES_KV.put(kvKey, String(nextCount), { expirationTtl: MINUTE_WINDOW_SEC });
    } catch {
      // Ignore KV failure; in-memory bucket still enforces limit
    }
  }
}

export function clearRateLimitBucketsForTests(): void {
  minuteBuckets.clear();
  burstBuckets.clear();
  authFailBuckets.clear();
}
