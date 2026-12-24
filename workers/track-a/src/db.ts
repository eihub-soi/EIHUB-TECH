export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function sanitizeText(value: unknown, maxLen = 255): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\0/g, "").trim().slice(0, maxLen);
}

/**
 * Parses a JSON request body and converts SyntaxError into a 400 Bad Request HttpError.
 */
export async function parseJsonBody<T = Record<string, unknown>>(request: Request): Promise<T> {
  try {
    const parsed = await request.json();
    if (parsed === null || typeof parsed !== "object") {
      throw new HttpError(400, "JSON request body must be an object or array.");
    }
    return parsed as T;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, "Invalid JSON request body.");
  }
}

export function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

const EDGE_MAX_SKEW_SEC = 120;

export async function verifyEdgeSignature(
  request: Request,
  env: {
    EDGE_SIGNING_KEY?: string;
    EDGE_SIGNING_KEY_PREV?: string;
    EDGE_REQUIRE_SIGNATURE?: string;
  },
  db: D1Database,
): Promise<void> {
  const keys = [env.EDGE_SIGNING_KEY, env.EDGE_SIGNING_KEY_PREV]
    .map((k) => (k || "").trim())
    .filter(Boolean);
  const requireSig = String(env.EDGE_REQUIRE_SIGNATURE || "").toLowerCase() === "true";

  const xHost = (request.headers.get("x-edge-host") || "").trim().toLowerCase();
  const tsStr = (request.headers.get("x-edge-timestamp") || "").trim();
  const nonce = (request.headers.get("x-edge-nonce") || "").trim();
  const sig = (request.headers.get("x-edge-signature") || "").trim().toLowerCase();

  if (keys.length === 0) {
    if (requireSig) {
      throw new HttpError(503, "Edge signing secret not configured.");
    }
    return;
  }

  if (!xHost || !tsStr || !nonce || !sig) {
    if (requireSig) {
      throw new HttpError(403, "Missing edge signature.");
    }
    return;
  }

  const tsNum = Number(tsStr);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isInteger(tsNum) || Math.abs(nowSec - tsNum) > EDGE_MAX_SKEW_SEC) {
    throw new HttpError(403, "Expired edge signature.");
  }

  const url = new URL(request.url);
  const message = `${request.method.toUpperCase()}|${url.pathname}|${xHost}|${tsStr}|${nonce}`;
  const enc = new TextEncoder();

  let verified = false;
  for (const keyStr of keys) {
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(keyStr),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const mac = await crypto.subtle.sign("HMAC", key, enc.encode(message));
    const expected = Array.from(new Uint8Array(mac))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    if (timingSafeHexEqual(sig, expected)) {
      verified = true;
      break;
    }
  }
  if (!verified) {
    throw new HttpError(403, "Invalid edge signature.");
  }

  // Prune expired nonces probabilistically (~5% of requests) to halve D1 write load;
  // daily scheduled cleanup (cleanup.ts) also purges all expired nonces.
  if (Math.random() < 0.05) {
    await db
      .prepare("DELETE FROM edge_nonces WHERE expires_at < ?")
      .bind(nowSec)
      .run();
  }
  const insertRes = await db
    .prepare("INSERT OR IGNORE INTO edge_nonces (nonce, host, expires_at) VALUES (?, ?, ?)")
    .bind(nonce, xHost, nowSec + EDGE_MAX_SKEW_SEC + 60)
    .run();
  if ((insertRes.meta?.changes ?? 0) === 0) {
    throw new HttpError(403, "Replayed edge request.");
  }
}

export class AppDB {
  readonly db: D1Database;

  constructor(db: D1Database) {
    this.db = db;
  }

  async first<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
    const res = await this.db.prepare(sql).bind(...params).first<T>();
    return res ?? null;
  }

  async all<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.db.prepare(sql).bind(...params).all<T>();
    return res.results ?? [];
  }

  async run(sql: string, params: unknown[] = []): Promise<number> {
    const res = await this.db.prepare(sql).bind(...params).run();
    return res.meta?.changes ?? 0;
  }

  async batch(statements: Array<{ sql: string; params: unknown[] }>): Promise<D1Result[]> {
    if (statements.length === 0) return [];
    const prepared = statements.map((s) => this.db.prepare(s.sql).bind(...s.params));
    return await this.db.batch(prepared);
  }

  async getById<T = Record<string, unknown>>(table: string, id: string): Promise<T | null> {
    return this.first<T>(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [id]);
  }

  async deleteById(table: string, id: string): Promise<number> {
    return this.run(`DELETE FROM ${table} WHERE id = ?`, [id]);
  }
}
