import { AppDB, HttpError, buildComponentMetadataUpdate, getComponentsColumnSet } from "./db.ts";

export interface StockEntryItemDetail {
  id: string;
  component_id: string;
  component_name: string;
  component_code: string;
  sku?: string;
  barcode?: string;
  description?: string;
  component_category: string;
  component_image_url: string;
  hsn_code?: string;
  manufacturer?: string;
  model_number?: string;
  part_number?: string;
  unit?: string;
  quantity_entered: number;
  previous_stock: number;
  updated_stock: number;
  min_stock?: number;
  unit_cost: number | null;
  total_cost: number | null;
  tax_rate?: number;
  gst_amount?: number;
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
  purchase_order_id?: string;
  purchase_order_ids?: string[];
  invoice_number: string;
  purchase_date: string;
  import_job_id?: string;
  import_history_id?: string;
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
  can_edit?: boolean;
  can_delete?: boolean;
  items: StockEntryItemDetail[];
}

export interface StockEntryDeleteAvailability {
  component_id: string;
  component_name: string;
  entry_quantity: number;
  total_stock: number;
  available_stock: number;
  borrowed_quantity: number;
  unavailable_quantity: number;
  reversible_quantity: number;
  shortfall_quantity: number;
  can_delete: boolean;
  can_correct_stock: boolean;
  scenario: "all_available" | "borrowed" | "unavailable" | "partial";
  reason: string | null;
  required_action: string | null;
}

const STOCK_EXCLUDED_STATUSES = new Set(["pending", "rejected", "cancelled", "canceled"]);
const STOCK_ACTIVE_OR_RETURNED_STATUSES = new Set([
  "approved",
  "overdue",
  "partially-returned",
  "return-pending",
  "return-requested",
  "return_requested",
  "return-approved",
  "return-rejected",
  "returned",
]);

export async function computeComponentBorrowedQty(appDb: AppDB, componentId: string): Promise<number> {
  const [reqRows, itemRows] = await Promise.all([
    appDb
      .all<{ id: string; component_id?: string; quantity?: number; status?: string; returned_at?: string | null }>(
        "SELECT id, component_id, quantity, status, returned_at FROM requests WHERE component_id = ? AND LOWER(COALESCE(status, '')) NOT IN ('pending', 'rejected', 'cancelled', 'canceled')",
        [componentId],
      )
      .catch(() => []),
    appDb
      .all<{ request_id: string; component_id?: string; approved_qty?: number; returned_qty?: number; status?: string; r_status?: string }>(
        "SELECT ri.request_id, ri.component_id, ri.approved_qty, ri.returned_qty, ri.status, r.status AS r_status FROM request_items ri INNER JOIN requests r ON r.id = ri.request_id WHERE ri.component_id = ? AND LOWER(COALESCE(r.status, '')) NOT IN ('pending', 'rejected', 'cancelled', 'canceled')",
        [componentId],
      )
      .catch(() => []),
  ]);

  let borrowed = 0;
  const reqIdsWithItems = new Set<string>();
  for (const it of itemRows) {
    const rStatus = String(it.r_status || "").toLowerCase();
    const itStatus = String(it.status || rStatus).toLowerCase();
    if (STOCK_EXCLUDED_STATUSES.has(rStatus) || !STOCK_ACTIVE_OR_RETURNED_STATUSES.has(rStatus)) continue;
    if (STOCK_EXCLUDED_STATUSES.has(itStatus)) continue;
    reqIdsWithItems.add(it.request_id);
    const issued = Math.max(0, Number(it.approved_qty ?? 0));
    if (issued <= 0) continue;
    const rawRet = Math.max(0, Number(it.returned_qty ?? 0));
    const acceptedRet = rStatus === "returned" && rawRet === 0 ? issued : Math.min(issued, rawRet);
    borrowed += Math.max(0, issued - acceptedRet);
  }

  for (const r of reqRows) {
    if (reqIdsWithItems.has(r.id)) continue;
    const rStatus = String(r.status || "").toLowerCase();
    if (STOCK_EXCLUDED_STATUSES.has(rStatus) || !STOCK_ACTIVE_OR_RETURNED_STATUSES.has(rStatus)) continue;
    const issued = Math.max(0, Number(r.quantity ?? 0));
    if (issued <= 0) continue;
    const acceptedRet = rStatus === "returned" || Boolean(r.returned_at) ? issued : 0;
    borrowed += Math.max(0, issued - acceptedRet);
  }
  return borrowed;
}

