import { HttpError, timingSafeHexEqual } from "./tenant.ts";

export interface TimestampCursorPayload {
  v: 1;
  tid: string;
  scope: string;
  ts: string;
  id: string;
  exp: number;
}

export interface PaginationParams {
  limit: number;
  cursor: TimestampCursorPayload | null;
}

const CURSOR_TTL_SECONDS = 3600;

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecodeToString(b64u: string): string {
  const b64 = b64u.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function signPayload(payloadB64: string, secret: string): Promise<string> {
  if (!secret) return payloadB64;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64)));
  const hex = Array.from(sig)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${payloadB64}.${hex}`;
}

export function getCursorSecrets(env: {
  OTP_HMAC_SECRET?: string;
  EDGE_TENANT_SIGNING_KEY?: string;
  EDGE_TENANT_SIGNING_KEY_PREV?: string;
  ENVIRONMENT?: string;
}): { primary: string; prev: string } {
  const primary = (env.OTP_HMAC_SECRET || env.EDGE_TENANT_SIGNING_KEY || "").trim();
  if (!primary && (env.ENVIRONMENT || "").trim().toLowerCase() === "production") {
    throw new HttpError(500, "Cursor signing secret not configured.");
  }
  return {
    primary,
    prev: (env.EDGE_TENANT_SIGNING_KEY_PREV || "").trim(),
  };
}

export async function parseTimestampPagination(
  url: URL,
  tenantId: string,
  scope: string,
  env: {
    OTP_HMAC_SECRET?: string;
    EDGE_TENANT_SIGNING_KEY?: string;
    EDGE_TENANT_SIGNING_KEY_PREV?: string;
    ENVIRONMENT?: string;
  },
  defaultLimit = 200,
  maxLimit = 500,
): Promise<PaginationParams> {
  const secrets = getCursorSecrets(env);
  const rawLimit = url.searchParams.get("limit");
  let limit = defaultLimit;
  if (rawLimit !== null && rawLimit.trim() !== "") {
    const parsed = Number(rawLimit);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new HttpError(400, "Invalid pagination limit.");
    }
    limit = Math.min(Math.floor(parsed), maxLimit);
  }

  const cursorRaw = url.searchParams.get("cursor");
  if (cursorRaw === null) {
    return { limit, cursor: null };
  }

  const trimmed = cursorRaw.trim();
  if (!trimmed) {
    throw new HttpError(400, "Invalid pagination cursor.");
  }

  const { primary, prev } = secrets;
  const parts = trimmed.split(".");
  if (primary && parts.length !== 2) {
    throw new HttpError(400, "Invalid pagination cursor.");
  }
  const payloadB64 = parts[0];

  if (primary) {
    const expectedPrimary = await signPayload(payloadB64, primary);
    const primaryOk = timingSafeHexEqual(trimmed, expectedPrimary);
    let prevOk = false;
    if (!primaryOk && prev) {
      const expectedPrev = await signPayload(payloadB64, prev);
      prevOk = timingSafeHexEqual(trimmed, expectedPrev);
    }
    if (!primaryOk && !prevOk) {
      throw new HttpError(400, "Invalid pagination cursor.");
    }
  }

  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(base64UrlDecodeToString(payloadB64)) as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Invalid or expired pagination cursor.");
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    obj.v !== 1 ||
    obj.tid !== tenantId ||
    obj.scope !== scope ||
    typeof obj.ts !== "string" ||
    typeof obj.id !== "string" ||
    obj.id.length === 0 ||
    typeof obj.exp !== "number" ||
    obj.exp < nowSec
  ) {
    throw new HttpError(400, "Invalid or expired pagination cursor.");
  }

  return {
    limit,
    cursor: {
      v: 1,
      tid: tenantId,
      scope,
      ts: obj.ts,
      id: obj.id,
      exp: obj.exp,
    },
  };
}

export async function buildTimestampCursor(
  tenantId: string,
  scope: string,
  ts: string,
  id: string,
  env: {
    OTP_HMAC_SECRET?: string;
    EDGE_TENANT_SIGNING_KEY?: string;
    ENVIRONMENT?: string;
  },
): Promise<string> {
  const payload: TimestampCursorPayload = {
    v: 1,
    tid: tenantId,
    scope,
    ts,
    id,
    exp: Math.floor(Date.now() / 1000) + CURSOR_TTL_SECONDS,
  };
  const payloadB64 = base64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify(payload)));
  const { primary } = getCursorSecrets(env);
  return signPayload(payloadB64, primary);
}
