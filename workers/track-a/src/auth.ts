import { HttpError, type TenantContext, type TenantScopedDB } from "./tenant.ts";

export interface AuthenticatedUser {
  id: string;
  firebase_uid: string;
  email: string;
  full_name: string;
  role: "student" | "faculty" | "admin";
  is_platform_admin: boolean;
  tenant_id: string;
}

export interface AuthEnv {
  ENVIRONMENT?: string;
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_API_KEY?: string;
  FIREBASE_AUTH_DISABLED?: string;
  DEV_JWKS_JSON?: string;
  DEV_REVOKED_UIDS?: string;
}

function isLocalDevAuthAllowed(env: AuthEnv): boolean {
  const mode = (env.ENVIRONMENT || "development").trim().toLowerCase();
  return mode === "development" || mode === "test";
}

interface JwkKey {
  kid?: string;
  kty: string;
  n?: string;
  e?: string;
}

let cachedJwks: { keys: JwkKey[]; expiresAt: number; fetchedAt: number } | null = null;
let inFlightJwksRefresh: Promise<JwkKey[]> | null = null;
const MIN_JWKS_REFRESH_INTERVAL_MS = 10_000;

export function clearJwksCache(): void {
  cachedJwks = null;
  inFlightJwksRefresh = null;
}
const GOOGLE_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

function base64UrlToUint8Array(input: string): Uint8Array {
  const pad = input.length % 4 === 0 ? "" : "=".repeat(4 - (input.length % 4));
  const b64 = (input + pad).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeJwtPart<T>(part: string): T {
  const bytes = base64UrlToUint8Array(part);
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

const AUTH_FETCH_TIMEOUT_MS = 8000;

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AUTH_FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function getJwks(env: AuthEnv, forceRefresh = false): Promise<JwkKey[]> {
  if (isLocalDevAuthAllowed(env) && env.DEV_JWKS_JSON) {
    return (JSON.parse(env.DEV_JWKS_JSON) as { keys: JwkKey[] }).keys || [];
  }
  const now = Date.now();
  if (!forceRefresh && cachedJwks && now < cachedJwks.expiresAt) {
    return cachedJwks.keys;
  }
  if (forceRefresh && cachedJwks && now - cachedJwks.fetchedAt < MIN_JWKS_REFRESH_INTERVAL_MS) {
    return cachedJwks.keys;
  }
  if (inFlightJwksRefresh) {
    return inFlightJwksRefresh;
  }
  inFlightJwksRefresh = (async () => {
    let resp: Response;
    try {
      resp = await fetchWithTimeout(GOOGLE_JWKS_URL);
    } catch {
      throw new HttpError(503, "Unable to fetch Firebase public keys (timeout or network error).");
    }
    if (!resp.ok) throw new HttpError(503, "Unable to fetch Firebase public keys.");
    const data = (await resp.json()) as { keys?: JwkKey[] };
    const fetchedAt = Date.now();
    cachedJwks = { keys: data.keys ?? [], expiresAt: fetchedAt + 3600_000, fetchedAt };
    return cachedJwks.keys;
  })();
  try {
    return await inFlightJwksRefresh;
  } finally {
    inFlightJwksRefresh = null;
  }
}

async function isTokenRevoked(uid: string, iat: number, rawToken: string, env: AuthEnv): Promise<boolean> {
  const allowDev = isLocalDevAuthAllowed(env);
  if (allowDev && env.DEV_REVOKED_UIDS) {
    const revoked = env.DEV_REVOKED_UIDS.split(",").map((s) => s.trim());
    if (revoked.includes(uid)) return true;
  }
  if (!(allowDev && env.DEV_JWKS_JSON)) {
    const apiKey = (env.FIREBASE_API_KEY || "").trim();
    if (!apiKey || apiKey.startsWith("REPLACE_WITH_")) {
      throw new HttpError(503, "Firebase API key is not configured for revocation check (fail-closed).");
    }
    let resp: Response;
    try {
      resp = await fetchWithTimeout(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ idToken: rawToken }),
        },
      );
    } catch {
      throw new HttpError(503, "Firebase revocation check unavailable (fail-closed).");
    }
    if (!resp.ok) return true;
    const data = (await resp.json()) as { users?: Array<{ validSince?: string; disabled?: boolean }> };
    const u = data.users?.[0];
    if (!u || u.disabled) return true;
    if (u.validSince && iat < Number(u.validSince)) return true;
  }
  return false;
}

