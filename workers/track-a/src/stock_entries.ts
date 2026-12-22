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
          created_at TEXT NOT NULL
        )`,
      )
      .run();
    await db
      .prepare("CREATE INDEX IF NOT EXISTS idx_stock_entries_tenant_created ON stock_entries (tenant_id, created_at DESC, id DESC)")
      .run();
    stockEntriesTableEnsured.add(db);
  } catch {
    stockEntriesTableEnsured.add(db);
  }
}

export type StockEntryType = "manual" | "purchase" | "import";

export interface StockEntryInput {
  tenantId: string;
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

export function buildStockEntryInsertStmt(input: StockEntryInput): { sql: string; params: unknown[]; id: string; entryCode: string } {
  const id = `se_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const entryCode = `SE-${id.slice(3, 11).toUpperCase()}`;
  const createdAt = input.createdAt || new Date().toISOString();
  const compCode = String(input.componentCode || `COMP-${input.componentId.slice(0, 4).toUpperCase()}`);
  const locParts = splitLocationParts(input.location || "", input.cabinet, input.shelf);

  return {
    id,
    entryCode,
    sql: `INSERT INTO stock_entries (
      id, tenant_id, entry_code, component_id, component_name, component_code, component_category, component_image_url,
      entry_type, quantity_entered, previous_stock, updated_stock,
      supplier_name, purchase_order_id, purchase_reference, invoice_number, purchase_date,
      entered_by, entered_by_name, location, cabinet, shelf, remarks, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      purchased_by?: string;
      purchased_by_name?: string;
      purchased_at?: string;
      created_at?: string;
    }>(
      "SELECT id, po_number, supplier_name, component_id, component_name, component_category, quantity, purchased_by, purchased_by_name, purchased_at, created_at FROM purchase_orders WHERE tenant_id = ? ORDER BY COALESCE(purchased_at, created_at) ASC, id ASC",
      [tenantId],
    ),
    tdb.all<{ id: string }>(
      "SELECT id FROM stock_entries WHERE tenant_id = ?",
      [tenantId],
    ),
  ]);

  const existingIds = new Set(existingEntries.map((r) => r.id));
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
    entered_by, entered_by_name, location, cabinet, shelf, remarks, created_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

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
            String(po.po_number || po.id),
            String(po.po_number || ""),
            txDate,
            String(po.purchased_by || "legacy"),
            String(po.purchased_by_name || "Unavailable (Legacy)"),
            locParts.location,
            locParts.cabinet,
            locParts.shelf,
            "Historical stock purchase",
            txDate,
          ],
        });
      }
    }
  }

  // Also include any purchase_orders whose component_id is no longer in components
  for (const po of purchaseOrders) {
    const cid = String(po.component_id || "").trim();
    if (!cid || compMap.has(cid)) continue;
    const qty = Math.max(0, Number(po.quantity ?? 0));
    if (qty <= 0) continue;
    const poEntryId = `se_po_${po.id}`;
    const poEntryCode = `SE-${po.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toUpperCase()}`;
    const txDate = String(po.purchased_at || po.created_at || new Date().toISOString());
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
          String(po.po_number || po.id),
          String(po.po_number || ""),
          txDate,
          String(po.purchased_by || "legacy"),
          String(po.purchased_by_name || "Unavailable (Legacy)"),
          "",
          "",
          "",
          "Historical stock purchase (component record removed)",
          txDate,
        ],
      });
    }
  }

  if (stmts.length > 0) {
    await tdb.batch(stmts);
  }
  backfilledTenants.add(tenantId);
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
    if (search) {
      const like = `%${search}%`;
      whereParts.push(
        "(LOWER(entry_code) LIKE ? OR LOWER(component_name) LIKE ? OR LOWER(component_code) LIKE ? OR LOWER(supplier_name) LIKE ? OR LOWER(purchase_reference) LIKE ? OR LOWER(invoice_number) LIKE ? OR LOWER(entered_by_name) LIKE ?)",
      );
      sqlParams.push(like, like, like, like, like, like, like);
    }

    const whereSql = whereParts.join(" AND ");
    const [countRow, rows] = await Promise.all([
      tdb.first<{ total: number }>(`SELECT COUNT(*) AS total FROM stock_entries WHERE ${whereSql}`, sqlParams),
      tdb.all<Record<string, unknown>>(
        `SELECT * FROM stock_entries WHERE ${whereSql} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
        [...sqlParams, limit, offset],
      ),
    ]);

    const total = Number(countRow?.total ?? rows.length);
    const totalPages = Math.max(1, Math.ceil(total / limit));
    return json({
      items: rows,
      page,
      limit,
      total,
      total_pages: totalPages,
      has_more: page < totalPages,
    });
  }

  if (path.startsWith("/api/stock-entries/") && method === "GET") {
    const entryId = path.slice("/api/stock-entries/".length).trim();
    if (!entryId) throw new HttpError(400, "Stock entry ID is required.");
    const entry = await tdb.first<Record<string, unknown>>(
      "SELECT * FROM stock_entries WHERE id = ? AND tenant_id = ? LIMIT 1",
      [entryId, tenantId],
    );
    if (!entry) throw new HttpError(404, "Stock entry not found.");
    return json(entry);
  }

  return null;
}
