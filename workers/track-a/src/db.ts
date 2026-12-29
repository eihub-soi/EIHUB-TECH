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
const ISOLATE_NONCE_CACHE_MAX = 20_000;
const seenEdgeNonces = new Map<string, number>();

export function clearIsolateEdgeNonceCache(): void {
  seenEdgeNonces.clear();
}

export async function verifyEdgeSignature(
  request: Request,
  env: {
    EDGE_SIGNING_KEY?: string;
    EDGE_SIGNING_KEY_PREV?: string;
    EDGE_REQUIRE_SIGNATURE?: string;
    ENVIRONMENT?: string;
  },
  db: D1Database,
): Promise<void> {
  const keys = [env.EDGE_SIGNING_KEY, env.EDGE_SIGNING_KEY_PREV]
    .map((k) => (k || "").trim())
    .filter(Boolean);
  const isProd = String(env.ENVIRONMENT || "").toLowerCase() === "production";
  const explicitDisable = String(env.EDGE_REQUIRE_SIGNATURE || "").toLowerCase() === "false";
  const requireSig =
    String(env.EDGE_REQUIRE_SIGNATURE || "").toLowerCase() === "true" ||
    isProd ||
    (keys.length > 0 && !explicitDisable);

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

  const nonceExpiresAt = nowSec + EDGE_MAX_SKEW_SEC + 60;
  const cachedExp = seenEdgeNonces.get(nonce);
  if (cachedExp !== undefined && cachedExp >= nowSec) {
    throw new HttpError(403, "Replayed edge request.");
  }
  if (seenEdgeNonces.size >= ISOLATE_NONCE_CACHE_MAX) {
    const oldest = seenEdgeNonces.keys().next().value;
    if (oldest !== undefined) seenEdgeNonces.delete(oldest);
  }
  seenEdgeNonces.set(nonce, nonceExpiresAt);

  let insertRes: { meta?: { changes?: number } };
  try {
    // Prune expired nonces probabilistically (~5% of requests) to halve D1 write load;
    // daily scheduled cleanup (cleanup.ts) also purges all expired nonces.
    if (Math.random() < 0.05) {
      await db
        .prepare("DELETE FROM edge_nonces WHERE expires_at < ?")
        .bind(nowSec)
        .run();
    }
    insertRes = await db
      .prepare("INSERT OR IGNORE INTO edge_nonces (nonce, host, expires_at) VALUES (?, ?, ?)")
      .bind(nonce, xHost, nonceExpiresAt)
      .run();
  } catch (err) {
    // Roll back isolate fast-reject entry if D1 write failed transiently so retries are not poisoned.
    seenEdgeNonces.delete(nonce);
    throw err;
  }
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
        description TEXT DEFAULT '',
        discount_amount REAL DEFAULT 0,
        additional_charges REAL DEFAULT 0,
        cabinet TEXT DEFAULT '',
        shelf TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    )
    .run();
  for (const colSql of [
    "ALTER TABLE purchase_order_items ADD COLUMN description TEXT DEFAULT ''",
    "ALTER TABLE purchase_order_items ADD COLUMN discount_amount REAL DEFAULT 0",
    "ALTER TABLE purchase_order_items ADD COLUMN additional_charges REAL DEFAULT 0",
    "ALTER TABLE purchase_order_items ADD COLUMN cabinet TEXT DEFAULT ''",
    "ALTER TABLE purchase_order_items ADD COLUMN shelf TEXT DEFAULT ''",
    "ALTER TABLE purchase_orders ADD COLUMN supplier_contact TEXT DEFAULT ''",
    "ALTER TABLE purchase_orders ADD COLUMN supplier_address TEXT DEFAULT ''",
    "ALTER TABLE purchase_orders ADD COLUMN supplier_gst TEXT DEFAULT ''",
    "ALTER TABLE purchase_orders ADD COLUMN invoice_number TEXT DEFAULT ''",
    "ALTER TABLE purchase_orders ADD COLUMN invoice_date TEXT DEFAULT ''",
    "ALTER TABLE purchase_orders ADD COLUMN due_date TEXT DEFAULT ''",
    "ALTER TABLE purchase_orders ADD COLUMN storage_location TEXT DEFAULT ''",
    "ALTER TABLE purchase_orders ADD COLUMN subtotal REAL",
    "ALTER TABLE purchase_orders ADD COLUMN discount REAL",
    "ALTER TABLE purchase_orders ADD COLUMN cgst REAL",
    "ALTER TABLE purchase_orders ADD COLUMN sgst REAL",
    "ALTER TABLE purchase_orders ADD COLUMN igst REAL",
    "ALTER TABLE purchase_orders ADD COLUMN cess REAL",
    "ALTER TABLE purchase_orders ADD COLUMN freight_charges REAL",
    "ALTER TABLE purchase_orders ADD COLUMN packing_charges REAL",
    "ALTER TABLE purchase_orders ADD COLUMN other_charges REAL",
    "ALTER TABLE purchase_orders ADD COLUMN round_off REAL",
  ]) {
    try {
      await db.prepare(colSql).run();
    } catch {}
  }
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
  for (const colSql of [
    "ALTER TABLE import_job_items ADD COLUMN description TEXT DEFAULT ''",
    "ALTER TABLE import_job_items ADD COLUMN location TEXT DEFAULT ''",
    "ALTER TABLE import_job_items ADD COLUMN status TEXT DEFAULT 'active'",
    "ALTER TABLE import_job_items ADD COLUMN updated_at TEXT DEFAULT ''",
  ]) {
    try {
      await db.prepare(colSql).run();
    } catch {}
  }
  await db
    .prepare("CREATE INDEX IF NOT EXISTS idx_import_job_items_job_id ON import_job_items (job_id)")
    .run()
    .catch(() => {});
  importJobItemsEnsuredDbs.add(db);
}

