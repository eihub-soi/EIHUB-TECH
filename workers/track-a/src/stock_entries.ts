import { AppDB, HttpError } from "./db.ts";

export interface StockEntryItemDetail {
  id: string;
  component_id: string;
  component_name: string;
  component_code: string;
  component_category: string;
  component_image_url: string;
  quantity_entered: number;
  previous_stock: number;
  updated_stock: number;
  unit_cost: number;
  total_cost: number;
  location: string;
  cabinet: string;
  shelf: string;
  remarks: string;
}

export interface UnifiedStockEntryTransaction {
  id: string;
  entry_code: string;
  transaction_id: string;
  entry_type: "purchase" | "manual";
  reference: string;
  supplier_name: string;
  purchase_reference: string;
  invoice_number: string;
  purchase_date: string;
  total_components: number;
  total_quantity: number;
  total_cost: number;
  entered_by: string;
  entered_by_name: string;
  entered_by_role: string;
  entry_date: string;
  created_at: string;
  items: StockEntryItemDetail[];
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

interface RawPurchaseOrderRow {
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
  status?: string;
  purchased_at?: string;
  created_at?: string;
}

interface RawComponentRow {
  id: string;
  sku?: string;
  name: string;
  category?: string;
  total_stock?: number;
  available_stock?: number;
  unit_cost?: number;
  location?: string;
  cabinet?: string;
  shelf?: string;
  image_url?: string;
  created_at?: string;
  updated_at?: string;
}

interface RawAuditActorRow {
  entity_id?: string;
  actor_id?: string;
  action?: string;
  created_at?: string;
}

interface RawProfileRow {
  id: string;
  full_name?: string;
  role?: string;
}

async function buildUnifiedTransactions(appDb: AppDB): Promise<UnifiedStockEntryTransaction[]> {
  const [poRows, compRows, auditRows, profRows] = await Promise.all([
    appDb.all<RawPurchaseOrderRow>(
      "SELECT * FROM purchase_orders ORDER BY COALESCE(purchased_at, created_at) DESC, id DESC",
      [],
    ),
    appDb.all<RawComponentRow>(
      "SELECT * FROM components ORDER BY COALESCE(created_at, updated_at) DESC, id DESC",
      [],
    ),
    appDb
      .all<RawAuditActorRow>(
        "SELECT entity_id, actor_id, action, created_at FROM audit_logs WHERE action IN ('component.create', 'component.update', 'component.import') ORDER BY created_at DESC",
        [],
      )
      .catch(() => []),
    appDb
      .all<RawProfileRow>("SELECT id, full_name, role FROM profiles", [])
      .catch(() => []),
  ]);

  const compMap = new Map<string, RawComponentRow>();
  for (const c of compRows) compMap.set(String(c.id), c);

  const profMap = new Map<string, RawProfileRow>();
  for (const p of profRows) profMap.set(String(p.id), p);

  const actorByComp = new Map<string, { actor_id: string; name: string; role: string }>();
  for (const a of auditRows) {
    const cid = String(a.entity_id || "");
    if (!cid || actorByComp.has(cid)) continue;
    const prof = profMap.get(String(a.actor_id || ""));
    if (prof) {
      actorByComp.set(cid, {
        actor_id: prof.id,
        name: String(prof.full_name || "Lab Staff"),
        role: String(prof.role || "staff"),
      });
    }
  }

  const poQtyByComp = new Map<string, number>();
  const poGroups = new Map<string, RawPurchaseOrderRow[]>();
  for (const po of poRows) {
    const cid = String(po.component_id || "");
    const qty = Math.max(0, Number(po.quantity ?? 0));
    if (cid && qty > 0 && String(po.status || "").toLowerCase() !== "cancelled") {
      poQtyByComp.set(cid, (poQtyByComp.get(cid) ?? 0) + qty);
    }
    const poNum = String(po.po_number || "").trim();
    const gKey = poNum || String(po.id);
    const list = poGroups.get(gKey) ?? [];
    list.push(po);
    poGroups.set(gKey, list);
  }

  const transactions: UnifiedStockEntryTransaction[] = [];

  // 1. Purchase transactions directly from purchase_orders
  for (const [gKey, rows] of poGroups.entries()) {
    const first = rows[0];
    const poNumber = String(first.po_number || gKey);
    const txId = `po:${gKey}`;
    const entryDate = String(first.purchased_at || first.created_at || "");
    const supplier = String(first.supplier_name || "Supplier");
    const enteredBy = String(first.purchased_by || "");
    const prof = profMap.get(enteredBy);
    const enteredByName = String(first.purchased_by_name || prof?.full_name || "Staff");
    const enteredByRole = String(prof?.role || "staff");

    let totalQty = 0;
    let totalCost = 0;
    const items: StockEntryItemDetail[] = rows.map((po) => {
      const cid = String(po.component_id || "");
      const comp = compMap.get(cid);
      const qty = Math.max(0, Number(po.quantity ?? 0));
      const uCost = Number(po.unit_cost ?? comp?.unit_cost ?? 0);
      const tCost = Number(po.total_cost ?? qty * uCost);
      totalQty += qty;
      totalCost += Number.isFinite(tCost) ? tCost : 0;
      const loc = splitLocationParts(String(comp?.location || ""), comp?.cabinet, comp?.shelf);
      return {
        id: String(po.id),
        component_id: cid,
        component_name: String(po.component_name || comp?.name || "Component"),
        component_code: String(comp?.sku || (cid ? `COMP-${cid.slice(0, 4).toUpperCase()}` : "—")),
        component_category: String(po.component_category || comp?.category || "General"),
        component_image_url: String(comp?.image_url || ""),
        quantity_entered: qty,
        previous_stock: 0,
        updated_stock: Number(comp?.total_stock ?? qty),
        unit_cost: Number.isFinite(uCost) ? uCost : 0,
        total_cost: Number.isFinite(tCost) ? tCost : 0,
        location: loc.location,
        cabinet: loc.cabinet,
        shelf: loc.shelf,
        remarks: `Purchase Order (${String(po.status || "delivered")})`,
      };
    });

    transactions.push({
      id: txId,
      entry_code: poNumber,
      transaction_id: txId,
      entry_type: "purchase",
      reference: poNumber,
      supplier_name: supplier,
      purchase_reference: poNumber,
      invoice_number: poNumber,
      purchase_date: entryDate,
      total_components: items.length,
      total_quantity: totalQty,
      total_cost: totalCost,
      entered_by: enteredBy,
      entered_by_name: enteredByName,
      entered_by_role: enteredByRole,
      entry_date: entryDate,
      created_at: entryDate,
      items,
    });
  }

  // 2. Manual stock entries directly from components (+ audit_logs actor)
  for (const comp of compRows) {
    const cid = String(comp.id);
    const totalStock = Math.max(0, Number(comp.total_stock ?? 0));
    const poQty = poQtyByComp.get(cid) ?? 0;
    const manualQty = Math.max(0, totalStock - poQty);
    if (poQty > 0 && manualQty === 0) continue;

    const actor = actorByComp.get(cid);
    const txId = `manual:${cid}`;
    const compCode = String(comp.sku || `COMP-${cid.slice(0, 4).toUpperCase()}`);
    const entryCode = `MAN-${cid.replace(/^comp_/, "").slice(0, 8).toUpperCase()}`;
    const entryDate = String(comp.created_at || comp.updated_at || "");
    const loc = splitLocationParts(String(comp.location || ""), comp.cabinet, comp.shelf);
    const qty = poQty > 0 ? manualQty : totalStock;
    const uCost = Number(comp.unit_cost ?? 0);

    transactions.push({
      id: txId,
      entry_code: entryCode,
      transaction_id: txId,
      entry_type: "manual",
      reference: compCode,
      supplier_name: "",
      purchase_reference: "",
      invoice_number: "",
      purchase_date: "",
      total_components: 1,
      total_quantity: qty,
      total_cost: Number.isFinite(uCost) ? qty * uCost : 0,
      entered_by: actor?.actor_id || "",
      entered_by_name: actor?.name || "Lab Staff",
      entered_by_role: actor?.role || "staff",
      entry_date: entryDate,
      created_at: entryDate,
      items: [
        {
          id: cid,
          component_id: cid,
          component_name: String(comp.name || "Component"),
          component_code: compCode,
          component_category: String(comp.category || "General"),
          component_image_url: String(comp.image_url || ""),
          quantity_entered: qty,
          previous_stock: 0,
          updated_stock: totalStock,
          unit_cost: Number.isFinite(uCost) ? uCost : 0,
          total_cost: Number.isFinite(uCost) ? qty * uCost : 0,
          location: loc.location,
          cabinet: loc.cabinet,
          shelf: loc.shelf,
          remarks: "Manual inventory stock entry",
        },
      ],
    });
  }

  transactions.sort((a, b) => {
    const cmp = String(b.entry_date || "").localeCompare(String(a.entry_date || ""));
    if (cmp !== 0) return cmp;
    return String(b.id).localeCompare(String(a.id));
  });

  return transactions;
}

export async function handleStockEntriesRoute(opts: {
  path: string;
  method: string;
  url: URL;
  appDb: AppDB;
  db: D1Database;
  isFacultyOrAdmin: boolean;
  cors: Record<string, string>;
}): Promise<Response | null> {
  const { path, method, url, appDb, isFacultyOrAdmin, cors } = opts;
  if (path !== "/api/stock-entries" && !path.startsWith("/api/stock-entries/")) {
    return null;
  }
  if (!isFacultyOrAdmin) {
    throw new HttpError(403, "Faculty or admin privileges required.");
  }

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

    const allTx = await buildUnifiedTransactions(appDb);
    const filtered = allTx.filter((tx) => {
      if (entryType && entryType !== "all" && tx.entry_type !== entryType) {
        return false;
      }
      if (category && category !== "all") {
        const hasCat = tx.items.some((it) => it.component_category.toLowerCase() === category);
        if (!hasCat) return false;
      }
      const dateStr = String(tx.entry_date || "").slice(0, 10);
      if (fromDate && (!dateStr || dateStr < fromDate)) return false;
      if (toDate && (!dateStr || dateStr > toDate)) return false;

      if (search) {
        const hay = [
          tx.entry_code,
          tx.reference,
          tx.supplier_name,
          tx.purchase_reference,
          tx.invoice_number,
          tx.entered_by_name,
          ...tx.items.flatMap((it) => [it.component_name, it.component_code, it.component_category]),
        ]
          .map((v) => String(v || "").toLowerCase())
          .join(" ");
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const pageItems = filtered.slice(offset, offset + limit);
    return json({
      items: pageItems,
      page,
      limit,
      total,
      total_pages: totalPages,
      has_more: page < totalPages,
    });
  }

  if (path.startsWith("/api/stock-entries/") && method === "GET") {
    const rawId = decodeURIComponent(path.slice("/api/stock-entries/".length)).trim();
    if (!rawId) throw new HttpError(400, "Stock entry transaction ID is required.");
    const allTx = await buildUnifiedTransactions(appDb);
    const match = allTx.find((tx) => tx.id === rawId || tx.entry_code === rawId || tx.transaction_id === rawId);
    if (!match) {
      throw new HttpError(404, "Stock entry transaction not found.");
    }
    return json(match);
  }

  throw new HttpError(405, "Method not allowed.");
}
