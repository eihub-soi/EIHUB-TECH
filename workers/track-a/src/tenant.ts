export const DEFAULT_TENANT_ID = "tenant_kgisl_eihub";
const REPLAY_WINDOW_SEC = 30;

export interface TenantContext {
  tenantId: string;
  slug: string;
  status: string;
  hostname: string;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface TenantEnv {
  EDGE_REQUIRE_SIGNATURE?: string;
  EDGE_TENANT_SIGNING_KEY?: string;
  EDGE_TENANT_SIGNING_KEY_PREV?: string;
  ENVIRONMENT?: string;
}

export function sanitizeText(val: unknown, maxLen = 200): string {
  return String(val ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/(?:javascript|vbscript|data:text\/html)\s*:/gi, "")
    .trim()
    .slice(0, maxLen);
}

export function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function verifyEdgeTenantSignature(
  request: Request,
  db: D1Database,
  env: TenantEnv,
): Promise<string | null> {
  if (request.headers.has("x-tenant-id") || request.headers.has("x-tenant-slug")) {
    throw new HttpError(403, "Client-supplied tenant headers are not permitted.");
  }

  const primary = (env.EDGE_TENANT_SIGNING_KEY || "").trim();
  const prev = (env.EDGE_TENANT_SIGNING_KEY_PREV || "").trim();
  const requireSig = env.EDGE_REQUIRE_SIGNATURE !== "false" || env.ENVIRONMENT === "production";

  if (!primary) {
    if (requireSig) {
      throw new HttpError(503, "Edge tenant signing key not configured.");
    }
    return null;
  }

  const host = (request.headers.get("x-tenant-host") || "").trim().toLowerCase().split(":")[0];
  const tsStr = (request.headers.get("x-tenant-host-ts") || "").trim();
  const nonce = (request.headers.get("x-tenant-host-nonce") || "").trim();
  const sig = (request.headers.get("x-tenant-host-sig") || "").trim().toLowerCase();

  if (!host || !tsStr || !nonce || !sig || nonce.length > 128) {
    throw new HttpError(403, "Missing edge tenant signature headers.");
  }

  const ts = Number(tsStr);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > REPLAY_WINDOW_SEC) {
    throw new HttpError(403, "Edge tenant signature expired.");
  }

  const url = new URL(request.url);
  const canonical = `${request.method.toUpperCase()}|${url.pathname}|${host}|${tsStr}|${nonce}`;
  const expectedPrimary = await hmacSha256Hex(primary, canonical);
  let valid = timingSafeHexEqual(sig, expectedPrimary);
  if (!valid && prev) {
    const expectedPrev = await hmacSha256Hex(prev, canonical);
    valid = timingSafeHexEqual(sig, expectedPrev);
  }
  if (!valid) {
    throw new HttpError(403, "Invalid edge tenant signature.");
  }

  if (crypto.getRandomValues(new Uint8Array(1))[0] < 3) {
    await db.prepare("DELETE FROM edge_nonces WHERE expires_at < ?").bind(nowSec).run();
  }

  const res = await db
    .prepare("INSERT OR IGNORE INTO edge_nonces (nonce, host, expires_at) VALUES (?, ?, ?)")
    .bind(nonce, host, nowSec + REPLAY_WINDOW_SEC)
    .run();
  if ((res.meta?.changes ?? 0) !== 1) {
    throw new HttpError(403, "Edge tenant signature replay detected.");
  }

  return host;
}

export async function resolveTenantByHost(
  db: D1Database,
  verifiedHost: string | null,
): Promise<TenantContext> {
  if (!verifiedHost) {
    const def = await db
      .prepare("SELECT id, slug, status FROM tenants WHERE id = ? LIMIT 1")
      .bind(DEFAULT_TENANT_ID)
      .first<{ id: string; slug: string; status: string }>();
    if (!def || def.status === "suspended" || def.status === "archived") {
      throw new HttpError(403, "Default tenant unavailable.");
    }
    return { tenantId: def.id, slug: def.slug, status: def.status, hostname: "localhost" };
  }

  const row = await db
    .prepare(
      "SELECT t.id, t.slug, t.status, d.verified_at FROM tenant_domains d JOIN tenants t ON d.tenant_id = t.id WHERE d.hostname = ? LIMIT 1",
    )
    .bind(verifiedHost)
    .first<{ id: string; slug: string; status: string; verified_at: string | null }>();

  if (!row || !row.verified_at) {
    throw new HttpError(403, "Unrecognized or unverified tenant hostname.");
  }
  if (row.status === "suspended" || row.status === "archived") {
    throw new HttpError(403, `Tenant '${row.slug}' is ${row.status}.`);
  }
  return { tenantId: row.id, slug: row.slug, status: row.status, hostname: verifiedHost };
}

const ALLOWED_TABLES = new Set([
  "profiles",
  "components",
  "requests",
  "request_items",
  "return_requests",
  "return_request_items",
  "departments",
  "academic_years",
  "batches",
  "purchase_orders",
  "stock_entries",
  "notifications",
  "audit_logs",
  "tenant_settings",
  "tenant_websites",
  "tenant_roles",
  "tenant_files",
  "email_logs",
]);

function stripSqlStrings(sql: string): string {
  return sql.replace(/'(?:''|[^'])*'/g, "''");
}

