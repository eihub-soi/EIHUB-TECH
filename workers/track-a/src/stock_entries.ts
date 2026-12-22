import { HttpError, TenantScopedDB } from "./tenant.ts";

const stockEntriesTableEnsured = new WeakSet<object>();

export async function ensureStockEntriesTable(db: D1Database): Promise<void> {
  if (!db || stockEntriesTableEnsured.has(db)) return;
  try {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS stock_entries (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          entry_code TEXT NOT NULL,
          component_id TEXT NOT NULL,
          component_name TEXT NOT NULL,
          component_code TEXT NOT NULL DEFAULT '',
          component_category TEXT NOT NULL DEFAULT '',
          component_image_url TEXT NOT NULL DEFAULT '',
          entry_type TEXT NOT NULL,
          quantity_entered INTEGER NOT NULL,
          previous_stock INTEGER NOT NULL,
          updated_stock INTEGER NOT NULL,
          supplier_name TEXT NOT NULL DEFAULT '',
          purchase_order_id TEXT NOT NULL DEFAULT '',
          purchase_reference TEXT NOT NULL DEFAULT '',
          invoice_number TEXT NOT NULL DEFAULT '',
          purchase_date TEXT NOT NULL DEFAULT '',
          entered_by TEXT NOT NULL,
          entered_by_name TEXT NOT NULL DEFAULT '',
          location TEXT NOT NULL DEFAULT '',
          cabinet TEXT NOT NULL DEFAULT '',
          shelf TEXT NOT NULL DEFAULT '',
          remarks TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          transaction_id TEXT NOT NULL DEFAULT '',
          entered_by_role TEXT NOT NULL DEFAULT '',
          import_filename TEXT NOT NULL DEFAULT '',
          unit_cost REAL NOT NULL DEFAULT 0,
          total_cost REAL NOT NULL DEFAULT 0,
          item_status TEXT NOT NULL DEFAULT ''
        )`,
      )
      .run();

    const info = await db.prepare("PRAGMA table_info(stock_entries)").all<{ name?: string }>();
    const existingCols = new Set((info.results || []).map((c) => String(c.name || "").toLowerCase()));
    const extraCols: Array<[string, string]> = [
      ["transaction_id", "TEXT NOT NULL DEFAULT ''"],
      ["entered_by_role", "TEXT NOT NULL DEFAULT ''"],
      ["import_filename", "TEXT NOT NULL DEFAULT ''"],
      ["unit_cost", "REAL NOT NULL DEFAULT 0"],
      ["total_cost", "REAL NOT NULL DEFAULT 0"],
      ["item_status", "TEXT NOT NULL DEFAULT ''"],
    ];
    for (const [col, def] of extraCols) {
      if (!existingCols.has(col)) {
        await db.prepare(`ALTER TABLE stock_entries ADD COLUMN ${col} ${def}`).run();
      }
    }

    await db
      .prepare("CREATE INDEX IF NOT EXISTS idx_stock_entries_tenant_created ON stock_entries (tenant_id, created_at DESC, id DESC)")
      .run();
    await db
      .prepare("CREATE INDEX IF NOT EXISTS idx_stock_entries_tenant_tx ON stock_entries (tenant_id, transaction_id, created_at DESC)")
      .run();
    stockEntriesTableEnsured.add(db);
  } catch {
    stockEntriesTableEnsured.add(db);
  }
}

export type StockEntryType = "manual" | "purchase" | "import";

export interface StockEntryInput {
  tenantId: string;
  transactionId?: string;
  componentId: string;
  componentName: string;
  componentCode?: string;
  componentCategory?: string;
  componentImageUrl?: string;
  entryType: StockEntryType;
  quantityEntered: number;
  previousStock: number;
  updatedStock: number;
  supplierName?: string;
  purchaseOrderId?: string;
  purchaseReference?: string;
  invoiceNumber?: string;
  purchaseDate?: string;
  enteredBy: string;
  enteredByName?: string;
  enteredByRole?: string;
  importFilename?: string;
  unitCost?: number;
  totalCost?: number;
  itemStatus?: string;
  location?: string;
  cabinet?: string;
  shelf?: string;
  remarks?: string;
  createdAt?: string;
}

function splitLocationParts(location: string, cabinet?: string, shelf?: string): { location: string; cabinet: string; shelf: string } {
  const loc = String(location || "").trim();
  const parts = loc.split(",");
  const resolvedCabinet = String(cabinet || (loc.includes(",") ? parts[0].trim() : loc) || "").trim();
  const resolvedShelf = String(shelf || (loc.includes(",") ? parts.slice(1).join(",").trim() : "") || "").trim();
  return {
    location: loc || [resolvedCabinet, resolvedShelf].filter(Boolean).join(", "),
    cabinet: resolvedCabinet,
    shelf: resolvedShelf,
  };
}

export function buildStockEntryInsertStmt(input: StockEntryInput): { sql: string; params: unknown[]; id: string; entryCode: string; transactionId: string } {
  const id = `se_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const entryCode = `SE-${id.slice(3, 11).toUpperCase()}`;
  const createdAt = input.createdAt || new Date().toISOString();
  const compCode = String(input.componentCode || `COMP-${input.componentId.slice(0, 4).toUpperCase()}`);
  const locParts = splitLocationParts(input.location || "", input.cabinet, input.shelf);
  const transactionId =
    String(input.transactionId || "").trim() ||
    (input.entryType === "purchase" && input.purchaseReference
      ? `po:${input.purchaseReference}`
      : `${input.entryType}:${id}`);

  return {
    id,
    entryCode,
    transactionId,
    sql: `INSERT INTO stock_entries (
      id, tenant_id, entry_code, component_id, component_name, component_code, component_category, component_image_url,
      entry_type, quantity_entered, previous_stock, updated_stock,
      supplier_name, purchase_order_id, purchase_reference, invoice_number, purchase_date,
      entered_by, entered_by_name, location, cabinet, shelf, remarks, created_at,
      transaction_id, entered_by_role, import_filename, unit_cost, total_cost, item_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      id,
      input.tenantId,
      entryCode,
      input.componentId,
      input.componentName,
      compCode,
      String(input.componentCategory || "General"),
      String(input.componentImageUrl || ""),
      input.entryType,
      Number(input.quantityEntered),
      Number(input.previousStock),
      Number(input.updatedStock),
      String(input.supplierName || ""),
      String(input.purchaseOrderId || ""),
      String(input.purchaseReference || ""),
      String(input.invoiceNumber || ""),
      String(input.purchaseDate || ""),
      input.enteredBy,
      String(input.enteredByName || ""),
      locParts.location,
      locParts.cabinet,
      locParts.shelf,
      String(input.remarks || ""),
      createdAt,
      transactionId,
      String(input.enteredByRole || ""),
      String(input.importFilename || ""),
      Number(input.unitCost ?? 0),
      Number(input.totalCost ?? 0),
      String(input.itemStatus || ""),
    ],
  };
}

const backfilledTenants = new Set<string>();

export async function backfillHistoricalStockEntries(
  tdb: TenantScopedDB,
  db: D1Database,
  tenantId: string,
): Promise<void> {
  if (backfilledTenants.has(tenantId)) return;
  await ensureStockEntriesTable(db);

  const [components, purchaseOrders, existingEntries] = await Promise.all([
    tdb.all<{
      id: string;
      name: string;
      category?: string;
      total_stock?: number;
      location?: string;
      image_url?: string;
      sku?: string;
      created_at?: string;
    }>(
      "SELECT id, name, category, total_stock, location, image_url, created_at FROM components WHERE tenant_id = ? ORDER BY created_at ASC, id ASC",
      [tenantId],
    ),
    tdb.all<{
      id: string;
      po_number?: string;
      supplier_name?: string;
      component_id?: string;
      component_name?: string;
      component_category?: string;
      quantity?: number;
      unit_cost?: number;
      total_cost?: number;
      purchased_by?: string;
      purchased_by_name?: string;
      purchased_at?: string;
      created_at?: string;
    }>(
      "SELECT id, po_number, supplier_name, component_id, component_name, component_category, quantity, unit_cost, total_cost, purchased_by, purchased_by_name, purchased_at, created_at FROM purchase_orders WHERE tenant_id = ? ORDER BY COALESCE(purchased_at, created_at) ASC, id ASC",
      [tenantId],
    ),
    tdb.all<{ id: string; transaction_id?: string; entry_type?: string; purchase_reference?: string }>(
      "SELECT id, transaction_id, entry_type, purchase_reference FROM stock_entries WHERE tenant_id = ?",
      [tenantId],
    ),
  ]);

  const existingIds = new Set(existingEntries.map((r) => r.id));
  const fixTxStmts: Array<{ sql: string; params: unknown[] }> = [];
  for (const r of existingEntries) {
    if (!r.transaction_id) {
      const txId =
        r.entry_type === "purchase" && r.purchase_reference
          ? `po:${r.purchase_reference}`
          : `${r.entry_type || "manual"}:${r.id}`;
      fixTxStmts.push({
        sql: "UPDATE stock_entries SET transaction_id = ? WHERE id = ? AND tenant_id = ?",
        params: [txId, r.id, tenantId],
      });
    }
  }
  if (fixTxStmts.length > 0) {
    await tdb.batch(fixTxStmts);
  }

  const compMap = new Map(components.map((c) => [c.id, c]));
  const posByComp = new Map<string, typeof purchaseOrders>();
  for (const po of purchaseOrders) {
    const cid = String(po.component_id || "").trim();
    if (!cid) continue;
    const list = posByComp.get(cid) || [];
    list.push(po);
    posByComp.set(cid, list);
  }

  const stmts: Array<{ sql: string; params: unknown[] }> = [];
  const insertSql = `INSERT INTO stock_entries (
    id, tenant_id, entry_code, component_id, component_name, component_code, component_category, component_image_url,
    entry_type, quantity_entered, previous_stock, updated_stock,
    supplier_name, purchase_order_id, purchase_reference, invoice_number, purchase_date,
    entered_by, entered_by_name, location, cabinet, shelf, remarks, created_at,
    transaction_id, entered_by_role, import_filename, unit_cost, total_cost, item_status
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

  for (const comp of components) {
    const compPos = posByComp.get(comp.id) || [];
    const sumPoQty = compPos.reduce((acc, po) => acc + Math.max(0, Number(po.quantity ?? 0)), 0);
    const totalStock = Math.max(0, Number(comp.total_stock ?? 0));
    const initialQty = Math.max(0, totalStock - sumPoQty);
    const locParts = splitLocationParts(String(comp.location || ""));
    const compCode = String(comp.sku || `COMP-${comp.id.slice(0, 4).toUpperCase()}`);

    if (initialQty > 0) {
      const initId = `se_init_${comp.id}`;
      const initCode = `SE-${comp.id.slice(0, 8).toUpperCase()}`;
      if (!existingIds.has(initId)) {
        existingIds.add(initId);
        stmts.push({
          sql: insertSql,
          params: [
            initId,
            tenantId,
            initCode,
            comp.id,
            comp.name,
            compCode,
            String(comp.category || "General"),
            String(comp.image_url || ""),
            "manual",
            initialQty,
            0,
            initialQty,
            "",
            "",
            "",
            "",
            "",
            "legacy",
            "Legacy / Initial Inventory",
            locParts.location,
            locParts.cabinet,
            locParts.shelf,
            "Legacy initial inventory record (original entry user/details unavailable)",
            String(comp.created_at || new Date().toISOString()),
            `manual:${initId}`,
            "legacy",
            "",
            0,
            0,
            "created",
          ],
        });
      }
    }

    let runningStock = initialQty;
    for (const po of compPos) {
      const qty = Math.max(0, Number(po.quantity ?? 0));
      if (qty <= 0) continue;
      const prev = runningStock;
      const next = prev + qty;
      runningStock = next;
      const poEntryId = `se_po_${po.id}`;
      const poEntryCode = `SE-${po.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toUpperCase()}`;
      const txDate = String(po.purchased_at || po.created_at || comp.created_at || new Date().toISOString());
      const poRef = String(po.po_number || po.id);
      if (!existingIds.has(poEntryId)) {
        existingIds.add(poEntryId);
        stmts.push({
          sql: insertSql,
          params: [
            poEntryId,
            tenantId,
            poEntryCode,
            comp.id,
            String(po.component_name || comp.name),
            compCode,
            String(po.component_category || comp.category || "General"),
            String(comp.image_url || ""),
            "purchase",
            qty,
            prev,
            next,
            String(po.supplier_name || "Unavailable (Legacy)"),
            po.id,
            poRef,
            String(po.po_number || ""),
            txDate,
            String(po.purchased_by || "legacy"),
            String(po.purchased_by_name || "Unavailable (Legacy)"),
            locParts.location,
            locParts.cabinet,
            locParts.shelf,
            "Historical stock purchase",
            txDate,
            `po:${poRef}`,
            "",
            "",
            Number(po.unit_cost ?? 0),
            Number(po.total_cost ?? 0),
            "",
          ],
        });
      }
    }
  }

  for (const po of purchaseOrders) {
    const cid = String(po.component_id || "").trim();
    if (!cid || compMap.has(cid)) continue;
    const qty = Math.max(0, Number(po.quantity ?? 0));
    if (qty <= 0) continue;
    const poEntryId = `se_po_${po.id}`;
    const poEntryCode = `SE-${po.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toUpperCase()}`;
    const txDate = String(po.purchased_at || po.created_at || new Date().toISOString());
    const poRef = String(po.po_number || po.id);
    if (!existingIds.has(poEntryId)) {
      existingIds.add(poEntryId);
      stmts.push({
        sql: insertSql,
        params: [
          poEntryId,
          tenantId,
          poEntryCode,
          cid,
          String(po.component_name || "Deleted Component"),
          `COMP-${cid.slice(0, 4).toUpperCase()}`,
          String(po.component_category || "General"),
          "",
          "purchase",
          qty,
          0,
          qty,
          String(po.supplier_name || "Unavailable (Legacy)"),
          po.id,
          poRef,
          String(po.po_number || ""),
          txDate,
          String(po.purchased_by || "legacy"),
          String(po.purchased_by_name || "Unavailable (Legacy)"),
          "",
          "",
          "",
          "Historical stock purchase (component record removed)",
          txDate,
          `po:${poRef}`,
          "",
          "",
          Number(po.unit_cost ?? 0),
          Number(po.total_cost ?? 0),
          "",
        ],
      });
    }
  }

  if (stmts.length > 0) {
    await tdb.batch(stmts);
  }
  backfilledTenants.add(tenantId);
}

interface RawStockEntryRow {
  id: string;
  tenant_id: string;
  entry_code: string;
  component_id: string;
  component_name: string;
  component_code: string;
  component_category: string;
  component_image_url: string;
  entry_type: string;
  quantity_entered: number;
  previous_stock: number;
  updated_stock: number;
  supplier_name: string;
  purchase_order_id: string;
  purchase_reference: string;
  invoice_number: string;
  purchase_date: string;
  entered_by: string;
  entered_by_name: string;
  location: string;
  cabinet: string;
  shelf: string;
  remarks: string;
  created_at: string;
  transaction_id?: string;
  entered_by_role?: string;
  import_filename?: string;
  unit_cost?: number;
  total_cost?: number;
  item_status?: string;
}

function buildGroupedTransaction(groupId: string, rows: RawStockEntryRow[]) {
  const first = rows[0];
  const totalQuantity = rows.reduce((sum, r) => sum + Number(r.quantity_entered ?? 0), 0);
  const totalAmount = rows.reduce((sum, r) => sum + Number(r.total_cost ?? 0), 0);
  const latestCreatedAt = rows.reduce(
    (max, r) => (String(r.created_at || "") > max ? String(r.created_at || "") : max),
    String(first.created_at || ""),
  );
  const entryType = String(first.entry_type || "manual").toLowerCase();
  const reference =
    entryType === "purchase"
      ? String(first.purchase_reference || first.invoice_number || first.purchase_order_id || groupId)
      : entryType === "import"
        ? String(groupId)
        : String(first.purchase_reference || groupId);

  const shortHash = groupId.replace(/^(po:|manual:|import:)/, "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toUpperCase();
  const entryCode =
    rows.length === 1 && first.entry_code
      ? first.entry_code
      : `SE-${shortHash || first.entry_code.replace(/^SE-/, "")}`;

  return {
    id: groupId,
    entry_code: entryCode,
    entry_type: entryType,
    reference,
    total_components: rows.length,
    total_quantity: totalQuantity,
    total_amount: totalAmount,
    entered_by: first.entered_by,
    entered_by_name: first.entered_by_name || first.entered_by,
    entered_by_role: first.entered_by_role || "",
    supplier_name: first.supplier_name || "",
    purchase_reference: first.purchase_reference || "",
    invoice_number: first.invoice_number || "",
    purchase_date: first.purchase_date || "",
    import_filename: first.import_filename || "",
    remarks: first.remarks || "",
    created_at: latestCreatedAt,
    items: rows.map((r) => ({
      id: r.id,
      entry_code: r.entry_code,
      component_id: r.component_id,
      component_name: r.component_name,
      component_code: r.component_code,
      component_category: r.component_category,
      component_image_url: r.component_image_url,
      quantity_entered: Number(r.quantity_entered ?? 0),
      previous_stock: Number(r.previous_stock ?? 0),
      updated_stock: Number(r.updated_stock ?? 0),
      location: r.location || "",
      cabinet: r.cabinet || "",
      shelf: r.shelf || "",
      unit_cost: Number(r.unit_cost ?? 0),
      total_cost: Number(r.total_cost ?? 0),
      item_status: r.item_status || "",
      remarks: r.remarks || "",
      created_at: r.created_at,
    })),
  };
}

export async function handleStockEntriesRoute(params: {
  path: string;
  method: string;
  url: URL;
  tdb: TenantScopedDB;
  db: D1Database;
  tenantId: string;
  isFacultyOrAdmin: boolean;
  cors: Record<string, string>;
}): Promise<Response | null> {
  const { path, method, url, tdb, db, tenantId, isFacultyOrAdmin, cors } = params;
  if (path !== "/api/stock-entries" && !path.startsWith("/api/stock-entries/")) {
    return null;
  }
  if (!isFacultyOrAdmin) {
    throw new HttpError(403, "Faculty or admin privileges required.");
  }
  await ensureStockEntriesTable(db);
  await backfillHistoricalStockEntries(tdb, db, tenantId);

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json", ...cors },
    });

  if (path === "/api/stock-entries" && method === "GET") {
    const search = (url.searchParams.get("search") || "").trim().toLowerCase();
    const entryType = (url.searchParams.get("entry_type") || "").trim().toLowerCase();
    const category = (url.searchParams.get("category") || "").trim().toLowerCase();
    const fromDate = (url.searchParams.get("from_date") || "").trim();
    const toDate = (url.searchParams.get("to_date") || "").trim();
    const pageParam = Number(url.searchParams.get("page") || "1");
    const rawLimit = Number(url.searchParams.get("limit") || "10");
    const page = Number.isInteger(pageParam) && pageParam >= 1 ? pageParam : 1;
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100 ? rawLimit : 10;
    const offset = (page - 1) * limit;

    const whereParts = ["tenant_id = ?"];
    const sqlParams: unknown[] = [tenantId];

    if (entryType && entryType !== "all") {
      whereParts.push("LOWER(entry_type) = ?");
      sqlParams.push(entryType);
    }
    if (category && category !== "all") {
      whereParts.push("LOWER(component_category) = ?");
      sqlParams.push(category);
    }
    if (fromDate) {
      whereParts.push("SUBSTR(created_at, 1, 10) >= ?");
      sqlParams.push(fromDate);
    }
    if (toDate) {
      whereParts.push("SUBSTR(created_at, 1, 10) <= ?");
      sqlParams.push(toDate);
    }
    const whereSql = whereParts.join(" AND ");
    const matchingRows = await tdb.all<RawStockEntryRow>(
      `SELECT * FROM stock_entries WHERE ${whereSql} ORDER BY created_at DESC, id DESC`,
      sqlParams,
    );

    const matchingGroupOrder: string[] = [];
    const seenGroups = new Set<string>();
    for (const r of matchingRows) {
      if (search) {
        const hay = [
          r.entry_code,
          r.transaction_id,
          r.component_name,
          r.component_code,
          r.supplier_name,
          r.purchase_reference,
          r.invoice_number,
          r.entered_by_name,
        ]
          .map((v) => String(v || "").toLowerCase())
          .join(" ");
        if (!hay.includes(search)) continue;
      }
      const gid = String(r.transaction_id || r.id);
      if (!seenGroups.has(gid)) {
        seenGroups.add(gid);
        matchingGroupOrder.push(gid);
      }
    }

    const total = matchingGroupOrder.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const pageGroupIds = matchingGroupOrder.slice(offset, offset + limit);

    if (pageGroupIds.length === 0) {
      return json({
        items: [],
        page,
        limit,
        total,
        total_pages: totalPages,
        has_more: false,
      });
    }

    const ph = pageGroupIds.map(() => "?").join(", ");
    const allRows = await tdb.all<RawStockEntryRow>(
      `SELECT * FROM stock_entries
       WHERE tenant_id = ? AND transaction_id IN (${ph})
       ORDER BY created_at ASC, id ASC`,
      [tenantId, ...pageGroupIds],
    );

    const rowsByGroup = new Map<string, RawStockEntryRow[]>();
    for (const r of allRows) {
      const gid = String(r.transaction_id || r.id);
      const list = rowsByGroup.get(gid) || [];
      list.push(r);
      rowsByGroup.set(gid, list);
    }

    const items = pageGroupIds
      .map((gid) => {
        const groupRows = rowsByGroup.get(gid);
        return groupRows && groupRows.length > 0 ? buildGroupedTransaction(gid, groupRows) : null;
      })
      .filter(Boolean);

    return json({
      items,
      page,
      limit,
      total,
      total_pages: totalPages,
      has_more: page < totalPages,
    });
  }

  if (path.startsWith("/api/stock-entries/") && method === "GET") {
    const rawId = path.slice("/api/stock-entries/".length).trim();
    let targetId = rawId;
    try {
      targetId = decodeURIComponent(rawId);
    } catch {
      targetId = rawId;
    }
    if (!targetId) throw new HttpError(400, "Stock entry ID is required.");

    let rows = await tdb.all<RawStockEntryRow>(
      "SELECT * FROM stock_entries WHERE tenant_id = ? AND transaction_id = ? ORDER BY created_at ASC, id ASC",
      [tenantId, targetId],
    );
    if (rows.length === 0) {
      rows = await tdb.all<RawStockEntryRow>(
        "SELECT * FROM stock_entries WHERE tenant_id = ? AND id = ? ORDER BY created_at ASC, id ASC",
        [tenantId, targetId],
      );
    }
    if (rows.length === 0) throw new HttpError(404, "Stock entry not found.");
    const gid = String(rows[0].transaction_id || rows[0].id);
    return json(buildGroupedTransaction(gid, rows));
  }

  return null;
}
