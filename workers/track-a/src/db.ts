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

const poItemsEnsuredDbs = new WeakSet<object>();

export async function ensurePurchaseOrderItemsTable(db: D1Database): Promise<void> {
  if (poItemsEnsuredDbs.has(db)) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS purchase_order_items (
        id TEXT PRIMARY KEY,
        purchase_order_id TEXT NOT NULL,
        po_number TEXT NOT NULL,
        line_index INTEGER NOT NULL DEFAULT 1,
        component_id TEXT,
        component_name TEXT NOT NULL,
        component_category TEXT DEFAULT 'General',
        hsn_code TEXT DEFAULT '',
        quantity INTEGER NOT NULL DEFAULT 1,
        unit TEXT DEFAULT 'pcs',
        unit_cost REAL NOT NULL DEFAULT 0,
        discount REAL DEFAULT 0,
        tax_rate REAL DEFAULT 0,
        gst_amount REAL DEFAULT 0,
        total_cost REAL NOT NULL DEFAULT 0,
        location TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    )
    .run();
  await db
    .prepare("CREATE INDEX IF NOT EXISTS idx_po_items_po_id ON purchase_order_items (purchase_order_id)")
    .run()
    .catch(() => {});
  await db
    .prepare("CREATE INDEX IF NOT EXISTS idx_po_items_po_num ON purchase_order_items (po_number)")
    .run()
    .catch(() => {});
  poItemsEnsuredDbs.add(db);
}

const importJobItemsEnsuredDbs = new WeakSet<object>();

export async function ensureImportJobItemsTable(db: D1Database): Promise<void> {
  if (importJobItemsEnsuredDbs.has(db)) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS import_job_items (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        row_number INTEGER NOT NULL DEFAULT 1,
        component_id TEXT,
        component_name TEXT NOT NULL,
        category TEXT DEFAULT 'General',
        hsn_code TEXT DEFAULT '',
        quantity_added INTEGER NOT NULL DEFAULT 0,
        unit TEXT DEFAULT 'pcs',
        unit_cost REAL,
        previous_stock INTEGER NOT NULL DEFAULT 0,
        new_stock INTEGER NOT NULL DEFAULT 0,
        source_ref TEXT DEFAULT '',
        action_type TEXT DEFAULT 'created',
        description TEXT DEFAULT '',
        location TEXT DEFAULT '',
        status TEXT DEFAULT 'active',
        updated_at TEXT DEFAULT '',
        created_at TEXT NOT NULL
      )`,
    )
    .run();
  await db.prepare("ALTER TABLE import_job_items ADD COLUMN description TEXT DEFAULT ''").run().catch(() => {});
  await db.prepare("ALTER TABLE import_job_items ADD COLUMN location TEXT DEFAULT ''").run().catch(() => {});
  await db.prepare("ALTER TABLE import_job_items ADD COLUMN status TEXT DEFAULT 'active'").run().catch(() => {});
  await db.prepare("ALTER TABLE import_job_items ADD COLUMN updated_at TEXT DEFAULT ''").run().catch(() => {});
  await db
    .prepare("CREATE INDEX IF NOT EXISTS idx_import_job_items_job_id ON import_job_items (job_id)")
    .run()
    .catch(() => {});
  importJobItemsEnsuredDbs.add(db);
}

/**
 * Batch-enriches purchase_orders rows with their line_items from purchase_order_items
 * (plus component metadata fallback for legacy single-row POs) in 1-2 queries total (zero N+1).
 */
export async function enrichPurchaseOrdersWithItems(
  appDb: AppDB,
  db: D1Database,
  poRows: Array<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
  if (poRows.length === 0) return [];
  await ensurePurchaseOrderItemsTable(db);
  const poIds = poRows.map((r) => String(r.id || "")).filter(Boolean);
  const itemsByPoId = new Map<string, Array<Record<string, unknown>>>();

  // Chunk IN(...) queries safely for large pages
  for (let i = 0; i < poIds.length; i += 80) {
    const chunk = poIds.slice(i, i + 80);
    const placeholders = chunk.map(() => "?").join(", ");
    const itemRows = await appDb.all<Record<string, unknown>>(
      `SELECT * FROM purchase_order_items WHERE purchase_order_id IN (${placeholders}) ORDER BY line_index ASC, created_at ASC`,
      chunk,
    );
    for (const item of itemRows) {
      const pid = String(item.purchase_order_id || "");
      const arr = itemsByPoId.get(pid);
      if (arr) arr.push(item);
      else itemsByPoId.set(pid, [item]);
    }
  }

  // Fallback component lookup for legacy single-row POs without purchase_order_items
  const missingCompIds = Array.from(
    new Set(
      poRows
        .filter((r) => !itemsByPoId.has(String(r.id || "")) && r.component_id)
        .map((r) => String(r.component_id)),
    ),
  );
  const compById = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < missingCompIds.length; i += 80) {
    const chunk = missingCompIds.slice(i, i + 80);
    const placeholders = chunk.map(() => "?").join(", ");
    const compRows = await appDb.all<Record<string, unknown>>(
      `SELECT id, name, category, unit, location FROM components WHERE id IN (${placeholders})`,
      chunk,
    );
    for (const c of compRows) compById.set(String(c.id), c);
  }

  return poRows.map((po) => {
    const poId = String(po.id || "");
    const storedItems = itemsByPoId.get(poId) || [];
    if (storedItems.length > 0) {
      const first = storedItems[0];
      return {
        ...po,
        component_name: po.component_name || first.component_name || "",
        component_category: po.component_category || first.component_category || "General",
        unit_cost: po.unit_cost ?? first.unit_cost ?? 0,
        line_items: storedItems,
      };
    }
    const legacyComp = po.component_id ? compById.get(String(po.component_id)) : undefined;
    const resolvedName = String(po.component_name || legacyComp?.name || "").trim();
    const resolvedCat = String(po.component_category || legacyComp?.category || "").trim();
    const qty = Number(po.quantity ?? 0);
    const total = Number(po.total_cost ?? 0);
    const resolvedUnitCost =
      po.unit_cost !== null && po.unit_cost !== undefined
        ? Number(po.unit_cost)
        : qty > 0 && total > 0
          ? Number((total / qty).toFixed(2))
          : 0;
    const legacyFallbackItem = resolvedName
      ? [
          {
            id: `${poId}_legacy_1`,
            purchase_order_id: poId,
            po_number: po.po_number,
            line_index: 1,
            component_id: po.component_id || null,
            component_name: resolvedName,
            component_category: resolvedCat || "General",
            hsn_code: "",
            quantity: qty,
            unit: String(legacyComp?.unit || "pcs"),
            unit_cost: resolvedUnitCost,
            discount: 0,
            tax_rate: 0,
            gst_amount: 0,
            total_cost: total,
            location: String(legacyComp?.location || ""),
            legacy_summary_only: !po.component_id,
          },
        ]
      : [];
    return {
      ...po,
      component_name: resolvedName || null,
      component_category: resolvedCat || null,
      unit_cost: resolvedUnitCost,
      line_items: legacyFallbackItem,
      legacy_line_items_unavailable: legacyFallbackItem.length === 0,
    };
  });
}
