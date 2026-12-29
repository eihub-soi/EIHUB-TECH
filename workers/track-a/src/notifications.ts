import { AppDB } from "./db.ts";
import { publishRealtimeEvent } from "./realtime.ts";

export interface NotificationEnv {
  FILES_KV?: KVNamespace;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  FREE_TIER_DAILY_PUSH_LIMIT?: string;
}

const DEFAULT_FREE_TIER_DAILY_PUSH_LIMIT = 800;
const isolateDailyPushCounts = new Map<string, number>();

function getQuotaDayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function getDailyPushLimit(env: NotificationEnv): number {
  const parsed = Number(env.FREE_TIER_DAILY_PUSH_LIMIT || "");
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_FREE_TIER_DAILY_PUSH_LIMIT;
}

export async function getNotificationQuotaStatus(env: NotificationEnv): Promise<{
  date_utc: string;
  push_sent_today: number;
  daily_push_limit: number;
  push_paused: boolean;
  cost_inr: number;
  provider: string;
}> {
  const day = getQuotaDayKey();
  const limit = getDailyPushLimit(env);
  let count = isolateDailyPushCounts.get(day) ?? 0;
  if (env.FILES_KV) {
    try {
      const raw = await env.FILES_KV.get(`notif_quota:${day}`);
      if (raw !== null) {
        const kvCount = Number(raw);
        if (Number.isFinite(kvCount) && kvCount >= 0) {
          count = Math.max(count, kvCount);
        }
      }
    } catch {
      // Fall back to isolate counter if KV read quota is exceeded
    }
  }
  return {
    date_utc: day,
    push_sent_today: count,
    daily_push_limit: limit,
    push_paused: count >= limit,
    cost_inr: 0,
    provider: "web-push-vapid-free",
  };
}

async function tryReserveFreeTierPushSlot(env: NotificationEnv): Promise<boolean> {
  const status = await getNotificationQuotaStatus(env);
  if (status.push_paused) return false;
  const nextCount = status.push_sent_today + 1;
  isolateDailyPushCounts.set(status.date_utc, nextCount);
  if (env.FILES_KV) {
    try {
      await env.FILES_KV.put(`notif_quota:${status.date_utc}`, String(nextCount), {
        expirationTtl: 60 * 60 * 48,
      });
    } catch {
      // Gracefully ignore KV write quota errors without failing D1 notification persistence
    }
  }
  return true;
}

export type NotificationVisualType = "info" | "success" | "warning" | "error";

export type NotificationCategory = "request" | "return" | "due" | "overdue" | "inventory" | "system";