async function computeEntryDeleteAvailability(
  appDb: AppDB,
  componentId: string,
  entryQty: number,
): Promise<StockEntryDeleteAvailability> {
  const [comp, activeBorrowed] = await Promise.all([
    appDb.getById<{ id: string; name: string; total_stock: number; available_stock: number }>("components", componentId),
    computeComponentBorrowedQty(appDb, componentId),
  ]);
  if (!comp) throw new HttpError(404, "Component not found.");

  const totalStock = Math.max(0, Number(comp.total_stock ?? 0));
  const availableStock = Math.max(0, Number(comp.available_stock ?? 0));
  const allocatedGap = Math.max(0, totalStock - availableStock);
  const borrowedQty = Math.max(0, Math.min(allocatedGap, activeBorrowed > 0 ? activeBorrowed : 0));
  const unavailableQty = Math.max(0, allocatedGap - borrowedQty);
  const reversibleQty = Math.max(0, Math.min(entryQty, availableStock));
  const shortfallQty = Math.max(0, entryQty - availableStock);
  const canDelete = entryQty <= availableStock && totalStock - entryQty >= borrowedQty;
  const canCorrectStock = !canDelete && (reversibleQty > 0 || unavailableQty > 0);

  let scenario: StockEntryDeleteAvailability["scenario"] = "all_available";
  let reason: string | null = null;
  let requiredAction: string | null = null;

  if (!canDelete) {
    if (availableStock > 0 && reversibleQty > 0) {
      scenario = "partial";
      reason = `Only ${availableStock} of ${entryQty} units are currently available (${borrowedQty} borrowed, ${unavailableQty} unavailable). Deleting all ${entryQty} units would create negative available stock.`;
      requiredAction =
        borrowedQty > 0
          ? `Wait for ${borrowedQty} borrowed unit(s) to be returned, or use Safe Stock Correction to reverse only the ${reversibleQty} available unit(s).`
          : `Use Safe Stock Correction to reverse the ${reversibleQty} available unit(s) or reconcile the ${unavailableQty} unavailable unit(s).`;
    } else if (borrowedQty > 0 && unavailableQty === 0) {
      scenario = "borrowed";
      reason = `Cannot delete this ${entryQty}-unit entry: ${borrowedQty} unit(s) are currently borrowed and ${availableStock} unit(s) are available.`;
      requiredAction = `Return the ${borrowedQty} borrowed unit(s) through Return Approvals before deleting this entry.`;
    } else {
      scenario = "unavailable";
      reason = `Cannot delete this ${entryQty}-unit entry: ${unavailableQty} unit(s) are issued or otherwise unavailable (${availableStock} available, ${borrowedQty} borrowed).`;
      requiredAction =
        unavailableQty > 0
          ? `Use Safe Stock Correction to reconcile the ${unavailableQty} unavailable unit(s) with an audit reason.`
          : `Verify component stock levels before retrying deletion.`;
    }
  }

  return {
    component_id: comp.id,
    component_name: String(comp.name || "Component"),
    entry_quantity: entryQty,
    total_stock: totalStock,
    available_stock: availableStock,
    borrowed_quantity: borrowedQty,
    unavailable_quantity: unavailableQty,
    reversible_quantity: reversibleQty,
    shortfall_quantity: shortfallQty,
    can_delete: canDelete,
    can_correct_stock: canCorrectStock,
    scenario,
    reason,
    required_action: requiredAction,
  };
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
  barcode?: string;
  name: string;
  category?: string;
  description?: string;
  hsn_code?: string;
  manufacturer?: string;
  model_number?: string;
  part_number?: string;
  unit?: string;
  total_stock?: number;
  available_stock?: number;
  min_stock?: number;
  unit_cost?: number | null;
  location?: string;
  cabinet?: string;
  shelf?: string;
  image_url?: string;
  created_by?: string;
  updated_by?: string;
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

interface RawStockTxRow {
  id: string;
  component_id: string;
  transaction_type: string;
  quantity_delta: number;
  balance_before: number;
  balance_after: number;
  unit_cost: number;
  reference_type?: string;
  reference_id?: string;
  notes?: string;
  actor_id: string;
  actor_name?: string;
  created_at: string;
}

function parseStockTxNotes(notes?: string): {
  remarks: string;
  supplier_name: string;
  invoice_number: string;
  entry_date: string;
  entry_code: string;
  idempotency_key: string;
  original_quantity?: number;
} {
  const raw = String(notes || "").trim();
  if (raw.startsWith("{")) {
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      return {
        remarks: String(obj.remarks || ""),
        supplier_name: String(obj.supplier_name || ""),
        invoice_number: String(obj.invoice_number || ""),
        entry_date: String(obj.entry_date || ""),
        entry_code: String(obj.entry_code || ""),
        idempotency_key: String(obj.idempotency_key || ""),
        original_quantity:
          typeof obj.original_quantity === "number" && Number.isFinite(obj.original_quantity)
            ? obj.original_quantity
            : undefined,
      };
    } catch {}
  }
  return {
    remarks: raw,
    supplier_name: "",
    invoice_number: "",
    entry_date: "",
    entry_code: "",
    idempotency_key: "",
  };
}

