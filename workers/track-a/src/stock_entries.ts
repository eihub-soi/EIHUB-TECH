import { AppDB, HttpError } from "./db.ts";

export interface StockEntryItemDetail {
  id: string;
  component_id: string;
  component_name: string;
  component_code: string;
  component_category: string;
  component_image_url: string;
  hsn_code?: string;
  unit?: string;
  quantity_entered: number;
  previous_stock: number;
  updated_stock: number;
  unit_cost: number | null;
  total_cost: number | null;
  location: string;
  cabinet: string;
  shelf: string;
  item_status?: string;
  remarks: string;
}

export interface UnifiedStockEntryTransaction {
  id: string;
  entry_code: string;
  transaction_id: string;
  entry_type: "purchase" | "manual" | "import";
  reference: string;
  supplier_name: string;
  purchase_reference: string;
  invoice_number: string;
  purchase_date: string;
  import_job_id?: string;
  import_filename?: string;
  total_rows?: number;
  imported_count?: number;
  updated_count?: number;
  skipped_count?: number;
  legacy_details_unavailable?: boolean;
  total_components: number;
  total_quantity: number;
  total_amount: number;
  total_cost: number;
  entered_by: string;
  entered_by_name: string;
  entered_by_role: string;
  entry_date: string;
  created_at: string;
  remarks?: string;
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
  invoice_number?: string;
  invoice_ref?: string;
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

interface RawPurchaseOrderItemRow {
  id: string;
  purchase_order_id: string;
  po_number?: string;
  line_index?: number;
  component_id?: string;
  component_name: string;
  component_category?: string;
  hsn_code?: string;
  quantity: number;
  unit?: string;
  unit_cost: number;
  total_cost: number;
  location?: string;
  cabinet?: string;
  shelf?: string;
}

interface RawImportJobRow {
  id: string;
  actor_id?: string;
  status?: string;
  total_rows?: number;
  imported_count?: number;
  updated_count?: number;
  skipped_count?: number;
  stock_units_added?: number;
  created_at?: string;
  updated_at?: string;
}

interface RawImportJobItemRow {
  id: string;
  job_id: string;
  row_number?: number;
  component_id?: string;
  component_name: string;
  category?: string;
  hsn_code?: string;
  quantity_added: number;
  unit?: string;
  unit_cost?: number | null;
  previous_stock?: number;
  new_stock?: number;
  source_ref?: string;
  action_type?: string;
  location?: string;
  status?: string;
}

interface RawComponentRow {
  id: string;
  sku?: string;
  name: string;
  category?: string;
  hsn_code?: string;
  unit?: string;
  total_stock?: number;
  available_stock?: number;
  unit_cost?: number | null;
  location?: string;
  cabinet?: string;
  shelf?: string;
  image_url?: string;
  created_at?: string;
  updated_at?: string;
}

interface RawAuditActorRow {
  id?: string;
  entity_id?: string;
  actor_id?: string;
  action?: string;
  details_json?: string | null;
  created_at?: string;
}

interface RawProfileRow {
  id: string;
  full_name?: string;
  role?: string;
}

async function buildUnifiedTransactions(appDb: AppDB): Promise<UnifiedStockEntryTransaction[]> {
  const [poRows, poItemRows, compRows, importJobs, importJobItems, auditRows, profRows] = await Promise.all([
    appDb.all<RawPurchaseOrderRow>(
      "SELECT * FROM purchase_orders ORDER BY COALESCE(purchased_at, created_at) DESC, id DESC",
      [],
    ),
    appDb
      .all<RawPurchaseOrderItemRow>(
        "SELECT * FROM purchase_order_items ORDER BY line_index ASC, created_at ASC",
        [],
      )
      .catch(() => []),
    appDb.all<RawComponentRow>(
      "SELECT * FROM components ORDER BY COALESCE(created_at, updated_at) DESC, id DESC",
      [],
    ),
    appDb
      .all<RawImportJobRow>(
        "SELECT * FROM import_jobs WHERE status IN ('completed', 'archived') AND id NOT LIKE 'pojob_%' AND COALESCE(idempotency_key, '') NOT LIKE 'po_key_%' ORDER BY created_at DESC",
        [],
      )
      .catch(() => []),
    appDb
      .all<RawImportJobItemRow>(
        "SELECT * FROM import_job_items WHERE COALESCE(status, 'active') != 'deleted' ORDER BY row_number ASC, created_at ASC",
        [],
      )
      .catch(() => []),
    appDb
      .all<RawAuditActorRow>(
        "SELECT id, entity_id, actor_id, action, details_json, created_at FROM audit_logs WHERE action IN ('component.create', 'component.update', 'component.import', 'component.import.commit', 'purchase.import.confirm') ORDER BY created_at DESC",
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
  const importAuditByJobId = new Map<string, { filename?: string; actor_name?: string; details?: Record<string, unknown> }>();
  const deletedImportJobIds = new Set<string>();
  for (const a of auditRows) {
    if (a.action === "component.import.commit" && a.details_json) {
      try {
        const parsed = JSON.parse(a.details_json) as Record<string, unknown>;
        const jid = String(parsed.job_id || "");
        if (jid && String(parsed.status || "").toLowerCase() === "deleted") {
          deletedImportJobIds.add(jid);
        }
        if (jid && !importAuditByJobId.has(jid)) {
          importAuditByJobId.set(jid, {
            filename: String(parsed.filename || ""),
            actor_name: String(parsed.actor_name || ""),
            details: parsed,
          });
        }
      } catch {}
    }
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

  // Index purchase_order_items by purchase_order_id
  const poItemsByPoId = new Map<string, RawPurchaseOrderItemRow[]>();
  for (const poi of poItemRows) {
    const pid = String(poi.purchase_order_id || "");
    if (!pid) continue;
    const arr = poItemsByPoId.get(pid);
    if (arr) arr.push(poi);
    else poItemsByPoId.set(pid, [poi]);
  }

  // Index import_job_items by job_id and track imported quantities per component
  const importItemsByJobId = new Map<string, RawImportJobItemRow[]>();
  const accountedQtyByComp = new Map<string, number>();
  for (const iji of importJobItems) {
    const jid = String(iji.job_id || "");
    if (jid) {
      const arr = importItemsByJobId.get(jid);
      if (arr) arr.push(iji);
      else importItemsByJobId.set(jid, [iji]);
    }
    const cid = String(iji.component_id || "");
    const qty = Math.max(0, Number(iji.quantity_added ?? 0));
    if (cid && qty > 0) {
      accountedQtyByComp.set(cid, (accountedQtyByComp.get(cid) ?? 0) + qty);
    }
  }

  const poGroups = new Map<string, RawPurchaseOrderRow[]>();
  for (const po of poRows) {
    const poItemsForRow = poItemsByPoId.get(String(po.id)) || [];
    if (String(po.status || "").toLowerCase() !== "cancelled") {
      if (poItemsForRow.length > 0) {
        for (const poi of poItemsForRow) {
          const cid = String(poi.component_id || "");
          const qty = Math.max(0, Number(poi.quantity ?? 0));
          if (cid && qty > 0) {
            accountedQtyByComp.set(cid, (accountedQtyByComp.get(cid) ?? 0) + qty);
          }
        }
      } else {
        const cid = String(po.component_id || "");
        const qty = Math.max(0, Number(po.quantity ?? 0));
        if (cid && qty > 0) {
          accountedQtyByComp.set(cid, (accountedQtyByComp.get(cid) ?? 0) + qty);
        }
      }
    }
    const poNum = String(po.po_number || "").trim();
    const gKey = poNum || String(po.id);
    const list = poGroups.get(gKey) ?? [];
    list.push(po);
    poGroups.set(gKey, list);
  }

  const transactions: UnifiedStockEntryTransaction[] = [];

  // 1. Purchase transactions from purchase_orders + purchase_order_items
  for (const [gKey, rows] of poGroups.entries()) {
    const first = rows[0];
    const poNumber = String(first.po_number || gKey);
    const txId = `po:${gKey}`;
    const entryDate = String(first.purchased_at || first.created_at || "");
    const supplier = String(first.supplier_name || "Supplier");
    const invoiceNum = String(first.invoice_number || first.invoice_ref || poNumber);
    const enteredBy = String(first.purchased_by || "");
    const prof = profMap.get(enteredBy);
    const enteredByName = String(first.purchased_by_name || prof?.full_name || "Staff");
    const enteredByRole = String(prof?.role || "staff");

    let totalQty = 0;
    let storedTotalCost = 0;
    const items: StockEntryItemDetail[] = [];

    for (const po of rows) {
      const poTotal = Number(po.total_cost ?? 0);
      if (Number.isFinite(poTotal)) storedTotalCost += poTotal;

      const childItems = poItemsByPoId.get(String(po.id)) || [];
      if (childItems.length > 0) {
        for (const poi of childItems) {
          const cid = String(poi.component_id || "");
          const comp = compMap.get(cid);
          const qty = Math.max(0, Number(poi.quantity ?? 0));
          const uCost = Number(poi.unit_cost ?? comp?.unit_cost ?? 0);
          const tCost = Number(poi.total_cost ?? qty * uCost);
          totalQty += qty;
          const loc = splitLocationParts(
            String(poi.location || comp?.location || ""),
            poi.cabinet || comp?.cabinet,
            poi.shelf || comp?.shelf,
          );
          items.push({
            id: String(poi.id),
            component_id: cid,
            component_name: String(poi.component_name || comp?.name || "Component"),
            component_code: String(comp?.sku || (cid ? `COMP-${cid.slice(0, 4).toUpperCase()}` : "—")),
            component_category: String(poi.component_category || comp?.category || "General"),
            component_image_url: String(comp?.image_url || ""),
            hsn_code: String(poi.hsn_code || ""),
            unit: String(poi.unit || comp?.unit || "pcs"),
            quantity_entered: qty,
            previous_stock: 0,
            updated_stock: Number(comp?.total_stock ?? qty),
            unit_cost: Number.isFinite(uCost) ? uCost : 0,
            total_cost: Number.isFinite(tCost) ? tCost : 0,
            location: loc.location,
            cabinet: loc.cabinet,
            shelf: loc.shelf,
            remarks: `Purchase Order (${String(po.status || "delivered")})`,
          });
        }
      } else if (po.component_name || po.component_id) {
        const cid = String(po.component_id || "");
        const comp = compMap.get(cid);
        const qty = Math.max(0, Number(po.quantity ?? 0));
        const uCost = Number(po.unit_cost ?? comp?.unit_cost ?? 0);
        const tCost = Number(po.total_cost ?? qty * uCost);
        totalQty += qty;
        const loc = splitLocationParts(String(comp?.location || ""), comp?.cabinet, comp?.shelf);
        items.push({
          id: String(po.id),
          component_id: cid,
          component_name: String(po.component_name || comp?.name || "Component"),
          component_code: String(comp?.sku || (cid ? `COMP-${cid.slice(0, 4).toUpperCase()}` : "—")),
          component_category: String(po.component_category || comp?.category || "General"),
          component_image_url: String(comp?.image_url || ""),
          hsn_code: "",
          unit: String(comp?.unit || "pcs"),
          quantity_entered: qty,
          previous_stock: 0,
          updated_stock: Number(comp?.total_stock ?? qty),
          unit_cost: Number.isFinite(uCost) ? uCost : 0,
          total_cost: Number.isFinite(tCost) ? tCost : 0,
          location: loc.location,
          cabinet: loc.cabinet,
          shelf: loc.shelf,
          remarks: `Purchase Order (${String(po.status || "delivered")})`,
        });
      } else {
        totalQty += Math.max(0, Number(po.quantity ?? 0));
      }
    }

    transactions.push({
      id: txId,
      entry_code: poNumber,
      transaction_id: txId,
      entry_type: "purchase",
      reference: poNumber,
      supplier_name: supplier,
      purchase_reference: poNumber,
      invoice_number: invoiceNum,
      purchase_date: entryDate,
      legacy_details_unavailable: items.length === 0,
      total_components: items.length > 0 ? items.length : rows.length,
      total_quantity: totalQty,
      total_amount: storedTotalCost,
      total_cost: storedTotalCost,
      entered_by: enteredBy,
      entered_by_name: enteredByName,
      entered_by_role: enteredByRole,
      entry_date: entryDate,
      created_at: entryDate,
      remarks: `Purchase Order (${String(first.status || "delivered")})`,
      items,
    });
  }

  // 2. Bulk CSV/Excel import transactions from import_jobs + import_job_items
  for (const job of importJobs) {
    const jid = String(job.id);
    if (deletedImportJobIds.has(jid)) continue;
    const childItems = importItemsByJobId.get(jid) || [];
    const aud = importAuditByJobId.get(jid);
    const prof = profMap.get(String(job.actor_id || ""));
    const enteredByName = String(aud?.actor_name || prof?.full_name || "Staff");
    const enteredByRole = String(prof?.role || "staff");
    const entryCode = `IMP-${jid.replace(/^imp_/, "").slice(0, 8).toUpperCase()}`;
    const entryDate = String(job.created_at || job.updated_at || "");

    const items: StockEntryItemDetail[] = childItems.map((iji) => {
      const cid = String(iji.component_id || "");
      const comp = compMap.get(cid);
      const qty = Math.max(0, Number(iji.quantity_added ?? 0));
      const uCost = iji.unit_cost !== null && iji.unit_cost !== undefined ? Number(iji.unit_cost) : null;
      const tCost = uCost !== null ? Number((uCost * qty).toFixed(2)) : null;
      const loc = splitLocationParts(String(iji.location || comp?.location || ""), comp?.cabinet, comp?.shelf);
      return {
        id: String(iji.id),
        component_id: cid,
        component_name: String(iji.component_name || comp?.name || "Component"),
        component_code: String(comp?.sku || (cid ? `COMP-${cid.slice(0, 4).toUpperCase()}` : "—")),
        component_category: String(iji.category || comp?.category || "General"),
        component_image_url: String(comp?.image_url || ""),
        hsn_code: String(iji.hsn_code || ""),
        unit: String(iji.unit || comp?.unit || "pcs"),
        quantity_entered: qty,
        previous_stock: Number(iji.previous_stock ?? 0),
        updated_stock: Number(iji.new_stock ?? comp?.total_stock ?? qty),
        unit_cost: uCost,
        total_cost: tCost,
        location: loc.location,
        cabinet: loc.cabinet,
        shelf: loc.shelf,
        item_status: String(iji.action_type || "created"),
        remarks: String(iji.source_ref || "Bulk Import"),
      };
    });

    const totalQty =
      items.length > 0
        ? items.reduce((s, it) => s + it.quantity_entered, 0)
        : Number(job.stock_units_added ?? 0);

    transactions.push({
      id: `imp:${jid}`,
      entry_code: entryCode,
      transaction_id: `imp:${jid}`,
      entry_type: "import",
      reference: String(aud?.filename || jid),
      supplier_name: "",
      purchase_reference: "",
      invoice_number: "",
      purchase_date: "",
      import_job_id: jid,
      import_filename: String(aud?.filename || ""),
      total_rows: Number(job.total_rows ?? items.length),
      imported_count: Number(job.imported_count ?? 0),
      updated_count: Number(job.updated_count ?? 0),
      skipped_count: Number(job.skipped_count ?? 0),
      legacy_details_unavailable: items.length === 0,
      total_components: items.length > 0 ? items.length : Number(job.imported_count ?? 0) + Number(job.updated_count ?? 0),
      total_quantity: totalQty,
      total_amount: 0,
      total_cost: 0,
      entered_by: String(job.actor_id || ""),
      entered_by_name: enteredByName,
      entered_by_role: enteredByRole,
      entry_date: entryDate,
      created_at: entryDate,
      remarks: `Bulk Import (${String(job.status || "completed")})`,
      items,
    });
  }

  // 3. Manual stock entries directly from components (+ audit_logs actor)
  for (const comp of compRows) {
    const cid = String(comp.id);
    const totalStock = Math.max(0, Number(comp.total_stock ?? 0));
    const accountedQty = accountedQtyByComp.get(cid) ?? 0;
    const manualQty = Math.max(0, totalStock - accountedQty);
    if (accountedQty > 0 && manualQty === 0) continue;

    const actor = actorByComp.get(cid);
    const txId = `manual:${cid}`;
    const compCode = String(comp.sku || `COMP-${cid.slice(0, 4).toUpperCase()}`);
    const entryCode = `MAN-${cid.replace(/^comp_/, "").slice(0, 8).toUpperCase()}`;
    const entryDate = String(comp.created_at || comp.updated_at || "");
    const loc = splitLocationParts(String(comp.location || ""), comp.cabinet, comp.shelf);
    const qty = accountedQty > 0 ? manualQty : totalStock;
    const uCost = comp.unit_cost !== null && comp.unit_cost !== undefined ? Number(comp.unit_cost) : null;
    const tCost = uCost !== null && Number.isFinite(uCost) ? Number((qty * uCost).toFixed(2)) : null;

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
      total_amount: tCost ?? 0,
      total_cost: tCost ?? 0,
      entered_by: actor?.actor_id || "",
      entered_by_name: actor?.name || "Lab Staff",
      entered_by_role: actor?.role || "staff",
      entry_date: entryDate,
      created_at: entryDate,
      remarks: "Manual inventory stock entry",
      items: [
        {
          id: cid,
          component_id: cid,
          component_name: String(comp.name || "Component"),
          component_code: compCode,
          component_category: String(comp.category || "General"),
          component_image_url: String(comp.image_url || ""),
          hsn_code: String(comp.hsn_code || ""),
          unit: String(comp.unit || "pcs"),
          quantity_entered: qty,
          previous_stock: 0,
          updated_stock: totalStock,
          unit_cost: uCost,
          total_cost: tCost,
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
          tx.import_filename,
          tx.import_job_id,
          tx.entered_by_name,
          ...tx.items.flatMap((it) => [it.component_name, it.component_code, it.component_category, it.hsn_code]),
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