export interface NotificationPreferences {
  pushEnabled: boolean;
  requestUpdates: boolean;
  returnUpdates: boolean;
  dueSoonReminders: boolean;
  overdueReminders: boolean;
  emailUpdates: boolean;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPreferences = {
  pushEnabled: true,
  requestUpdates: true,
  returnUpdates: true,
  dueSoonReminders: true,
  overdueReminders: true,
  emailUpdates: true,
};

export interface PushSubscriptionRecord {
  id: string;
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  deviceLabel?: string;
  userAgent?: string;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationMetadata {
  type: NotificationVisualType;
  event_type: string;
  link: string;
  request_id?: string;
  return_id?: string;
  component_name?: string;
}

const PREFS_TTL_SECONDS = 365 * 24 * 60 * 60;
const META_TTL_SECONDS = 90 * 24 * 60 * 60;
const DEDUP_TTL_SECONDS = 7 * 24 * 60 * 60;

function b64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64UrlDecode(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function derToRawEcdsaSig(der: Uint8Array): Uint8Array {
  if (der.length === 64) return der;
  // DER: 0x30 len 0x02 rLen r... 0x02 sLen s...
  if (der[0] !== 0x30) return der.slice(0, 64);
  let idx = 2;
  if (der[1] & 0x80) idx = 2 + (der[1] & 0x7f);
  if (der[idx] !== 0x02) return der.slice(0, 64);
  const rLen = der[idx + 1];
  const rStart = idx + 2;
  const rBytes = der.slice(rStart, rStart + rLen);
  const sIdx = rStart + rLen;
  if (der[sIdx] !== 0x02) return der.slice(0, 64);
  const sLen = der[sIdx + 1];
  const sStart = sIdx + 2;
  const sBytes = der.slice(sStart, sStart + sLen);

  const out = new Uint8Array(64);
  const rTrim = rBytes.length > 32 ? rBytes.slice(rBytes.length - 32) : rBytes;
  const sTrim = sBytes.length > 32 ? sBytes.slice(sBytes.length - 32) : sBytes;
  out.set(rTrim, 32 - rTrim.length);
  out.set(sTrim, 64 - sTrim.length);
  return out;
}

async function importVapidSigningKey(privateKeyStr: string, publicKeyStr: string): Promise<CryptoKey> {
  const trimmed = privateKeyStr.trim();
  if (trimmed.includes("BEGIN PRIVATE KEY")) {
    const b64 = trimmed
      .replace(/-----BEGIN PRIVATE KEY-----/g, "")
      .replace(/-----END PRIVATE KEY-----/g, "")
      .replace(/\s+/g, "");
    const bin = atob(b64);
    const der = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) der[i] = bin.charCodeAt(i);
    return crypto.subtle.importKey(
      "pkcs8",
      der.buffer,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
  }
  const pubRaw = b64UrlDecode(publicKeyStr.trim());
  if (pubRaw.length !== 65 || pubRaw[0] !== 0x04) {
    throw new Error("Invalid VAPID public key format (expected 65-byte uncompressed P-256 key).");
  }
  const x = b64UrlEncode(pubRaw.slice(1, 33));
  const y = b64UrlEncode(pubRaw.slice(33, 65));
  const d = trimmed.replace(/\s+/g, "");
  return crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x, y, d, ext: true },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

async function buildVapidAuthHeader(
  endpoint: string,
  subject: string,
  publicKeyStr: string,
  privateKeyStr: string,
): Promise<string> {
  const url = new URL(endpoint);
  const aud = `${url.protocol}//${url.host}`;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const enc = new TextEncoder();
  const headerB64 = b64UrlEncode(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payloadB64 = b64UrlEncode(enc.encode(JSON.stringify({ aud, exp, sub: subject })));
  const unsigned = `${headerB64}.${payloadB64}`;
  const signingKey = await importVapidSigningKey(privateKeyStr, publicKeyStr);
  const sigBuf = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    signingKey,
    enc.encode(unsigned),
  );
  const rawSig = derToRawEcdsaSig(new Uint8Array(sigBuf));
  const jwt = `${unsigned}.${b64UrlEncode(rawSig)}`;
  return `vapid t=${jwt}, k=${publicKeyStr.trim()}`;
}

function toAb(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function hkdfSha256(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", toAb(ikm), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: toAb(salt), info: toAb(info) },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

/**
 * Encrypt a Web Push payload per RFC 8291 (aes128gcm).
 */
export async function encryptWebPushPayload(
  payloadText: string,
  p256dhBase64Url: string,
  authBase64Url: string,
): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const uaPublicBytes = b64UrlDecode(p256dhBase64Url);
  const authSecret = b64UrlDecode(authBase64Url);
  const uaPublicKey = await crypto.subtle.importKey(
    "raw",
    toAb(uaPublicBytes),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );

  const asKeyPair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const asPublicBytes = new Uint8Array(await crypto.subtle.exportKey("raw", asKeyPair.publicKey));
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: uaPublicKey },
      asKeyPair.privateKey,
      256,
    ),
  );

  const prkInfo = concatBytes(
    enc.encode("WebPush: info\0"),
    uaPublicBytes,
    asPublicBytes,
  );
  const ikm = await hkdfSha256(authSecret, ecdhSecret, prkInfo, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdfSha256(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdfSha256(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);

  const aesKey = await crypto.subtle.importKey("raw", toAb(cek), "AES-GCM", false, ["encrypt"]);
  const plaintext = concatBytes(enc.encode(payloadText), new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: toAb(nonce) }, aesKey, toAb(plaintext)),
  );

