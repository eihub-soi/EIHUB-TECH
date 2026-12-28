import { HttpError } from "./db.ts";

export interface ServiceAccountCreds {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const IDENTITY_SCOPE =
  "https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/datastore";
const REQUEST_TIMEOUT_MS = 8000;
const tokenCache = new Map<string, { token: string; expiresAt: number }>();
const FIREBASE_UID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

export function isValidFirebaseUid(uid: unknown): uid is string {
  if (typeof uid !== "string") return false;
  if (uid !== uid.trim()) return false;
  if (uid === "." || uid === "..") return false;
  return FIREBASE_UID_RE.test(uid);
}

function base64UrlEncode(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const clean = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  if (!clean) throw new HttpError(503, "Invalid Firebase service account private key.");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

async function fetchWithTimeoutAndRetry(url: string, init: RequestInit, retries = 1): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const resp = await fetch(url, { ...init, signal: controller.signal });
      if (resp.status >= 500 && attempt < retries) continue;
      return resp;
    } catch (err) {
      lastErr = err;
      if (attempt >= retries) break;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new HttpError(503, `Upstream Google API request failed: ${lastErr instanceof Error ? lastErr.name : "network_error"}`);
}

export function clearFirebaseAdminTokenCache(): void {
  tokenCache.clear();
}

export function parseServiceAccount(rawJson?: string): ServiceAccountCreds {
  const trimmed = (rawJson || "").trim();
  if (!trimmed) {
    throw new HttpError(503, "Firebase service account not configured in Workers.");
  }
  try {
    let jsonText = trimmed;
    if (!jsonText.startsWith("{")) {
      jsonText = atob(jsonText);
    }
    const parsed = JSON.parse(jsonText) as Partial<ServiceAccountCreds>;
    if (
      typeof parsed.client_email !== "string" ||
      !parsed.client_email.includes("@") ||
      typeof parsed.private_key !== "string" ||
      !parsed.private_key.includes("BEGIN PRIVATE KEY")
    ) {
      throw new Error("invalid_fields");
    }
    return {
      client_email: parsed.client_email.trim(),
      private_key: parsed.private_key,
      token_uri: parsed.token_uri || GOOGLE_TOKEN_URL,
    };
  } catch {
    throw new HttpError(503, "Invalid Firebase service account configuration.");
  }
}

export async function createServiceAccountJwt(sa: ServiceAccountCreds): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      sub: sa.client_email,
      aud: sa.token_uri || GOOGLE_TOKEN_URL,
      scope: IDENTITY_SCOPE,
      iat: now,
      exp: now + 3600,
    }),
  );
  const signingInput = `${header}.${payload}`;
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      "pkcs8",
      pemToArrayBuffer(sa.private_key),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
  } catch {
    throw new HttpError(503, "Invalid Firebase service account private key format.");
  }
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

export async function getGoogleAccessToken(sa: ServiceAccountCreds): Promise<string> {
  const now = Date.now();
  const cached = tokenCache.get(sa.client_email);
  if (cached && now < cached.expiresAt) {
    return cached.token;
  }
  const assertion = await createServiceAccountJwt(sa);
  const resp = await fetchWithTimeoutAndRetry(sa.token_uri || GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(assertion)}`,
  });
  if (!resp.ok) {
    throw new HttpError(503, `Google OAuth2 token exchange failed (${resp.status}).`);
  }
  const data = (await resp.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
  if (!data || typeof data.access_token !== "string" || !data.access_token) {
    throw new HttpError(503, "Google OAuth2 response missing valid access_token.");
  }
  const ttlSec = Math.max(60, Number(data.expires_in ?? 3600) - 60);
  tokenCache.set(sa.client_email, { token: data.access_token, expiresAt: now + ttlSec * 1000 });
  return data.access_token;
}

export async function deleteFirebaseUser(
  projectId: string,
  firebaseUid: string,
  sa: ServiceAccountCreds,
): Promise<{ deleted: boolean; alreadyMissing: boolean }> {
  if (!projectId || projectId.startsWith("REPLACE_WITH_")) {
    throw new HttpError(503, "FIREBASE_PROJECT_ID not configured.");
  }
  if (!isValidFirebaseUid(firebaseUid)) {
    throw new HttpError(400, "Invalid firebase_uid format.");
  }
  const token = await getGoogleAccessToken(sa);
  const resp = await fetchWithTimeoutAndRetry(
    `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:delete`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ localId: firebaseUid }),
    },
  );
  if (resp.ok) return { deleted: true, alreadyMissing: false };
  const errBody = await resp.text().catch(() => "");
  if (resp.status === 400 && errBody.includes("USER_NOT_FOUND")) {
    return { deleted: true, alreadyMissing: true };
  }
  throw new HttpError(502, `Firebase Identity Toolkit delete failed (${resp.status}).`);
}

export async function deleteFirestoreUserDoc(
  projectId: string,
  firebaseUid: string,
  sa: ServiceAccountCreds,
): Promise<{ deleted: boolean; alreadyMissing: boolean }> {
  if (!projectId || projectId.startsWith("REPLACE_WITH_")) {
    throw new HttpError(503, "FIREBASE_PROJECT_ID not configured.");
  }
  if (!isValidFirebaseUid(firebaseUid)) {
    throw new HttpError(400, "Invalid firebase_uid format.");
  }
  const token = await getGoogleAccessToken(sa);
  const resp = await fetchWithTimeoutAndRetry(
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/profiles/${encodeURIComponent(firebaseUid)}`,
    {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    },
  );
  if (resp.ok) return { deleted: true, alreadyMissing: false };
  if (resp.status === 404) return { deleted: true, alreadyMissing: true };
  throw new HttpError(502, `Firestore document cleanup failed (${resp.status}).`);
}