export async function getComponentsColumnSet(db: D1Database): Promise<Set<string>> {
  const info = await db.prepare("PRAGMA table_info(components)").all<{ name: string }>();
  return new Set((info.results ?? []).map((r) => String(r.name)));
}

export function buildComponentMetadataUpdate(
  compCols: Set<string>,
  opts: {
    compId: string;
    qtyDelta?: number;
    borrowedUnits?: number;
    name?: string | null;
    sku?: string | null;
    category?: string | null;
    description?: string | null;
    manufacturer?: string | null;
    model_number?: string | null;
    min_stock?: number | null;
    unit?: string | null;
    unit_cost?: number | null;
    location?: string | null;
    image_url?: string | null;
    updated_by?: string | null;
    nowIso: string;
  },
): { sql: string; params: unknown[] } {
  const sets: string[] = [];
  const params: unknown[] = [];
  const delta = Number(opts.qtyDelta ?? 0);
  if (delta !== 0) {
    sets.push("total_stock = total_stock + ?", "available_stock = available_stock + ?");
    params.push(delta, delta);
  }
  if (opts.name !== undefined && opts.name !== null) {
    sets.push("name = ?");
    params.push(opts.name);
  }
  if (compCols.has("sku") && opts.sku !== undefined && opts.sku !== null && opts.sku !== "") {
    sets.push("sku = ?");
    params.push(opts.sku);
  }
  if (opts.category !== undefined && opts.category !== null && opts.category !== "") {
    sets.push("category = ?");
    params.push(opts.category);
  }
  if (compCols.has("description") && opts.description !== undefined && opts.description !== null) {
    sets.push("description = ?");
    params.push(opts.description);
  }
  if (compCols.has("manufacturer") && opts.manufacturer !== undefined && opts.manufacturer !== null) {
    sets.push("manufacturer = ?");
    params.push(opts.manufacturer);
  }
  if (compCols.has("model_number") && opts.model_number !== undefined && opts.model_number !== null) {
    sets.push("model_number = ?");
    params.push(opts.model_number);
  }
  if (compCols.has("min_stock") && opts.min_stock !== undefined && opts.min_stock !== null) {
    sets.push("min_stock = ?");
    params.push(opts.min_stock);
  }
  if (compCols.has("unit") && opts.unit !== undefined && opts.unit !== null && opts.unit !== "") {
    sets.push("unit = ?");
    params.push(opts.unit);
  }
  if (compCols.has("unit_cost") && opts.unit_cost !== undefined && opts.unit_cost !== null) {
    sets.push("unit_cost = ?");
    params.push(opts.unit_cost);
  }
  if (compCols.has("location") && opts.location !== undefined && opts.location !== null && opts.location !== "") {
    sets.push("location = ?");
    params.push(opts.location);
  }
  if (compCols.has("image_url") && opts.image_url !== undefined && opts.image_url !== null && opts.image_url !== "") {
    sets.push("image_url = ?");
    params.push(opts.image_url);
  }
  if (compCols.has("updated_by") && opts.updated_by) {
    sets.push("updated_by = ?");
    params.push(opts.updated_by);
  }
  sets.push("updated_at = ?");
  params.push(opts.nowIso);

  if (delta !== 0 && opts.borrowedUnits !== undefined) {
    params.push(opts.compId, delta, opts.borrowedUnits, delta);
    return {
      sql: `UPDATE components SET ${sets.join(", ")} WHERE id = ? AND total_stock + ? >= ? AND available_stock + ? >= 0`,
      params,
    };
  }
  params.push(opts.compId);
  return {
    sql: `UPDATE components SET ${sets.join(", ")} WHERE id = ?`,
    params,
  };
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

  // Recover invoice/tax metadata from audit_logs for historical POs missing extended columns
  const auditByPoId = new Map<string, Record<string, unknown>>();
  const needAuditIds = poRows
    .filter((r) => !r.invoice_number && !r.invoice_date && r.subtotal === undefined)
    .map((r) => String(r.id || ""))
    .filter(Boolean);
  for (let i = 0; i < needAuditIds.length; i += 80) {
    const chunk = needAuditIds.slice(i, i + 80);
    const placeholders = chunk.map(() => "?").join(", ");
    const auds = await appDb
      .all<{ entity_id: string; details_json: string | null }>(
        `SELECT entity_id, details_json FROM audit_logs WHERE action = 'purchase.import.confirm' AND entity_id IN (${placeholders})`,
        chunk,
      )
      .catch(() => []);
    for (const a of auds) {
      try {
        if (a.details_json) auditByPoId.set(String(a.entity_id), JSON.parse(a.details_json) as Record<string, unknown>);
      } catch {}
    }
  }

  return poRows.map((po) => {
    const poId = String(po.id || "");
    const storedItems = itemsByPoId.get(poId) || [];
    const aud = auditByPoId.get(poId) || {};
    const mergedMeta = {
      supplier_contact: po.supplier_contact || aud.supplier_phone || aud.supplier_contact || "",
      supplier_address: po.supplier_address || aud.supplier_address || "",
      supplier_gst: po.supplier_gst || aud.supplier_gst || "",
      invoice_number: po.invoice_number || aud.invoice_number || "",
      invoice_date: po.invoice_date || aud.invoice_date || "",
      due_date: po.due_date || aud.due_date || "",
      storage_location: po.storage_location || "",
      subtotal: po.subtotal ?? aud.taxable_amount ?? null,
      discount: po.discount ?? aud.discount ?? null,
      cgst: po.cgst ?? aud.cgst ?? null,
      sgst: po.sgst ?? aud.sgst ?? null,
      igst: po.igst ?? aud.igst ?? null,
      cess: po.cess ?? aud.cess ?? null,
      freight_charges: po.freight_charges ?? aud.freight_charges ?? null,
      packing_charges: po.packing_charges ?? aud.packing_charges ?? null,
      other_charges: po.other_charges ?? aud.other_charges ?? null,
      round_off: po.round_off ?? aud.round_off ?? null,
    };
    if (storedItems.length > 0) {
      const first = storedItems[0];
      return {
        ...po,
        ...mergedMeta,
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
      ...mergedMeta,
      component_name: resolvedName || null,
      component_category: resolvedCat || null,
      unit_cost: resolvedUnitCost,
      line_items: legacyFallbackItem,
      legacy_line_items_unavailable: legacyFallbackItem.length === 0,
    };
  });
}

const taxonomyEnsuredDbs = new WeakSet<object>();

export function buildCategoryCode(name: string): string {
  const clean = String(name || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "")
    .slice(0, 4) || "GEN";
  const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 4).toUpperCase();
  return `CAT-${clean}-${suffix}`;
}