  const rsBytes = new Uint8Array(4);
  new DataView(rsBytes.buffer).setUint32(0, 4096, false);
  const idLen = new Uint8Array([asPublicBytes.length]);
  return concatBytes(salt, rsBytes, idLen, asPublicBytes, ciphertext);
}

export async function sendWebPushNotification(
  sub: PushSubscriptionRecord,
  payload: Record<string, unknown>,
  env: NotificationEnv,
): Promise<{ ok: boolean; status: number; expired: boolean; error?: string }> {
  const pub = String(env.VAPID_PUBLIC_KEY || "").trim();
  const priv = String(env.VAPID_PRIVATE_KEY || "").trim();
  if (!pub || !priv) {
    return { ok: false, status: 0, expired: false, error: "VAPID keys not configured." };
  }
  const rawSubj = String(env.VAPID_SUBJECT || "mailto:eihubsoi@gmail.com").trim();
  const subject = rawSubj.startsWith("mailto:") || rawSubj.startsWith("https://") ? rawSubj : `mailto:${rawSubj}`;
  const authHeader = await buildVapidAuthHeader(sub.endpoint, subject, pub, priv);
  const bodyBytes = await encryptWebPushPayload(JSON.stringify(payload), sub.keys.p256dh, sub.keys.auth);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  let res: Response;
  try {
    res = await fetch(sub.endpoint, {
      method: "POST",
      headers: {
        Authorization: authHeader,
        "Content-Type": "application/octet-stream",
        "Content-Encoding": "aes128gcm",
        TTL: "86400",
        Urgency: "high",
      },
      body: toAb(bodyBytes),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  let errMsg: string | undefined;
  if (!res.ok) {
    try {
      const txt = (await res.text()).trim();
      errMsg = txt ? `HTTP ${res.status}: ${txt.slice(0, 180)}` : `HTTP ${res.status}`;
    } catch {
      errMsg = `HTTP ${res.status}`;
    }
  }

  return {
    ok: res.ok,
    status: res.status,
    expired: res.status === 404 || res.status === 410,
    ...(errMsg ? { error: errMsg } : {}),
  };
}

function prefsKey(userId: string): string {
  return `notif_prefs:${userId}`;
}

function subsKey(userId: string): string {
  return `push_sub:${userId}`;
}

function metaKey(notifId: string): string {
  return `notif_meta:${notifId}`;
}

function dedupStorageKey(userId: string, key: string): string {
  return `notif_dedup:${userId}:${key}`;
}

function lastPushKey(userId: string): string {
  return `push_last:${userId}`;
}

export interface PushDeliveryDiagnostic {
  ok: boolean;
  status: number;
  endpointHost?: string;
  error?: string;
  timestamp: string;
}

export async function recordLastPushDeliveryResult(
  env: NotificationEnv,
  userId: string,
  diag: PushDeliveryDiagnostic,
): Promise<void> {
  if (!env.FILES_KV) return;
  try {
    await env.FILES_KV.put(lastPushKey(userId), JSON.stringify(diag), {
      expirationTtl: 60 * 60 * 24 * 7,
    });
  } catch {
    // Ignore KV write quota errors
  }
}

export async function getLastPushDeliveryResult(
  env: NotificationEnv,
  userId: string,
): Promise<PushDeliveryDiagnostic | null> {
  if (!env.FILES_KV) return null;
  try {
    const raw = await env.FILES_KV.get(lastPushKey(userId));
    if (!raw) return null;
    return JSON.parse(raw) as PushDeliveryDiagnostic;
  } catch {
    return null;
  }
}

async function kvGetText(kv: KVNamespace | undefined, key: string): Promise<string | null> {
  if (!kv) return null;
  const buf = await kv.get(key, "arrayBuffer");
  if (!buf) return null;
  if (typeof buf === "string") return buf;
  return new TextDecoder().decode(buf);
}

export async function getUserNotificationPrefs(
  env: NotificationEnv,
  userId: string,
): Promise<NotificationPreferences> {
  if (!env.FILES_KV) return { ...DEFAULT_NOTIFICATION_PREFS };
  try {
    const raw = await kvGetText(env.FILES_KV, prefsKey(userId));
    if (!raw) return { ...DEFAULT_NOTIFICATION_PREFS };
    const parsed = JSON.parse(raw) as Partial<NotificationPreferences>;
    return {
      pushEnabled: parsed.pushEnabled ?? DEFAULT_NOTIFICATION_PREFS.pushEnabled,
      requestUpdates: parsed.requestUpdates ?? DEFAULT_NOTIFICATION_PREFS.requestUpdates,
      returnUpdates: parsed.returnUpdates ?? DEFAULT_NOTIFICATION_PREFS.returnUpdates,
      dueSoonReminders: parsed.dueSoonReminders ?? DEFAULT_NOTIFICATION_PREFS.dueSoonReminders,
      overdueReminders: parsed.overdueReminders ?? DEFAULT_NOTIFICATION_PREFS.overdueReminders,
      emailUpdates: parsed.emailUpdates ?? DEFAULT_NOTIFICATION_PREFS.emailUpdates,
    };
  } catch {
    return { ...DEFAULT_NOTIFICATION_PREFS };
  }
}

export async function saveUserNotificationPrefs(
  env: NotificationEnv,
  userId: string,
  patch: Partial<NotificationPreferences>,
): Promise<NotificationPreferences> {
  const current = await getUserNotificationPrefs(env, userId);
  const next: NotificationPreferences = {
    pushEnabled: typeof patch.pushEnabled === "boolean" ? patch.pushEnabled : current.pushEnabled,
    requestUpdates: typeof patch.requestUpdates === "boolean" ? patch.requestUpdates : current.requestUpdates,
    returnUpdates: typeof patch.returnUpdates === "boolean" ? patch.returnUpdates : current.returnUpdates,
    dueSoonReminders: typeof patch.dueSoonReminders === "boolean" ? patch.dueSoonReminders : current.dueSoonReminders,
    overdueReminders: typeof patch.overdueReminders === "boolean" ? patch.overdueReminders : current.overdueReminders,
    emailUpdates: typeof patch.emailUpdates === "boolean" ? patch.emailUpdates : current.emailUpdates,
  };
  if (env.FILES_KV) {
    await env.FILES_KV.put(prefsKey(userId), JSON.stringify(next));
  }
  return next;
}

export async function listUserPushSubscriptions(
  env: NotificationEnv,
  userId: string,
): Promise<PushSubscriptionRecord[]> {
  if (!env.FILES_KV) return [];
  try {
    const raw = await kvGetText(env.FILES_KV, subsKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PushSubscriptionRecord[]) : [];
  } catch {
    return [];
  }
}

export async function upsertUserPushSubscription(
  env: NotificationEnv,
  userId: string,
  input: { endpoint: string; keys: { p256dh: string; auth: string }; deviceLabel?: string; userAgent?: string },
): Promise<PushSubscriptionRecord[]> {
  const existing = await listUserPushSubscriptions(env, userId);
  const nowIso = new Date().toISOString();
  const idx = existing.findIndex((s) => s.endpoint === input.endpoint);
  if (idx >= 0) {
    existing[idx] = {
      ...existing[idx],
      keys: input.keys,
      deviceLabel: input.deviceLabel ?? existing[idx].deviceLabel,
      userAgent: input.userAgent ?? existing[idx].userAgent,
      updatedAt: nowIso,
    };
  } else {
    existing.push({
      id: `sub_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
      endpoint: input.endpoint,
      keys: input.keys,
      deviceLabel: input.deviceLabel,
      userAgent: input.userAgent,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }
  const trimmed = existing.slice(-15);
  if (env.FILES_KV) {
    await env.FILES_KV.put(subsKey(userId), JSON.stringify(trimmed));
  }
  return trimmed;
}

export async function removeUserPushSubscription(
  env: NotificationEnv,
  userId: string,
  endpointOrId: string,
): Promise<PushSubscriptionRecord[]> {
  const existing = await listUserPushSubscriptions(env, userId);
  const next = existing.filter((s) => s.endpoint !== endpointOrId && s.id !== endpointOrId);
  if (env.FILES_KV) {
    if (next.length === 0) {
      await env.FILES_KV.delete(subsKey(userId));
    } else {
      await env.FILES_KV.put(subsKey(userId), JSON.stringify(next));
    }
  }
  return next;
}

export function deriveNotificationMeta(row: Record<string, unknown>, role?: string): NotificationMetadata {
  const title = String(row.title || "").toLowerCase();
  const msg = String(row.message || "").toLowerCase();
  const r = (role || "student").toLowerCase();
  const isStaff = r === "admin" || r === "faculty";
  const prefix = r === "admin" ? "/admin" : r === "faculty" ? "/faculty" : "/student";

  let type: NotificationVisualType = "info";
  if (title.includes("approved") || title.includes("completed") || title.includes("accepted") || title.includes("restocked")) {
    type = "success";
  } else if (title.includes("overdue") || title.includes("due") || title.includes("low stock") || title.includes("out of stock")) {
    type = "warning";
  } else if (title.includes("rejected")) {
    type = "error";
  }

  let event_type = "general";
  let link = isStaff ? `${prefix}/dashboard` : `${prefix}/notifications`;
  if (title.includes("overdue") || msg.includes("overdue")) {
    event_type = "overdue";
    link = isStaff ? `${prefix}/outstanding` : `${prefix}/returns`;
  } else if (title.includes("due") || msg.includes("due for return")) {
    event_type = "due_reminder";
    link = isStaff ? `${prefix}/outstanding` : `${prefix}/returns`;
  } else if (title.includes("return")) {
    event_type = "return_update";
    link = isStaff ? `${prefix}/return-approvals` : `${prefix}/returns`;
  } else if (title.includes("low stock") || title.includes("out of stock")) {
    event_type = "inventory_alert";
    link = `${prefix}/inventory`;
  } else if (title.includes("request")) {
    event_type = "request_update";
    link = isStaff ? `${prefix}/pending-requests` : `${prefix}/requests`;
  }

  return { type, event_type, link };
}

function normalizeIsReadFlag(val: unknown): boolean {
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return val !== 0;
  const s = String(val ?? "").trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes";
}

export async function enrichNotificationsWithMetadata(
  env: NotificationEnv,
  rows: Array<Record<string, unknown>>,
  role?: string,
): Promise<Array<Record<string, unknown>>> {
  if (rows.length === 0) return rows;
  const metas = await Promise.all(
    rows.map(async (row) => {
      const id = String(row.id || "");
      if (env.FILES_KV && id) {
        try {
          const raw = await kvGetText(env.FILES_KV, metaKey(id));
          if (raw) {
            return JSON.parse(raw) as NotificationMetadata;
          }
        } catch {
          // fallback below
        }
      }
      return deriveNotificationMeta(row, role);
    }),
  );
  return rows.map((row, i) => ({
    ...row,
    is_read: normalizeIsReadFlag(row.is_read),
    type: metas[i].type,
    event_type: metas[i].event_type,
    link: metas[i].link,
    request_id: metas[i].request_id,
    return_id: metas[i].return_id,
    component_name: metas[i].component_name,
  }));
}

export async function getStaffRecipientsForDepartment(
  appDb: AppDB,
  department?: string | null,
): Promise<Array<{ id: string; role: string }>> {
  const rows = await appDb
    .all<{ id: string; role: string; department: string | null }>(
      "SELECT id, role, department FROM profiles WHERE is_active = 1 AND LOWER(role) IN ('admin', 'faculty')",
    )
    .catch(() => []);
  const deptNorm = String(department || "").trim().toLowerCase();
  return rows
    .filter((p) => {
      const r = String(p.role || "").toLowerCase();
      if (r === "admin") return true;
      if (!deptNorm) return true;
      const pDept = String(p.department || "").trim().toLowerCase();
      return !pDept || pDept === deptNorm;
    })
    .map((p) => ({ id: p.id, role: String(p.role || "faculty").toLowerCase() }));
}

function isCategoryEnabled(prefs: NotificationPreferences, category: NotificationCategory): boolean {
  switch (category) {
    case "request":
      return prefs.requestUpdates;
    case "return":
      return prefs.returnUpdates;
    case "due":
      return prefs.dueSoonReminders;
    case "overdue":
      return prefs.overdueReminders;
    case "inventory":
    case "system":
      return true;
  }
}

export interface NotifyRecipient {
  userId: string;
  link?: string;
}

export async function notifyUsers(params: {
  appDb: AppDB;
  env: NotificationEnv;
  recipients: NotifyRecipient[];
  title: string;
  message: string;
  type: NotificationVisualType;
  eventType: string;
  category: NotificationCategory;
  defaultLink: string;
  requestId?: string;
  returnId?: string;
  componentName?: string;
  dedupKey?: string;
  waitUntil?: (p: Promise<unknown>) => void;
}): Promise<{ inserted: number; pushed: number }> {
  const {
    appDb,
    env,
    recipients,
    title,
    message,
    type,
    eventType,
    category,
    defaultLink,
    requestId,
    returnId,
    componentName,
    dedupKey,
    waitUntil,
  } = params;

  const seenUsers = new Set<string>();
  const uniqueRecipients: NotifyRecipient[] = [];
  for (const rec of recipients) {
    const uid = String(rec.userId || "").trim();
    if (!uid || seenUsers.has(uid)) continue;
    seenUsers.add(uid);
    uniqueRecipients.push({ ...rec, userId: uid });
  }

  let inserted = 0;
  let pushed = 0;
  const nowIso = new Date().toISOString();

  await Promise.allSettled(
    uniqueRecipients.map(async (rec) => {
      const uid = rec.userId;
      try {
        if (dedupKey && env.FILES_KV) {
          const dKey = dedupStorageKey(uid, dedupKey);
          const already = await kvGetText(env.FILES_KV, dKey);
          if (already) return;
          await env.FILES_KV.put(dKey, nowIso);
        }

        // Essential application realtime sync (independent of optional notification/push preferences)
        if (category === "request" || category === "return") {
          await publishRealtimeEvent(appDb, {
            eventType: eventType || `${category}.updated`,
            entity: category,
            entityId: requestId || returnId || "",
            targetScope: "user",
            targetUserId: uid,
            actorId: "system",
          });
        }

        const prefs = await getUserNotificationPrefs(env, uid);
        if (!isCategoryEnabled(prefs, category)) return;

        const notifId = `notif_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
        const link = rec.link || defaultLink;

        await appDb.run(
          "INSERT INTO notifications (id, user_id, title, message, is_read, created_at) VALUES (?, ?, ?, ?, 0, ?)",
          [notifId, uid, title, message, nowIso],
        );
        inserted++;

        if (category !== "request" && category !== "return") {
          await publishRealtimeEvent(appDb, {
            eventType: eventType || "notification.created",
            entity: "notification",
            entityId: notifId,
            targetScope: "user",
            targetUserId: uid,
            actorId: "system",
          });
        }

        if (env.FILES_KV) {
          const meta: NotificationMetadata = {
            type,
            event_type: eventType,
            link,
            ...(requestId ? { request_id: requestId } : {}),
            ...(returnId ? { return_id: returnId } : {}),
            ...(componentName ? { component_name: componentName } : {}),
          };
          try {
            await env.FILES_KV.put(metaKey(notifId), JSON.stringify(meta));
          } catch {
            // Preserve D1 notification record even if KV free-tier write quota is reached
          }
        }

        if (prefs.pushEnabled && env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) {
          const runPushDelivery = async () => {
            const subs = await listUserPushSubscriptions(env, uid);
            if (subs.length > 0) {
              const allowed = await tryReserveFreeTierPushSlot(env);
              if (!allowed) {
                if (env.FILES_KV) {
                  try {
                    await env.FILES_KV.put(
                      metaKey(notifId),
                      JSON.stringify({
                        type,
                        event_type: eventType,
                        link,
                        push_deferred: true,
                        ...(requestId ? { request_id: requestId } : {}),
                        ...(returnId ? { return_id: returnId } : {}),
                        ...(componentName ? { component_name: componentName } : {}),
                      }),
                    );
                  } catch {}
                }
                return;
              }
              let pruned = false;
              const activeSubs: PushSubscriptionRecord[] = [];
              let lastDiag: PushDeliveryDiagnostic | null = null;
              for (const sub of subs) {
                let host = "";
                try { host = new URL(sub.endpoint).host; } catch {}
                try {
                  const res = await sendWebPushNotification(
                    sub,
                    {
                      title,
                      body: message,
                      url: link,
                      tag: dedupKey || eventType,
                      data: {
                        notificationId: notifId,
                        eventType,
                        url: link,
                        requestId: requestId || null,
                        returnId: returnId || null,
                      },
                    },
                    env,
                  );
                  lastDiag = {
                    ok: res.ok,
                    status: res.status,
                    endpointHost: host,
                    ...(res.error ? { error: res.error } : {}),
                    timestamp: new Date().toISOString(),
                  };
                  if (res.expired) {
                    pruned = true;
                  } else {
                    activeSubs.push(sub);
                    if (res.ok) pushed++;
                  }
                } catch (err: any) {
                  activeSubs.push(sub);
                  lastDiag = {
                    ok: false,
                    status: 0,
                    endpointHost: host,
                    error: String(err?.message || "Web Push request failed"),
                    timestamp: new Date().toISOString(),
                  };
                }
              }
              if (lastDiag) {
                await recordLastPushDeliveryResult(env, uid, lastDiag);
              }
              if (pruned && env.FILES_KV) {
                if (activeSubs.length === 0) {
                  await env.FILES_KV.delete(subsKey(uid));
                } else {
                  await env.FILES_KV.put(subsKey(uid), JSON.stringify(activeSubs));
                }
              }
            }
          };
          if (waitUntil) {
            waitUntil(runPushDelivery().catch(() => {}));
          } else {
            await runPushDelivery();
          }
        }
      } catch (err) {
        console.warn("[Notifications] Failed to deliver notification:", err);
      }
    }),
  );

  return { inserted, pushed };
}

export async function sendTestWebPush(
  appDb: AppDB,
  env: NotificationEnv,
  userId: string,
  role: string,
): Promise<{
  ok: boolean;
  status: number;
  sent: number;
  failed: number;
  expired: number;
  subscriptionCount: number;
  error?: string;
  timestamp: string;
}> {
  const nowIso = new Date().toISOString();
  const notifId = `notif_test_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const roleLower = String(role || "student").toLowerCase();
  const targetLink = roleLower === "admin" ? "/admin/notifications" : roleLower === "faculty" ? "/faculty/notifications" : "/student/notifications";
  const title = "EI HUB Test Notification";
  const message = "External Web Push is working on this device.";

  await appDb.run(
    "INSERT INTO notifications (id, user_id, title, message, is_read, created_at) VALUES (?, ?, ?, ?, 0, ?)",
    [notifId, userId, title, message, nowIso],
  );
  if (env.FILES_KV) {
    try {
      await env.FILES_KV.put(
        metaKey(notifId),
        JSON.stringify({ type: "info", event_type: "test_push", link: targetLink }),
      );
    } catch {}
  }

  const subs = await listUserPushSubscriptions(env, userId);
  if (subs.length === 0) {
    const diag: PushDeliveryDiagnostic = {
      ok: false,
      status: 0,
      error: "No push subscription registered on the backend for this user.",
      timestamp: nowIso,
    };
    await recordLastPushDeliveryResult(env, userId, diag);
    return { ok: false, status: 0, sent: 0, failed: 0, expired: 0, subscriptionCount: 0, error: diag.error, timestamp: nowIso };
  }

  const allowed = await tryReserveFreeTierPushSlot(env);
  if (!allowed) {
    const diag: PushDeliveryDiagnostic = {
      ok: false,
      status: 429,
      error: "Daily free-tier push quota reached; notification saved in D1.",
      timestamp: nowIso,
    };
    await recordLastPushDeliveryResult(env, userId, diag);
    return { ok: false, status: 429, sent: 0, failed: subs.length, expired: 0, subscriptionCount: subs.length, error: diag.error, timestamp: nowIso };
  }

  let sent = 0;
  let failed = 0;
  let expiredCount = 0;
  let lastStatus = 0;
  let lastError: string | undefined;
  let lastHost = "";
  const activeSubs: PushSubscriptionRecord[] = [];

  for (const sub of subs) {
    try { lastHost = new URL(sub.endpoint).host; } catch {}
    try {
      const res = await sendWebPushNotification(
        sub,
        {
          title,
          body: message,
          url: targetLink,
          tag: `test-push-${Date.now()}`,
          data: { notificationId: notifId, eventType: "test_push", url: targetLink },
        },
        env,
      );
      lastStatus = res.status;
      if (res.expired) {
        expiredCount++;
        lastError = res.error || "Push subscription expired (410/404).";
      } else {
        activeSubs.push(sub);
        if (res.ok) sent++;
        else {
          failed++;
          lastError = res.error || `Push endpoint returned HTTP ${res.status}`;
        }
      }
    } catch (err: any) {
      activeSubs.push(sub);
      failed++;
      lastError = String(err?.message || "Web Push fetch error");
    }
  }

  if (expiredCount > 0 && env.FILES_KV) {
    try {
      if (activeSubs.length === 0) await env.FILES_KV.delete(subsKey(userId));
      else await env.FILES_KV.put(subsKey(userId), JSON.stringify(activeSubs));
    } catch {}
  }

  const ok = sent > 0;
  const diag: PushDeliveryDiagnostic = {
    ok,
    status: lastStatus,
    endpointHost: lastHost,
    ...(lastError ? { error: lastError } : {}),
    timestamp: nowIso,
  };
  await recordLastPushDeliveryResult(env, userId, diag);

  return {
    ok,
    status: lastStatus,
    sent,
    failed,
    expired: expiredCount,
    subscriptionCount: activeSubs.length,
    ...(lastError ? { error: lastError } : {}),
    timestamp: nowIso,
  };
}