export async function lookupFirebaseUser(
  projectId: string,
  firebaseUid: string,
  sa: ServiceAccountCreds,
): Promise<{ exists: boolean; disabled: boolean }> {
  if (!projectId || projectId.startsWith("REPLACE_WITH_")) {
    throw new HttpError(503, "FIREBASE_PROJECT_ID not configured.");
  }
  if (!isValidFirebaseUid(firebaseUid)) {
    throw new HttpError(400, "Invalid firebase_uid format.");
  }
  const token = await getGoogleAccessToken(sa);
  const resp = await fetchWithTimeoutAndRetry(
    `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:lookup`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ localId: [firebaseUid] }),
    },
  );
  if (!resp.ok) {
    throw new HttpError(502, `Firebase Identity Toolkit lookup failed (${resp.status}).`);
  }
  const data = (await resp.json().catch(() => null)) as { users?: unknown } | null;
  if (!data || typeof data !== "object") {
    throw new HttpError(502, "Firebase Identity Toolkit lookup returned invalid payload.");
  }
  if (data.users === undefined) {
    return { exists: false, disabled: false };
  }
  if (!Array.isArray(data.users)) {
    throw new HttpError(502, "Firebase Identity Toolkit lookup returned invalid payload.");
  }
  const u = data.users[0] as { disabled?: boolean } | undefined;
  return { exists: Boolean(u), disabled: Boolean(u?.disabled) };
}

/**
 * Generate a genuine Firebase password-reset action link via Identity Toolkit Admin API
 * with returnOobLink=true so Firebase does NOT send its own email.
 */
export async function generateFirebasePasswordResetLink(
  projectId: string,
  email: string,
  continueUrl: string | undefined,
  sa: ServiceAccountCreds,
): Promise<{ oobLink: string | null; emailNotFound: boolean }> {
  if (!projectId || projectId.startsWith("REPLACE_WITH_")) {
    throw new HttpError(503, "FIREBASE_PROJECT_ID not configured.");
  }
  const token = await getGoogleAccessToken(sa);
  const callSendOobCode = async (withContinueUrl?: string): Promise<Response> => {
    const body: Record<string, unknown> = {
      requestType: "PASSWORD_RESET",
      email,
      returnOobLink: true,
    };
    if (withContinueUrl) {
      body.continueUrl = withContinueUrl;
    }
    return fetchWithTimeoutAndRetry(
      `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:sendOobCode`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
  };

  let resp = await callSendOobCode(continueUrl);
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    let errCode = "";
    try {
      const errJson = JSON.parse(errText) as { error?: { message?: string } };
      errCode = String(errJson?.error?.message || "");
    } catch {
      errCode = "";
    }
    if (resp.status === 400 && (errCode.includes("EMAIL_NOT_FOUND") || errText.includes("EMAIL_NOT_FOUND"))) {
      return { oobLink: null, emailNotFound: true };
    }
    if (
      resp.status === 400 &&
      continueUrl &&
      (errCode.includes("UNAUTHORIZED_DOMAIN") ||
        errCode.includes("INVALID_CONTINUE_URI") ||
        errText.includes("UNAUTHORIZED_DOMAIN") ||
        errText.includes("INVALID_CONTINUE_URI"))
    ) {
      console.warn("[firebase_admin] sendOobCode continueUrl rejected; retrying without continueUrl", errCode || "domain_rejected");
      resp = await callSendOobCode(undefined);
    } else {
      throw new HttpError(502, `Firebase password reset link generation failed (${resp.status}${errCode ? `: ${errCode}` : ""}).`);
    }
  }
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    if (resp.status === 400 && errText.includes("EMAIL_NOT_FOUND")) {
      return { oobLink: null, emailNotFound: true };
    }
    throw new HttpError(502, `Firebase password reset link generation failed (${resp.status}).`);
  }
  const data = (await resp.json().catch(() => null)) as { oobLink?: unknown } | null;
  if (!data || typeof data.oobLink !== "string" || !data.oobLink.startsWith("https://")) {
    throw new HttpError(502, "Firebase password reset response missing valid oobLink.");
  }
  return { oobLink: data.oobLink, emailNotFound: false };
}