export function assertScopedSql(sql: string, tenantId: string, params: unknown[]): void {
  const trimmed = sql.trim();
  if (!trimmed) throw new Error("Empty SQL.");
  const unquoted = stripSqlStrings(trimmed);
  if (unquoted.includes(";") || unquoted.includes("--") || unquoted.includes("/*")) {
    throw new HttpError(403, "Unsafe SQL token blocked.");
  }
  const upper = unquoted.replace(/\s+/g, " ").toUpperCase();
  if (upper.startsWith("WITH ") || /\bUNION\b/.test(upper)) {
    throw new HttpError(403, "CTE and UNION queries blocked in TenantScopedDB.");
  }
  if (upper.startsWith("REPLACE ") || /\bINSERT\s+OR\s+REPLACE\b/.test(upper)) {
    throw new HttpError(403, "REPLACE / INSERT OR REPLACE blocked in TenantScopedDB to prevent cross-tenant overwrite.");
  }
  if (/\(\s*SELECT\b/.test(upper)) {
    throw new HttpError(403, "Nested SELECT subqueries blocked.");
  }
  if (/\bTENANT_ID\s*(!=|<>|<|>|IS\s+NOT)\b/.test(upper)) {
    throw new HttpError(403, "Negated tenant_id predicate blocked.");
  }
  const whereIdx = upper.indexOf(" WHERE ");
  if (whereIdx !== -1 && /\bOR\b/.test(upper.slice(whereIdx))) {
    throw new HttpError(403, "OR predicate in tenant-scoped WHERE blocked.");
  }
  if (!upper.startsWith("INSERT ")) {
    if (whereIdx === -1) {
      throw new HttpError(403, "Missing WHERE clause in tenant-scoped query.");
    }
    const whereClause = upper.slice(whereIdx);
    const joinCount = (upper.match(/\bJOIN\b/g) || []).length;
    const tenantRegex = /\b(?:\w+\.)?TENANT_ID\s*=\s*\?/g;
    const matches = Array.from(whereClause.matchAll(tenantRegex));
    if (matches.length < 1 + joinCount) {
      throw new HttpError(403, "Every table/JOIN must enforce tenant_id = ?.");
    }
    for (const m of matches) {
      const qEnd = whereIdx + (m.index ?? 0) + m[0].length;
      const qIdx = (upper.slice(0, qEnd).match(/\?/g) || []).length - 1;
      if (qIdx < 0 || qIdx >= params.length || params[qIdx] !== tenantId) {
        throw new HttpError(403, "Placeholder parameter at tenant_id = ? must match active tenantId.");
      }
    }
  } else {
    const insMatch = upper.match(/^INSERT\s+INTO\s+\w+\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/);
    if (!insMatch) {
      throw new HttpError(403, "Scoped INSERT must use explicit column list and VALUES clause.");
    }
    const cols = insMatch[1].split(",").map((c) => c.trim());
    const vals = insMatch[2].split(",").map((v) => v.trim());
    const tidColIdx = cols.indexOf("TENANT_ID");
    if (tidColIdx === -1 || tidColIdx >= vals.length || vals[tidColIdx] !== "?") {
      throw new HttpError(403, "INSERT must explicitly bind tenant_id = ?.");
    }
    const qIdx = vals.slice(0, tidColIdx).filter((v) => v === "?").length;
    if (qIdx >= params.length || params[qIdx] !== tenantId) {
      throw new HttpError(403, "Scoped INSERT tenant_id parameter must match active tenantId.");
    }
  }
  if (!params.includes(tenantId)) {
    throw new HttpError(403, "Bound parameters must include active tenantId.");
  }
}

export class TenantScopedDB {
  public readonly tenantId: string;
  private readonly db: D1Database;
  constructor(tenantId: string, db: D1Database) {
    this.tenantId = tenantId;
    this.db = db;
  }

  async all<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    assertScopedSql(sql, this.tenantId, params);
    const res = await this.db.prepare(sql).bind(...params).all<T>();
    return res.results ?? [];
  }

  async first<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
    assertScopedSql(sql, this.tenantId, params);
    return await this.db.prepare(sql).bind(...params).first<T>();
  }

  async run(sql: string, params: unknown[] = []): Promise<number> {
    assertScopedSql(sql, this.tenantId, params);
    const res = await this.db.prepare(sql).bind(...params).run();
    return res.meta?.changes ?? 0;
  }

  async batch(statements: Array<{ sql: string; params: unknown[] }>): Promise<D1Result[]> {
    if (statements.length === 0) return [];
    const prepared = statements.map(({ sql, params }) => {
      assertScopedSql(sql, this.tenantId, params);
      return this.db.prepare(sql).bind(...params);
    });
    return await this.db.batch(prepared);
  }

  async getById<T = Record<string, unknown>>(table: string, id: string): Promise<T | null> {
    if (!ALLOWED_TABLES.has(table)) throw new HttpError(400, "Invalid table.");
    return this.first<T>(`SELECT * FROM ${table} WHERE id = ? AND tenant_id = ? LIMIT 1`, [id, this.tenantId]);
  }

  async listByTenant<T = Record<string, unknown>>(table: string, limit = 100): Promise<T[]> {
    if (!ALLOWED_TABLES.has(table)) throw new HttpError(400, "Invalid table.");
    const safeLimit = Math.min(Math.max(1, limit), 500);
    return this.all<T>(`SELECT * FROM ${table} WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`, [
      this.tenantId,
      safeLimit,
    ]);
  }

  async deleteById(table: string, id: string): Promise<number> {
    if (!ALLOWED_TABLES.has(table)) throw new HttpError(400, "Invalid table.");
    return this.run(`DELETE FROM ${table} WHERE id = ? AND tenant_id = ?`, [id, this.tenantId]);
  }
}