async function buildUnifiedTransactions(appDb: AppDB): Promise<UnifiedStockEntryTransaction[]> {
  const [poRows, poItemRows, compRows, importJobs, importJobItems, auditRows, profRows, manualTxRows] = await Promise.all([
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
        "SELECT id, actor_id, status, total_rows, imported_count, updated_count, skipped_count, stock_units_added, created_at, updated_at FROM import_jobs WHERE status IN ('completed', 'archived') AND id NOT LIKE 'pojob_%' AND COALESCE(idempotency_key, '') NOT LIKE 'po_key_%' ORDER BY created_at DESC",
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
    appDb
      .all<RawStockTxRow>(
        "SELECT * FROM stock_transactions WHERE transaction_type = 'manual_entry' ORDER BY created_at DESC",
        [],
      )
      .catch(() => []),
  ]);

  const compMap = new Map<string, RawComponentRow>();
  for (const c of compRows) compMap.set(String(c.id), c);

  const profMap = new Map<string, RawProfileRow>();
  for (const p of profRows) profMap.set(String(p.id), p);

  const actorByComp = new Map<string, { actor_id: string; name: string; role: string }>();
  const importAuditByJobId = new Map<string, { audit_id?: string; filename?: string; actor_name?: string; details?: Record<string, unknown> }>();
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
            audit_id: String(a.id || ""),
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

  for (const mtx of manualTxRows) {
    const cid = String(mtx.component_id || "");
    const qty = Math.max(0, Number(mtx.quantity_delta ?? 0));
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
            component_code: String(comp?.sku || (cid ? `COMP-${cid.replace(/^comp_/, "").slice(0, 6).toUpperCase()}` : "—")),
            sku: String(comp?.sku || ""),
            barcode: String(comp?.barcode || ""),
            description: String((poi as any).description || comp?.description || ""),
            component_category: String(poi.component_category || comp?.category || "General"),
            component_image_url: String(comp?.image_url || ""),
            hsn_code: String(poi.hsn_code || ""),
            manufacturer: String(comp?.manufacturer || ""),
            model_number: String(comp?.model_number || ""),
            part_number: String(comp?.part_number || ""),
            unit: String(poi.unit || comp?.unit || "pcs"),
            quantity_entered: qty,
            previous_stock: 0,
            updated_stock: Number(comp?.total_stock ?? qty),
            min_stock: Number(comp?.min_stock ?? 0),
            unit_cost: Number.isFinite(uCost) ? uCost : 0,
            total_cost: Number.isFinite(tCost) ? tCost : 0,
            tax_rate: Number((poi as any).tax_rate ?? 0),
            gst_amount: Number((poi as any).gst_amount ?? 0),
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
          sku: String(comp?.sku || ""),
          barcode: String(comp?.barcode || ""),
          description: String(comp?.description || ""),
          component_category: String(po.component_category || comp?.category || "General"),
          component_image_url: String(comp?.image_url || ""),
          hsn_code: "",
          manufacturer: String(comp?.manufacturer || ""),
          model_number: String(comp?.model_number || ""),
          part_number: String(comp?.part_number || ""),
          unit: String(comp?.unit || "pcs"),
          quantity_entered: qty,
          previous_stock: 0,
          updated_stock: Number(comp?.total_stock ?? qty),
          min_stock: Number(comp?.min_stock ?? 0),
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
      purchase_order_id: String(first.id),
      purchase_order_ids: rows.map((r) => String(r.id)),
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
      can_edit: true,
      can_delete: true,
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
        sku: String(comp?.sku || ""),
        barcode: String(comp?.barcode || ""),
        description: String((iji as any).description || comp?.description || ""),
        component_category: String(iji.category || comp?.category || "General"),
        component_image_url: String(comp?.image_url || ""),
        hsn_code: String(iji.hsn_code || ""),
        manufacturer: String(comp?.manufacturer || ""),
        model_number: String(comp?.model_number || ""),
        part_number: String(comp?.part_number || ""),
        unit: String(iji.unit || comp?.unit || "pcs"),
        quantity_entered: qty,
        previous_stock: Number(iji.previous_stock ?? 0),
        updated_stock: Number(iji.new_stock ?? comp?.total_stock ?? qty),
        min_stock: Number(comp?.min_stock ?? 0),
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
      import_history_id: aud?.audit_id || jid,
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
      can_edit: true,
      can_delete: true,
      items,
    });
  }

  // 2b. Explicit manual stock entries recorded in stock_transactions
  for (const mtx of manualTxRows) {
    const cid = String(mtx.component_id || "");
    const comp = compMap.get(cid);
    const parsed = parseStockTxNotes(mtx.notes);
    const prof = profMap.get(String(mtx.actor_id || ""));
    const qty = Math.max(0, Number(mtx.quantity_delta ?? 0));
    const compCode = String(comp?.sku || (cid ? `COMP-${cid.replace(/^comp_/, "").slice(0, 6).toUpperCase()}` : "—"));
    const entryCode = parsed.entry_code || `MAN-${String(mtx.id).replace(/^stx_/, "").slice(0, 8).toUpperCase()}`;
    const entryDate = parsed.entry_date || String(mtx.created_at || "");
    const uCost = mtx.unit_cost !== null && mtx.unit_cost !== undefined ? Number(mtx.unit_cost) : (comp?.unit_cost ?? null);
    const tCost = uCost !== null && Number.isFinite(Number(uCost)) ? Number((qty * Number(uCost)).toFixed(2)) : null;
    const loc = splitLocationParts(String(comp?.location || ""), comp?.cabinet, comp?.shelf);
    transactions.push({
      id: `stx:${mtx.id}`,
      entry_code: entryCode,
      transaction_id: `stx:${mtx.id}`,
      entry_type: "manual",
      reference: String(mtx.reference_id || compCode),
      supplier_name: parsed.supplier_name,
      purchase_reference: "",
      invoice_number: parsed.invoice_number,
      purchase_date: "",
      total_components: 1,
      total_quantity: qty,
      total_amount: tCost ?? 0,
      total_cost: tCost ?? 0,
      entered_by: String(mtx.actor_id || ""),
      entered_by_name: String(mtx.actor_name || prof?.full_name || "Lab Staff"),
      entered_by_role: String(prof?.role || "staff"),
      entry_date: entryDate,
      created_at: String(mtx.created_at || entryDate),
      remarks: parsed.remarks || "Manual stock entry",
      can_edit: true,
      can_delete: true,
      items: [
        {
          id: String(mtx.id),
          component_id: cid,
          component_name: String(comp?.name || "Component"),
          component_code: compCode,
          sku: String(comp?.sku || ""),
          barcode: String(comp?.barcode || ""),
          description: String(comp?.description || ""),
          component_category: String(comp?.category || "General"),
          component_image_url: String(comp?.image_url || ""),
          hsn_code: String(comp?.hsn_code || ""),
          manufacturer: String(comp?.manufacturer || ""),
          model_number: String(comp?.model_number || ""),
          part_number: String(comp?.part_number || ""),
          unit: String(comp?.unit || "pcs"),
          quantity_entered: qty,
          previous_stock: Number(mtx.balance_before ?? 0),
          updated_stock: Number(mtx.balance_after ?? comp?.total_stock ?? qty),
          min_stock: Number(comp?.min_stock ?? 0),
          unit_cost: uCost !== null ? Number(uCost) : null,
          total_cost: tCost,
          location: loc.location,
          cabinet: loc.cabinet,
          shelf: loc.shelf,
          remarks: parsed.remarks || "Manual stock entry",
        },
      ],
    });
  }

  // 3. Manual stock entries directly from components (+ audit_logs actor)
  for (const comp of compRows) {
    const cid = String(comp.id);
    const totalStock = Math.max(0, Number(comp.total_stock ?? 0));
    const accountedQty = accountedQtyByComp.get(cid) ?? 0;
    const manualQty = Math.max(0, totalStock - accountedQty);
    const qty = accountedQty > 0 ? manualQty : totalStock;
    // Never emit phantom +0 Manual Entry rows for zero-stock catalog components or fully accounted components
    if (qty <= 0) continue;

    const actor = actorByComp.get(cid);
    const txId = `manual:${cid}`;
    const compCode = String(comp.sku || `COMP-${cid.replace(/^comp_/, "").slice(0, 6).toUpperCase()}`);
    const entryCode = `MAN-${cid.replace(/^comp_/, "").slice(0, 8).toUpperCase()}`;
    const entryDate = String(comp.created_at || comp.updated_at || "");
    const loc = splitLocationParts(String(comp.location || ""), comp.cabinet, comp.shelf);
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
      can_edit: true,
      can_delete: true,
      items: [
        {
          id: cid,
          component_id: cid,
          component_name: String(comp.name || "Component"),
          component_code: compCode,
          sku: String(comp.sku || ""),
          barcode: String(comp.barcode || ""),
          description: String(comp.description || ""),
          component_category: String(comp.category || "General"),
          component_image_url: String(comp.image_url || ""),
          hsn_code: String(comp.hsn_code || ""),
          manufacturer: String(comp.manufacturer || ""),
          model_number: String(comp.model_number || ""),
          part_number: String(comp.part_number || ""),
          unit: String(comp.unit || "pcs"),
          quantity_entered: qty,
          previous_stock: 0,
          updated_stock: totalStock,
          min_stock: Number(comp.min_stock ?? 0),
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
  request: Request;
  appDb: AppDB;
  db: D1Database;
  user: { id: string; full_name?: string; email?: string; role?: string };
  isAdmin: boolean;
  isFacultyOrAdmin: boolean;
  cors: Record<string, string>;
}): Promise<Response | null> {
  const { path, method, url, request, appDb, db, user, isFacultyOrAdmin, cors } = opts;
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

  if (path === "/api/stock-entries" && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as {
      component_id?: string;
      quantity?: number;
      reference_number?: string;
      supplier_name?: string;
      invoice_number?: string;
      entry_date?: string;
      remarks?: string;
      idempotency_key?: string;
    };

    const componentId = String(body.component_id || "").trim();
    const qty = Number(body.quantity);
    const referenceNumber = String(body.reference_number || "").trim();
    const supplierName = String(body.supplier_name || "").trim().slice(0, 120);
    const invoiceNumber = String(body.invoice_number || "").trim().slice(0, 64);
    const entryDate = String(body.entry_date || "").trim().slice(0, 32) || new Date().toISOString().slice(0, 10);
    const remarks = String(body.remarks || "").trim().slice(0, 400);
    const idempotencyKey = String(body.idempotency_key || "").trim().slice(0, 100);

    if (!componentId) throw new HttpError(400, "Component is required.");
    if (!Number.isInteger(qty) || qty <= 0) throw new HttpError(400, "Quantity to add must be a positive integer.");
    if (!referenceNumber) throw new HttpError(400, "Reference number is required.");

    if (idempotencyKey) {
      const escapedIdem = idempotencyKey.replace(/[\\%_]/g, "\\$&");
      const existingAudit = await appDb
        .first<{ entity_id: string }>(
          "SELECT entity_id FROM audit_logs WHERE action = 'stock_entry.create' AND details_json LIKE ? ESCAPE '\\' LIMIT 1",
          [`%"idempotency_key":"${escapedIdem}"%`],
        )
        .catch(() => null);
      if (existingAudit?.entity_id) {
        const allTx = await buildUnifiedTransactions(appDb);
        const match = allTx.find((tx) => tx.id === `stx:${existingAudit.entity_id}`);
        if (match) return json({ ...match, already_committed: true }, 200);
      }
    }

    const comp = await appDb.getById<{
      id: string;
      name: string;
      total_stock: number;
      available_stock: number;
      unit_cost: number | null;
      is_active: number;
    }>("components", componentId);
    if (!comp) throw new HttpError(404, "Selected component not found.");
    if (Number(comp.is_active ?? 1) === 0) throw new HttpError(400, "Cannot add stock to a deactivated component.");

    const nowIso = new Date().toISOString();
    const stxId = `stx_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const entryCode = `MAN-${stxId.replace(/^stx_/, "").slice(0, 8).toUpperCase()}`;
    const balanceBefore = Number(comp.total_stock ?? 0);
    const balanceAfter = balanceBefore + qty;
    const unitCost = Number(comp.unit_cost ?? 0);
    const actorName = String(user.full_name || user.email || "Lab Staff");

    const notesPayload = JSON.stringify({
      remarks,
      supplier_name: supplierName,
      invoice_number: invoiceNumber,
      entry_date: entryDate,
      entry_code: entryCode,
      idempotency_key: idempotencyKey || undefined,
    });

    const auditDetails = JSON.stringify({
      entry_id: `stx:${stxId}`,
      entry_code: entryCode,
      component_id: comp.id,
      component_name: comp.name,
      quantity_added: qty,
      reference_number: referenceNumber,
      supplier_name: supplierName,
      invoice_number: invoiceNumber,
      entry_date: entryDate,
      remarks,
      idempotency_key: idempotencyKey || undefined,
      actor_name: actorName,
    });

    await appDb.batch([
      {
        sql: "UPDATE components SET total_stock = total_stock + ?, available_stock = available_stock + ?, updated_at = ? WHERE id = ?",
        params: [qty, qty, nowIso, comp.id],
      },
      {
        sql: `INSERT INTO stock_transactions (
          id, component_id, transaction_type, quantity_delta, balance_before, balance_after,
          unit_cost, reference_type, reference_id, notes, actor_id, actor_name, created_at
        ) VALUES (?, ?, 'manual_entry', ?, ?, ?, ?, 'manual_stock_entry', ?, ?, ?, ?, ?)`,
        params: [stxId, comp.id, qty, balanceBefore, balanceAfter, unitCost, referenceNumber, notesPayload, user.id, actorName, nowIso],
      },
      {
        sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'stock_entry.create', 'stock_transaction', ?, ?, ?, ?)",
        params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, stxId, auditDetails, auditDetails, nowIso],
      },
    ]);

    const allTx = await buildUnifiedTransactions(appDb);
    const created = allTx.find((tx) => tx.id === `stx:${stxId}`);
    return json(created ?? { id: `stx:${stxId}`, entry_code: entryCode }, 201);
  }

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

  if (path.startsWith("/api/stock-entries/") && path.endsWith("/delete-preview") && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const rawId = decodeURIComponent(path.slice("/api/stock-entries/".length, -"/delete-preview".length)).trim();
    if (!rawId) throw new HttpError(400, "Stock entry transaction ID is required.");
    if (rawId.startsWith("stx:")) {
      const stxId = rawId.slice(4);
      const mtx = await appDb.first<RawStockTxRow>(
        "SELECT * FROM stock_transactions WHERE id = ? AND transaction_type = 'manual_entry' LIMIT 1",
        [stxId],
      );
      if (!mtx) throw new HttpError(404, "Stock entry transaction not found.");
      const qty = Math.max(0, Number(mtx.quantity_delta ?? 0));
      const avail = await computeEntryDeleteAvailability(appDb, mtx.component_id, qty);
      return json(avail, 200);
    }
    if (rawId.startsWith("manual:")) {
      const compId = rawId.slice("manual:".length);
      const allTx = await buildUnifiedTransactions(appDb);
      const existing = allTx.find((tx) => tx.id === rawId);
      if (!existing) throw new HttpError(404, "Manual stock entry not found.");
      const qty = Math.max(0, Number(existing.total_quantity ?? 0));
      const avail = await computeEntryDeleteAvailability(appDb, compId, qty);
      return json(avail, 200);
    }
    throw new HttpError(400, "Delete preview for this entry type uses its module endpoint.");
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

  if (path.startsWith("/api/stock-entries/") && method === "PUT") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required to edit stock entries.");
    const rawId = decodeURIComponent(path.slice("/api/stock-entries/".length)).trim();
    if (!rawId) throw new HttpError(400, "Stock entry transaction ID is required.");
    if (rawId.startsWith("po:") || rawId.startsWith("imp:")) {
      throw new HttpError(400, "Purchase and import entries must be edited from Stock Purchases or Import History to preserve source integrity.");
    }

    const body = (await request.json().catch(() => ({}))) as {
      quantity?: number;
      reference_number?: string;
      supplier_name?: string;
      invoice_number?: string;
      entry_date?: string;
      remarks?: string;
      component_name?: string;
      sku?: string;
      category?: string;
      description?: string;
      manufacturer?: string;
      model_number?: string;
      unit?: string;
      min_stock?: number;
      unit_cost?: number | null;
      location?: string;
      image_url?: string;
    };

    const newQty = Number(body.quantity);
    if (!Number.isInteger(newQty) || newQty <= 0) {
      throw new HttpError(400, "Quantity must be a positive integer.");
    }
    const referenceNumber = String(body.reference_number || "").trim();
    if (!referenceNumber) {
      throw new HttpError(400, "Reference number is required.");
    }
    const supplierName = String(body.supplier_name || "").trim().slice(0, 120);
    const invoiceNumber = String(body.invoice_number || "").trim().slice(0, 64);
    const entryDate = String(body.entry_date || "").trim().slice(0, 32);
    const remarks = String(body.remarks || "").trim().slice(0, 400);
    const compName = body.component_name !== undefined ? String(body.component_name || "").trim().slice(0, 120) : null;
    if (body.component_name !== undefined && !compName) throw new HttpError(400, "Component name cannot be empty.");
    const compSku = body.sku !== undefined ? String(body.sku || "").trim().slice(0, 64) : null;
    const compCat = body.category !== undefined ? String(body.category || "").trim().slice(0, 80) : null;
    const compDesc = body.description !== undefined ? String(body.description || "").trim().slice(0, 500) : null;
    const compMfg = body.manufacturer !== undefined ? String(body.manufacturer || "").trim().slice(0, 120) : null;
    const compModel = body.model_number !== undefined ? String(body.model_number || "").trim().slice(0, 80) : null;
    const compUnit = body.unit !== undefined ? String(body.unit || "").trim().slice(0, 30) : null;
    const compMinStock = body.min_stock !== undefined ? Number(body.min_stock) : null;
    if (compMinStock !== null && (!Number.isFinite(compMinStock) || compMinStock < 0)) {
      throw new HttpError(400, "Minimum stock cannot be negative.");
    }
    const compUnitCost = body.unit_cost === null ? null : body.unit_cost !== undefined ? Number(body.unit_cost) : undefined;
    if (compUnitCost !== undefined && compUnitCost !== null && (!Number.isFinite(compUnitCost) || compUnitCost < 0)) {
      throw new HttpError(400, "Unit price cannot be negative.");
    }
    const compLoc = body.location !== undefined ? String(body.location || "").trim().slice(0, 120) : null;
    const rawImg = body.image_url !== undefined ? String(body.image_url || "").trim().slice(0, 500) : null;
    if (rawImg && !/^(https?:\/\/|data:image\/|\/)/i.test(rawImg)) {
      throw new HttpError(400, "Image URL must start with https://, http://, /, or data:image/.");
    }
    const nowIso = new Date().toISOString();
    const actorName = String(user.full_name || user.email || "Admin");

    if (rawId.startsWith("stx:")) {
      const stxId = rawId.slice(4);
      const mtx = await appDb.first<RawStockTxRow>(
        "SELECT * FROM stock_transactions WHERE id = ? AND transaction_type = 'manual_entry' LIMIT 1",
        [stxId],
      );
      if (!mtx) throw new HttpError(404, "Stock entry transaction not found.");
      const comp = await appDb.getById<{ id: string; name: string; total_stock: number; available_stock: number }>(
        "components",
        mtx.component_id,
      );
      if (!comp) throw new HttpError(404, "Associated component not found.");

      const oldQty = Number(mtx.quantity_delta ?? 0);
      const delta = newQty - oldQty;
      const borrowedUnits = Math.max(0, Number(comp.total_stock ?? 0) - Number(comp.available_stock ?? 0));
      if (Number(comp.total_stock ?? 0) + delta < borrowedUnits || Number(comp.available_stock ?? 0) + delta < 0) {
        throw new HttpError(400, "Cannot reduce quantity below currently borrowed or available stock.");
      }

      const parsed = parseStockTxNotes(mtx.notes);
      const nextNotes = JSON.stringify({
        remarks,
        supplier_name: supplierName,
        invoice_number: invoiceNumber,
        entry_date: entryDate || parsed.entry_date,
        entry_code: parsed.entry_code,
        idempotency_key: parsed.idempotency_key || undefined,
      });

      const auditDetails = JSON.stringify({
        entry_id: rawId,
        component_id: comp.id,
        component_name: comp.name,
        old_quantity: oldQty,
        new_quantity: newQty,
        delta,
        reference_number: referenceNumber,
        supplier_name: supplierName,
        remarks,
        edited_by: actorName,
      });

      const compCols = await getComponentsColumnSet(db);
      await appDb.batch([
        buildComponentMetadataUpdate(compCols, {
          compId: comp.id,
          qtyDelta: delta,
          borrowedUnits,
          name: compName,
          sku: compSku,
          category: compCat,
          description: compDesc,
          manufacturer: compMfg,
          model_number: compModel,
          unit: compUnit,
          min_stock: compMinStock,
          unit_cost: compUnitCost,
          location: compLoc,
          image_url: rawImg,
          updated_by: actorName,
          nowIso,
        }),
        {
          sql: "UPDATE stock_transactions SET quantity_delta = ?, balance_after = balance_before + ?, unit_cost = COALESCE(?, unit_cost), reference_id = ?, notes = ? WHERE id = ?",
          params: [newQty, newQty, compUnitCost ?? null, referenceNumber, nextNotes, stxId],
        },
        {
          sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'stock_entry.update', 'stock_transaction', ?, ?, ?, ?)",
          params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, stxId, auditDetails, auditDetails, nowIso],
        },
      ]);

      const allTx = await buildUnifiedTransactions(appDb);
      const updated = allTx.find((tx) => tx.id === rawId);
      return json(updated ?? { id: rawId, updated: true }, 200);
    }

    if (rawId.startsWith("manual:")) {
      const compId = rawId.slice("manual:".length);
      const allTx = await buildUnifiedTransactions(appDb);
      const existing = allTx.find((tx) => tx.id === rawId);
      if (!existing) throw new HttpError(404, "Manual stock entry not found.");
      const comp = await appDb.getById<{ id: string; name: string; total_stock: number; available_stock: number }>(
        "components",
        compId,
      );
      if (!comp) throw new HttpError(404, "Component not found.");
      const oldQty = Number(existing.total_quantity ?? 0);
      const delta = newQty - oldQty;
      const borrowedUnits = Math.max(0, Number(comp.total_stock ?? 0) - Number(comp.available_stock ?? 0));
      if (Number(comp.total_stock ?? 0) + delta < borrowedUnits || Number(comp.available_stock ?? 0) + delta < 0) {
        throw new HttpError(400, "Cannot reduce quantity below currently borrowed or available stock.");
      }
      const auditDetails = JSON.stringify({
        entry_id: rawId,
        component_id: comp.id,
        component_name: comp.name,
        old_quantity: oldQty,
        new_quantity: newQty,
        delta,
        reference_number: referenceNumber,
        remarks,
        edited_by: actorName,
      });
      const compCols = await getComponentsColumnSet(db);
      await appDb.batch([
        buildComponentMetadataUpdate(compCols, {
          compId: comp.id,
          qtyDelta: delta,
          borrowedUnits,
          name: compName,
          sku: compSku ?? referenceNumber,
          category: compCat,
          description: compDesc,
          manufacturer: compMfg,
          model_number: compModel,
          unit: compUnit,
          min_stock: compMinStock,
          unit_cost: compUnitCost,
          location: compLoc,
          image_url: rawImg,
          updated_by: actorName,
          nowIso,
        }),
        {
          sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'stock_entry.update', 'component', ?, ?, ?, ?)",
          params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, comp.id, auditDetails, auditDetails, nowIso],
        },
      ]);
      const refreshed = (await buildUnifiedTransactions(appDb)).find((tx) => tx.id === rawId);
      return json(refreshed ?? { id: rawId, updated: true }, 200);
    }

    throw new HttpError(400, "Unsupported stock entry type for editing.");
  }

  if (path.startsWith("/api/stock-entries/") && path.endsWith("/correct") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required to correct stock.");
    const rawId = decodeURIComponent(path.slice("/api/stock-entries/".length, -"/correct".length)).trim();
    if (!rawId || (!rawId.startsWith("stx:") && !rawId.startsWith("manual:"))) {
      throw new HttpError(400, "Safe stock correction is supported for manual stock entries.");
    }
    const body = (await request.json().catch(() => ({}))) as {
      correction_type?: "reverse_available" | "reconcile_unavailable";
      quantity?: number;
      reason?: string;
    };
    const reason = String(body.reason || "").trim().slice(0, 400);
    if (!reason) throw new HttpError(400, "A correction reason is required for audit history.");
    const correctionType = body.correction_type === "reconcile_unavailable" ? "reconcile_unavailable" : "reverse_available";

    let componentId = "";
    let entryQty = 0;
    let mtxRow: RawStockTxRow | null = null;
    if (rawId.startsWith("stx:")) {
      const stxId = rawId.slice(4);
      mtxRow = await appDb.first<RawStockTxRow>(
        "SELECT * FROM stock_transactions WHERE id = ? AND transaction_type = 'manual_entry' LIMIT 1",
        [stxId],
      );
      if (!mtxRow) throw new HttpError(404, "Stock entry transaction not found.");
      componentId = mtxRow.component_id;
      entryQty = Math.max(0, Number(mtxRow.quantity_delta ?? 0));
    } else {
      componentId = rawId.slice("manual:".length);
      const allTx = await buildUnifiedTransactions(appDb);
      const existing = allTx.find((tx) => tx.id === rawId);
      if (!existing) throw new HttpError(404, "Manual stock entry not found.");
      entryQty = Math.max(0, Number(existing.total_quantity ?? 0));
    }

    const avail = await computeEntryDeleteAvailability(appDb, componentId, entryQty);
    const maxAllowed = correctionType === "reverse_available" ? avail.reversible_quantity : avail.unavailable_quantity;
    const reqQty = body.quantity !== undefined ? Math.floor(Number(body.quantity)) : maxAllowed;
    if (!Number.isInteger(reqQty) || reqQty <= 0) {
      throw new HttpError(400, `No ${correctionType === "reverse_available" ? "available" : "unavailable"} units eligible for correction.`);
    }
    if (reqQty > maxAllowed) {
      throw new HttpError(400, `Correction quantity (${reqQty}) exceeds maximum safe ${correctionType === "reverse_available" ? "reversible" : "unavailable"} quantity (${maxAllowed}).`);
    }

    const nowIso = new Date().toISOString();
    const actorName = String(user.full_name || user.email || "Admin");
    const updateSql =
      correctionType === "reverse_available"
        ? "UPDATE components SET total_stock = total_stock - ?, available_stock = available_stock - ?, updated_at = ? WHERE id = ? AND total_stock >= ? AND available_stock >= ? AND (total_stock - ?) >= ?"
        : "UPDATE components SET total_stock = total_stock - ?, updated_at = ? WHERE id = ? AND total_stock >= ? AND (total_stock - ?) >= (available_stock + ?)";
    const updateParams =
      correctionType === "reverse_available"
        ? [reqQty, reqQty, nowIso, componentId, reqQty, reqQty, reqQty, avail.borrowed_quantity]
        : [reqQty, nowIso, componentId, reqQty, reqQty, avail.borrowed_quantity];

    const changed = await appDb.run(updateSql, updateParams);
    if (changed !== 1) {
      const latest = await computeEntryDeleteAvailability(appDb, componentId, entryQty);
      return json(
        {
          detail: latest.reason || "Concurrent stock update prevented correction. Please review updated quantities.",
          code: "STOCK_CONCURRENT_CONFLICT",
          availability: latest,
        },
        409,
      );
    }

    const corrId = `stx_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const corrNotes = JSON.stringify({
      correction_type: correctionType,
      reason,
      original_entry_id: rawId,
      original_entry_quantity: entryQty,
      adjusted_quantity: reqQty,
    });
    const auditDetails = JSON.stringify({
      entry_id: rawId,
      component_id: componentId,
      component_name: avail.component_name,
      correction_type: correctionType,
      reason,
      adjusted_quantity: reqQty,
      previous_total_stock: avail.total_stock,
      previous_available_stock: avail.available_stock,
      borrowed_quantity: avail.borrowed_quantity,
      corrected_by: actorName,
      corrected_at: nowIso,
    });

    const followUpStmts: Array<{ sql: string; params: unknown[] }> = [
      {
        sql: `INSERT INTO stock_transactions (
          id, component_id, transaction_type, quantity_delta, balance_before, balance_after,
          unit_cost, reference_type, reference_id, notes, actor_id, actor_name, created_at
        ) VALUES (?, ?, 'stock_correction', ?, ?, ?, 0, 'stock_entry_correction', ?, ?, ?, ?, ?)`,
        params: [corrId, componentId, -reqQty, avail.total_stock, avail.total_stock - reqQty, rawId, corrNotes, user.id, actorName, nowIso],
      },
      {
        sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'stock_entry.correct', 'stock_transaction', ?, ?, ?, ?)",
        params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, rawId, auditDetails, auditDetails, nowIso],
      },
    ];

    if (mtxRow) {
      const remainingEntryQty = Math.max(0, entryQty - reqQty);
      const existingNotes = parseStockTxNotes(mtxRow.notes);
      const nextNotes = JSON.stringify({
        ...existingNotes,
        original_quantity: existingNotes.original_quantity ?? entryQty,
        corrected_at: nowIso,
        last_correction_reason: reason,
      });
      if (remainingEntryQty > 0) {
        followUpStmts.push({
          sql: "UPDATE stock_transactions SET quantity_delta = ?, balance_after = balance_before + ?, notes = ? WHERE id = ?",
          params: [remainingEntryQty, remainingEntryQty, nextNotes, mtxRow.id],
        });
      } else {
        followUpStmts.push({
          sql: "UPDATE stock_transactions SET transaction_type = 'manual_entry_corrected', quantity_delta = 0, balance_after = balance_before, notes = ? WHERE id = ?",
          params: [nextNotes, mtxRow.id],
        });
      }
    }

    await appDb.batch(followUpStmts);
    const updatedAvail = await computeEntryDeleteAvailability(appDb, componentId, Math.max(0, entryQty - reqQty));
    return json({ corrected: true, id: rawId, correction_type: correctionType, adjusted_quantity: reqQty, availability: updatedAvail }, 200);
  }

  if (path.startsWith("/api/stock-entries/") && method === "DELETE") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required to delete stock entries.");
    const rawId = decodeURIComponent(path.slice("/api/stock-entries/".length)).trim();
    if (!rawId) throw new HttpError(400, "Stock entry transaction ID is required.");
    if (rawId.startsWith("po:") || rawId.startsWith("imp:")) {
      throw new HttpError(400, "Purchase and import entries must be deleted from Stock Purchases or Import History to preserve source reversal integrity.");
    }

    const nowIso = new Date().toISOString();
    const actorName = String(user.full_name || user.email || "Admin");

    if (rawId.startsWith("stx:")) {
      const stxId = rawId.slice(4);
      const mtx = await appDb.first<RawStockTxRow>(
        "SELECT * FROM stock_transactions WHERE id = ? AND transaction_type = 'manual_entry' LIMIT 1",
        [stxId],
      );
      if (!mtx) throw new HttpError(404, "Stock entry transaction not found.");
      const qty = Math.max(0, Number(mtx.quantity_delta ?? 0));
      const avail = await computeEntryDeleteAvailability(appDb, mtx.component_id, qty);
      if (!avail.can_delete) {
        return json({ detail: avail.reason, code: "STOCK_ENTRY_DELETE_BLOCKED", availability: avail }, 400);
      }
      if (qty > 0) {
        const changed = await appDb.run(
          "UPDATE components SET total_stock = total_stock - ?, available_stock = available_stock - ?, updated_at = ? WHERE id = ? AND total_stock >= ? AND available_stock >= ? AND (total_stock - ?) >= ?",
          [qty, qty, nowIso, avail.component_id, qty, qty, qty, avail.borrowed_quantity],
        );
        if (changed !== 1) {
          const latest = await computeEntryDeleteAvailability(appDb, mtx.component_id, qty);
          return json(
            {
              detail: latest.reason || "Concurrent stock update prevented deletion.",
              code: "STOCK_ENTRY_DELETE_BLOCKED",
              availability: latest,
            },
            409,
          );
        }
      }
      const delDetails = JSON.stringify({
        entry_id: rawId,
        component_id: mtx.component_id,
        component_name: avail.component_name,
        stock_reversed: qty,
        previous_total_stock: avail.total_stock,
        previous_available_stock: avail.available_stock,
        deleted_by: actorName,
        deleted_at: nowIso,
      });
      await appDb.batch([
        { sql: "DELETE FROM stock_transactions WHERE id = ?", params: [stxId] },
        {
          sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'stock_entry.delete', 'stock_transaction', ?, ?, ?, ?)",
          params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, stxId, delDetails, delDetails, nowIso],
        },
      ]);
      return json({ deleted: true, id: rawId, stock_reversed: qty }, 200);
    }

    if (rawId.startsWith("manual:")) {
      const compId = rawId.slice("manual:".length);
      const allTx = await buildUnifiedTransactions(appDb);
      const existing = allTx.find((tx) => tx.id === rawId);
      if (!existing) throw new HttpError(404, "Manual stock entry not found.");
      const qty = Math.max(0, Number(existing.total_quantity ?? 0));
      const avail = await computeEntryDeleteAvailability(appDb, compId, qty);
      if (!avail.can_delete) {
        return json({ detail: avail.reason, code: "STOCK_ENTRY_DELETE_BLOCKED", availability: avail }, 400);
      }
      const changed = await appDb.run(
        "UPDATE components SET total_stock = total_stock - ?, available_stock = available_stock - ?, updated_at = ? WHERE id = ? AND total_stock >= ? AND available_stock >= ? AND (total_stock - ?) >= ?",
        [qty, qty, nowIso, avail.component_id, qty, qty, qty, avail.borrowed_quantity],
      );
      if (changed !== 1) {
        const latest = await computeEntryDeleteAvailability(appDb, compId, qty);
        return json(
          {
            detail: latest.reason || "Concurrent stock update prevented deletion.",
            code: "STOCK_ENTRY_DELETE_BLOCKED",
            availability: latest,
          },
          409,
        );
      }
      const delDetails = JSON.stringify({
        entry_id: rawId,
        component_id: avail.component_id,
        component_name: avail.component_name,
        stock_reversed: qty,
        previous_total_stock: avail.total_stock,
        previous_available_stock: avail.available_stock,
        deleted_by: actorName,
        deleted_at: nowIso,
      });
      await appDb.batch([
        {
          sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'stock_entry.delete', 'component', ?, ?, ?, ?)",
          params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, avail.component_id, delDetails, delDetails, nowIso],
        },
      ]);
      return json({ deleted: true, id: rawId, stock_reversed: qty }, 200);
    }

    throw new HttpError(400, "Unsupported stock entry type for deletion.");
  }

  throw new HttpError(405, "Method not allowed.");
}