export async function ensureInventoryTaxonomyTables(db: D1Database): Promise<void> {
  if (taxonomyEnsuredDbs.has(db)) return;
  const stmts = [
    `CREATE TABLE IF NOT EXISTS inventory_categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL UNIQUE,
      code TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      created_by TEXT,
      updated_by TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS inventory_units (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL UNIQUE,
      symbol TEXT NOT NULL UNIQUE,
      normalized_symbol TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      created_by TEXT,
      updated_by TEXT
    )`,
    "CREATE INDEX IF NOT EXISTS idx_inv_categories_active ON inventory_categories(is_active, name)",
    "CREATE INDEX IF NOT EXISTS idx_inv_units_active ON inventory_units(is_active, name)",
  ];
  for (const sql of stmts) {
    await db.prepare(sql).run();
  }

  const nowIso = new Date().toISOString();
  const catCountRow = await db.prepare("SELECT COUNT(*) AS cnt FROM inventory_categories").first<{ cnt?: number }>().catch(() => null);
  if (Number(catCountRow?.cnt ?? 0) === 0) {
    const initialCats: Array<{ name: string; code: string; desc: string }> = [
      { name: "Microcontrollers", code: "CAT-MIC-0001", desc: "MCU boards and programmable controllers" },
      { name: "Sensors", code: "CAT-SEN-0002", desc: "Environmental, motion, and biometric sensors" },
      { name: "Power", code: "CAT-PWR-0003", desc: "Batteries, adapters, and voltage regulators" },
      { name: "Passive Components", code: "CAT-PAS-0004", desc: "Resistors, capacitors, inductors, and diodes" },
      { name: "Communication Modules", code: "CAT-COM-0005", desc: "Wi-Fi, Bluetooth, LoRa, RF, and GSM modules" },
      { name: "Development Boards", code: "CAT-DEV-0006", desc: "SBCs and prototyping boards" },
      { name: "Connectors", code: "CAT-CON-0007", desc: "Headers, jumpers, cables, and terminals" },
      { name: "General", code: "CAT-GEN-0008", desc: "General laboratory hardware and accessories" },
    ];
    const seenNorm = new Set<string>();
    const seedStmts: D1PreparedStatement[] = [];
    for (const c of initialCats) {
      const norm = c.name.toLowerCase();
      seenNorm.add(norm);
      seedStmts.push(
        db
          .prepare("INSERT OR IGNORE INTO inventory_categories (id, name, normalized_name, code, description, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)")
          .bind(`cat_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`, c.name, norm, c.code, c.desc, nowIso, nowIso),
      );
    }
    const compCats = await db
      .prepare("SELECT DISTINCT category FROM components WHERE TRIM(COALESCE(category, '')) != ''")
      .all<{ category?: string }>()
      .catch(() => ({ results: [] as Array<{ category?: string }> }));
    for (const row of compCats.results || []) {
      const clean = String(row.category || "").trim().slice(0, 80);
      if (!clean) continue;
      const norm = clean.toLowerCase();
      if (seenNorm.has(norm)) continue;
      seenNorm.add(norm);
      seedStmts.push(
        db
          .prepare("INSERT OR IGNORE INTO inventory_categories (id, name, normalized_name, code, description, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, '', 1, ?, ?)")
          .bind(`cat_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`, clean, norm, buildCategoryCode(clean), nowIso, nowIso),
      );
    }
    if (seedStmts.length > 0) await db.batch(seedStmts);
  }

  const unitCountRow = await db.prepare("SELECT COUNT(*) AS cnt FROM inventory_units").first<{ cnt?: number }>().catch(() => null);
  if (Number(unitCountRow?.cnt ?? 0) === 0) {
    const initialUnits: Array<{ name: string; symbol: string; desc: string }> = [
      { name: "Pieces", symbol: "pcs", desc: "Individual countable units" },
      { name: "Sets", symbol: "set", desc: "Matched multi-part kits or sets" },
      { name: "Boxes", symbol: "box", desc: "Boxed component assortments" },
      { name: "Meters", symbol: "m", desc: "Length in meters" },
      { name: "Centimeters", symbol: "cm", desc: "Length in centimeters" },
      { name: "Kilograms", symbol: "kg", desc: "Weight in kilograms" },
      { name: "Grams", symbol: "g", desc: "Weight in grams" },
      { name: "Litres", symbol: "L", desc: "Volume in litres" },
      { name: "Rolls", symbol: "roll", desc: "Spools, tape, or wire rolls" },
      { name: "Packs", symbol: "pack", desc: "Packaged bundles" },
    ];
    const seedUnits: D1PreparedStatement[] = initialUnits.map((u) =>
      db
        .prepare("INSERT OR IGNORE INTO inventory_units (id, name, normalized_name, symbol, normalized_symbol, description, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)")
        .bind(`unit_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`, u.name, u.name.toLowerCase(), u.symbol, u.symbol.toLowerCase(), u.desc, nowIso, nowIso),
    );
    if (seedUnits.length > 0) await db.batch(seedUnits);
  }

  taxonomyEnsuredDbs.add(db);
}