/**
 * Queries Firestore `audit_logs` for documents with `created_at < cutoffIso`
 * and deletes up to `batchLimit` matching documents via `documents:batchWrite`.
 */
export async function cleanupOldFirestoreAuditLogs(
  projectId: string,
  sa: ServiceAccountCreds,
  cutoffIso: string,
  batchLimit = 200,
): Promise<{ deleted: number }> {
  if (!projectId || projectId.startsWith("REPLACE_WITH_")) {
    throw new HttpError(503, "FIREBASE_PROJECT_ID not configured.");
  }
  const token = await getGoogleAccessToken(sa);
  const baseDocsUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents`;

  const queryResp = await fetchWithTimeoutAndRetry(`${baseDocsUrl}:runQuery`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: "audit_logs" }],
        where: {
          fieldFilter: {
            field: { fieldPath: "created_at" },
            op: "LESS_THAN",
            value: { stringValue: cutoffIso },
          },
        },
        select: { fields: [{ fieldPath: "created_at" }] },
        limit: Math.max(1, Math.min(500, batchLimit)),
      },
    }),
  });

  if (queryResp.status === 404) {
    return { deleted: 0 };
  }
  if (!queryResp.ok) {
    throw new HttpError(502, `Firestore audit_logs query failed (${queryResp.status}).`);
  }

  const rows = (await queryResp.json().catch(() => [])) as Array<{ document?: { name?: string } }>;
  const docNames = rows
    .map((r) => (typeof r?.document?.name === "string" ? r.document.name : ""))
    .filter(Boolean);
  if (docNames.length === 0) {
    return { deleted: 0 };
  }

  const batchResp = await fetchWithTimeoutAndRetry(`${baseDocsUrl}:batchWrite`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      writes: docNames.map((name) => ({ delete: name })),
    }),
  });
  if (!batchResp.ok) {
    throw new HttpError(502, `Firestore audit_logs batchWrite failed (${batchResp.status}).`);
  }

  return { deleted: docNames.length };
}

/**
 * Creates a Firebase Auth user via Identity Toolkit Admin API.
 */
export async function createFirebaseAuthUser(
  projectId: string,
  email: string,
  password: string,
  displayName: string,
  sa: ServiceAccountCreds,
): Promise<{ localId: string }> {
  if (!projectId || projectId.startsWith("REPLACE_WITH_")) {
    throw new HttpError(503, "FIREBASE_PROJECT_ID not configured.");
  }
  if (!password || password.length < 6) {
    throw new HttpError(400, "Password must be at least 6 characters.");
  }
  const token = await getGoogleAccessToken(sa);
  const resp = await fetchWithTimeoutAndRetry(
    `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password,
        displayName,
        emailVerified: true,
      }),
    },
  );
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    if (resp.status === 400 && errText.includes("EMAIL_EXISTS")) {
      throw new HttpError(409, "An account with this email already exists in Firebase Authentication.");
    }
    throw new HttpError(502, `Firebase Auth user creation failed (${resp.status}).`);
  }
  const data = (await resp.json().catch(() => null)) as { localId?: unknown } | null;
  if (!data || typeof data.localId !== "string" || !isValidFirebaseUid(data.localId)) {
    throw new HttpError(502, "Firebase Auth user creation response missing valid localId.");
  }
  return { localId: data.localId };
}

/**
 * Enables or disables a Firebase Auth user via Identity Toolkit Admin API.
 */
export async function setFirebaseUserDisabled(
  projectId: string,
  firebaseUid: string,
  disabled: boolean,
  sa: ServiceAccountCreds,
): Promise<void> {
  if (!projectId || projectId.startsWith("REPLACE_WITH_")) {
    throw new HttpError(503, "FIREBASE_PROJECT_ID not configured.");
  }
  if (!isValidFirebaseUid(firebaseUid)) {
    throw new HttpError(400, "Invalid firebase_uid format.");
  }
  const token = await getGoogleAccessToken(sa);
  const resp = await fetchWithTimeoutAndRetry(
    `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:update`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        localId: firebaseUid,
        disableUser: disabled,
      }),
    },
  );
  if (!resp.ok) {
    throw new HttpError(502, `Firebase Auth status update failed (${resp.status}).`);
  }
}