export async function authenticateRequest(
  request: Request,
  tenantCtx: TenantContext,
  tdb: TenantScopedDB,
  db: D1Database,
  env: AuthEnv,
  options?: { allowUnprovisionedSync?: boolean },
): Promise<AuthenticatedUser> {
  if ((env.ENVIRONMENT || "").trim().toLowerCase() !== "production" && env.FIREBASE_AUTH_DISABLED === "true") {
    throw new HttpError(503, "Firebase authentication is disabled in staging (fail-closed).");
  }

  const projectId = (env.FIREBASE_PROJECT_ID || "").trim();
  if (!projectId || projectId.startsWith("REPLACE_WITH_")) {
    throw new HttpError(503, "Firebase authentication is not configured (fail-closed).");
  }

  const authHeader = request.headers.get("authorization") || "";
  if (!authHeader.startsWith("Bearer ")) {
    throw new HttpError(401, "Missing Bearer authorization token.");
  }
  const token = authHeader.slice(7).trim();
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new HttpError(401, "Malformed JWT token.");
  }

  let header: { alg?: string; kid?: string };
  let payload: {
    iss?: string;
    aud?: string;
    sub?: string;
    uid?: string;
    user_id?: string;
    email?: string;
    email_verified?: boolean;
    exp?: number;
    iat?: number;
    auth_time?: number;
  };
  try {
    header = decodeJwtPart(parts[0]);
    payload = decodeJwtPart(parts[1]);
  } catch {
    throw new HttpError(401, "Invalid JWT encoding.");
  }

  if (header.alg !== "RS256" || !header.kid) {
    throw new HttpError(401, "Unsupported JWT algorithm.");
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) {
    throw new HttpError(401, "JWT token expired.");
  }
  if (!payload.iat || payload.iat > nowSec + 300) {
    throw new HttpError(401, "Invalid JWT issued-at timestamp.");
  }
  if (
    payload.auth_time !== undefined &&
    (typeof payload.auth_time !== "number" || !Number.isFinite(payload.auth_time) || payload.auth_time > nowSec + 300)
  ) {
    throw new HttpError(401, "Invalid JWT auth_time timestamp.");
  }
  if (payload.aud !== projectId || payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new HttpError(401, "JWT issuer or audience mismatch.");
  }

  const uid = payload.uid || payload.user_id || payload.sub || "";
  if (!uid) throw new HttpError(401, "JWT missing subject.");

  let keys = await getJwks(env);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk && !(isLocalDevAuthAllowed(env) && env.DEV_JWKS_JSON)) {
    keys = await getJwks(env, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new HttpError(401, "Signing key not found.");

  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    jwk as JsonWebKey,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signedData = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const sigBytes = base64UrlToUint8Array(parts[2]);
  const verified = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, sigBytes as BufferSource, signedData);
  if (!verified) {
    throw new HttpError(401, "Invalid JWT signature.");
  }

  if (await isTokenRevoked(uid, payload.iat, token, env)) {
    throw new HttpError(401, "Firebase token has been revoked or user is disabled.");
  }

  interface ProfileAuthRow {
    id: string;
    firebase_uid: string | null;
    email: string;
    full_name: string;
    role: string;
    is_active: number;
    batch_id?: string | null;
  }

  const matchedById = new Map<string, ProfileAuthRow>();

  const fbRows = await tdb.all<ProfileAuthRow>(
    "SELECT id, firebase_uid, email, full_name, role, is_active, batch_id FROM profiles WHERE firebase_uid = ? AND tenant_id = ?",
    [uid, tenantCtx.tenantId],
  );
  for (const row of fbRows) matchedById.set(row.id, row);

  const idRows = await tdb.all<ProfileAuthRow>(
    "SELECT id, firebase_uid, email, full_name, role, is_active, batch_id FROM profiles WHERE id = ? AND tenant_id = ?",
    [uid, tenantCtx.tenantId],
  );
  for (const row of idRows) matchedById.set(row.id, row);

  const normalizedEmail = (payload.email || "").trim().toLowerCase();
  const emailVerified = payload.email_verified === true;
  if (emailVerified && normalizedEmail) {
    const emailRows = await tdb.all<ProfileAuthRow>(
      "SELECT id, firebase_uid, email, full_name, role, is_active, batch_id FROM profiles WHERE LOWER(TRIM(email)) = ? AND tenant_id = ?",
      [normalizedEmail, tenantCtx.tenantId],
    );
    for (const row of emailRows) matchedById.set(row.id, row);
  }

  if (matchedById.size > 1) {
    throw new HttpError(409, "Ambiguous or conflicting profile mapping detected.");
  }

  const profile = matchedById.size === 1 ? matchedById.values().next().value ?? null : null;

  const pa =
    emailVerified && normalizedEmail
      ? await db
          .prepare("SELECT id FROM platform_admins WHERE (firebase_uid = ? OR LOWER(TRIM(email)) = ?) AND is_active = 1 LIMIT 1")
          .bind(uid, normalizedEmail)
          .first<{ id: string }>()
      : await db
          .prepare("SELECT id FROM platform_admins WHERE firebase_uid = ? AND is_active = 1 LIMIT 1")
          .bind(uid)
          .first<{ id: string }>();

  if (!profile) {
    if (pa) {
      return {
        id: pa.id,
        firebase_uid: uid,
        email: payload.email || "platform@eihub.local",
        full_name: "Platform Admin",
        role: "admin",
        is_platform_admin: true,
        tenant_id: tenantCtx.tenantId,
      };
    }
    if (options?.allowUnprovisionedSync) {
      return {
        id: uid,
        firebase_uid: uid,
        email: payload.email || "",
        full_name: "",
        role: "student",
        is_platform_admin: false,
        tenant_id: tenantCtx.tenantId,
      };
    }
    throw new HttpError(403, "User profile not found in this tenant.");
  }
  if (profile.is_active !== 1) {
    throw new HttpError(403, "User account is inactive.");
  }
  if (profile.role === "student" && profile.batch_id) {
    const batchRow = await tdb
      .first<{ is_active: number }>(
        "SELECT is_active FROM batches WHERE id = ? AND tenant_id = ? LIMIT 1",
        [profile.batch_id, tenantCtx.tenantId],
      )
      .catch(() => null);
    if (batchRow && Number(batchRow.is_active) !== 1) {
      throw new HttpError(
        403,
        "Your admission batch is currently inactive. Please contact the administrator.",
      );
    }
  }

  const existingFbUid = (profile.firebase_uid || "").trim();
  if (existingFbUid && existingFbUid !== uid) {
    throw new HttpError(403, "Profile ownership mismatch. Access denied.");
  }
  if (!existingFbUid) {
    const profileEmail = (profile.email || "").trim().toLowerCase();
    const emailMatches = Boolean(emailVerified && normalizedEmail && profileEmail && profileEmail === normalizedEmail);
    if (profile.id !== uid && !emailMatches) {
      throw new HttpError(403, "Profile ownership mismatch. Access denied.");
    }
  }

  const role = profile.role === "admin" || profile.role === "faculty" ? profile.role : "student";
  return {
    id: profile.id,
    firebase_uid: existingFbUid || uid,
    email: profile.email,
    full_name: profile.full_name,
    role,
    is_platform_admin: Boolean(pa),
    tenant_id: tenantCtx.tenantId,
  };
}
