import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ComponentImage } from "../../components/common/ComponentImage";
import { toast } from "sonner";
import { apiRequest } from "../../utils/api";
import { mockEngine } from "../../services/mockEngine";
import { useAuth } from "../../contexts/AuthContext";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { useRealtimeSubscription } from "../../hooks/useRealtimeSubscription";
import { PaginationBar } from "../../components/common/PaginationBar";
import { SearchableSelect } from "../../components/common/SearchableSelect";
import { hasValidImageUrl } from "../student/BrowseComponents";
import {
  History,
  Search,
  Eye,
  X,
  Filter,
  Calendar,
  PackagePlus,
  ShoppingBag,
  UploadCloud,
  RefreshCw,
  Plus,
  Pencil,
  Trash2,
} from "lucide-react";

export interface StockEntryComponentItem {
  id: string;
  entry_code: string;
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
  location: string;
  cabinet: string;
  shelf: string;
  unit_cost?: number | null;
  total_cost?: number | null;
  tax_rate?: number;
  gst_amount?: number;
  item_status?: string;
  remarks?: string;
  created_at: string;
}

export interface StockEntryTransaction {
  id: string;
  entry_code: string;
  entry_type: "manual" | "purchase" | "import" | string;
  reference: string;
  total_components: number;
  total_quantity: number;
  total_amount: number;
  entered_by: string;
  entered_by_name: string;
  entered_by_role?: string;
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
  remarks: string;
  created_at: string;
  can_edit?: boolean;
  can_delete?: boolean;
  items: StockEntryComponentItem[];
}

const ENTRY_TYPE_META: Record<
  string,
  { label: string; badgeClass: string; icon: React.ComponentType<{ className?: string }> }
> = {
  manual: {
    label: "Manual Entry",
    badgeClass: "bg-blue-50 text-blue-800 border-blue-200",
    icon: PackagePlus,
  },
  purchase: {
    label: "Purchase",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
    icon: ShoppingBag,
  },
  import: {
    label: "Import",
    badgeClass: "bg-indigo-50 text-indigo-800 border-indigo-200",
    icon: UploadCloud,
  },
};

function getEntryTypeMeta(entryType: string) {
  const key = String(entryType || "manual").toLowerCase();
  return (
    ENTRY_TYPE_META[key] || {
      label: entryType || "Manual",
      badgeClass: "bg-slate-100 text-slate-800 border-slate-200",
      icon: PackagePlus,
    }
  );
}

export const StockEntryHistory: React.FC = () => {
  const { user } = useAuth();
  const roleLower = String(user?.role || "").toLowerCase();
  const isAdmin = roleLower === "admin" || roleLower === "faculty";
  const cachedPreview = mockEngine.getStockEntriesPreview();
  const initialCachedItems: StockEntryTransaction[] = Array.isArray(cachedPreview?.items)
    ? (cachedPreview.items as StockEntryTransaction[]).slice(0, 10)
    : [];
  const [cachedAllItems, setCachedAllItems] = useState<StockEntryTransaction[]>(
    Array.isArray(cachedPreview?.items) ? (cachedPreview.items as StockEntryTransaction[]) : [],
  );
  const [isFullyCached, setIsFullyCached] = useState<boolean>(Boolean(cachedPreview?.fullyLoaded));
  const [entries, setEntries] = useState<StockEntryTransaction[]>(initialCachedItems);
  const [loading, setLoading] = useState(!cachedPreview?.fullyLoaded && initialCachedItems.length === 0);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isEngineSyncing, setIsEngineSyncing] = useState<boolean>(mockEngine.getSyncState().isSyncing);

  const [searchQuery, setSearchQuery] = useState("");
  const [entryTypeFilter, setEntryTypeFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(
    cachedPreview?.total ? Math.max(1, Math.ceil(Number(cachedPreview.total) / 10)) : 1,
  );
  const [totalItems, setTotalItems] = useState(Number(cachedPreview?.total ?? initialCachedItems.length));
  const pageSize = 10;

  const [selectedEntry, setSelectedEntry] = useState<StockEntryTransaction | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Add / Edit / Delete Stock Entry state
  const [showAddModal, setShowAddModal] = useState(false);
  const [addIdempotencyKey, setAddIdempotencyKey] = useState("");
  const [addSaving, setAddSaving] = useState(false);
  const [addForm, setAddForm] = useState({
    component_id: "",
    quantity: 1,
    reference_number: "",
    supplier_name: "",
    invoice_number: "",
    entry_date: new Date().toISOString().slice(0, 10),
    remarks: "",
  });

  const [editingEntry, setEditingEntry] = useState<StockEntryTransaction | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [editForm, setEditForm] = useState({
    quantity: 1,
    reference_number: "",
    supplier_name: "",
    invoice_number: "",
    entry_date: "",
    remarks: "",
  });
  const [editLineItems, setEditLineItems] = useState<Array<{
    id: string;
    component_id: string;
    component_name: string;
    sku: string;
    component_category: string;
    hsn_code: string;
    manufacturer: string;
    model_number: string;
    description: string;
    quantity: number;
    orig_quantity: number;
    unit: string;
    min_stock: number;
    unit_cost: number;
    tax_rate: number;
    location: string;
    image_url: string;
  }>>([]);

  const [deleteTarget, setDeleteTarget] = useState<StockEntryTransaction | null>(null);
  const [deleteScope, setDeleteScope] = useState<"batch" | "item">("batch");
  const [deleteItemId, setDeleteItemId] = useState<string>("");
  const [deleteBlockers, setDeleteBlockers] = useState<Array<{ component_name: string; reason: string }> | null>(null);
  const [deleteErrorMsg, setDeleteErrorMsg] = useState<string | null>(null);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [editIdempotencyKey, setEditIdempotencyKey] = useState<string>("");
  const [manualDeletePreview, setManualDeletePreview] = useState<{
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
  } | null>(null);
  const [manualPreviewLoading, setManualPreviewLoading] = useState(false);
  const [showCorrectionPanel, setShowCorrectionPanel] = useState(false);
  const [correctionType, setCorrectionType] = useState<"reverse_available" | "reconcile_unavailable">("reverse_available");
  const [correctionQty, setCorrectionQty] = useState<number>(0);
  const [correctionReason, setCorrectionReason] = useState<string>("");
  const [correctionSubmitting, setCorrectionSubmitting] = useState(false);
  const [deletePreview, setDeletePreview] = useState<{
    can_delete: boolean;
    total_components: number;
    stock_to_reverse: number;
    shared_components: Array<{ component_id: string; component_name: string; reasons: string[] }>;
    exclusive_components_count: number;
    blockers: Array<{ component_id: string | null; component_name: string; reason: string }>;
  } | null>(null);
  const deletePreviewAbortRef = React.useRef<AbortController | null>(null);

  const fetchSeqRef = React.useRef(0);
  const abortRef = React.useRef<AbortController | null>(null);
  const entriesCountRef = React.useRef(initialCachedItems.length);

  useEscapeKey(() => setSelectedEntry(null), !!selectedEntry);
  useEscapeKey(() => { if (!addSaving) setShowAddModal(false); }, showAddModal);
  useEscapeKey(() => { if (!editSaving) setEditingEntry(null); }, !!editingEntry);

  const allComponents = useMemo(
    () => mockEngine.getComponents().filter((c) => c.is_active !== false),
    [cachedAllItems, entries],
  );
  const componentLabelMap = useMemo(() => {
    const map = new Map<string, (typeof allComponents)[number]>();
    for (const c of allComponents) {
      const code = c.sku || `COMP-${String(c.id).slice(0, 4).toUpperCase()}`;
      map.set(`${c.name} (${code})`, c);
    }
    return map;
  }, [allComponents]);
  const componentOptions = useMemo(() => Array.from(componentLabelMap.keys()).sort(), [componentLabelMap]);
  const selectedAddComponent = useMemo(
    () => allComponents.find((c) => c.id === addForm.component_id) || null,
    [allComponents, addForm.component_id],
  );

  const categories = Array.from(
    new Set(mockEngine.getComponents().map((c) => c.category).filter(Boolean)),
  ).sort();

  const applyLocalFilterAndPaginate = useCallback(
    (source: StockEntryTransaction[]) => {
      const q = searchQuery.trim().toLowerCase();
      const filtered = source.filter((tx) => {
        if (entryTypeFilter !== "all" && String(tx.entry_type || "").toLowerCase() !== entryTypeFilter) {
          return false;
        }
        if (categoryFilter !== "all") {
          const catLower = categoryFilter.toLowerCase();
          if (!(tx.items || []).some((it) => String(it.component_category || "").toLowerCase() === catLower)) {
            return false;
          }
        }
        const dateStr = String(tx.created_at || "").slice(0, 10);
        if (fromDate && (!dateStr || dateStr < fromDate)) return false;
        if (toDate && (!dateStr || dateStr > toDate)) return false;
        if (q) {
          const hay = [
            tx.entry_code,
            tx.reference,
            tx.supplier_name,
            tx.purchase_reference,
            tx.invoice_number,
            tx.import_filename,
            tx.import_job_id,
            tx.entered_by_name,
            ...(tx.items || []).flatMap((it) => [it.component_name, it.component_code, it.component_category, it.hsn_code]),
          ]
            .map((v) => String(v || "").toLowerCase())
            .join(" ");
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      const nextTotal = filtered.length;
      const nextTotalPages = Math.max(1, Math.ceil(nextTotal / pageSize));
      const safePage = Math.min(page, nextTotalPages);
      const slice = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);
      entriesCountRef.current = slice.length;
      setEntries(slice);
      setTotalItems(nextTotal);
      setTotalPages(nextTotalPages);
    },
    [page, searchQuery, entryTypeFilter, categoryFilter, fromDate, toDate],
  );

  const fetchEntries = useCallback(async (isBackground = false) => {
    const seq = ++fetchSeqRef.current;
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;

    if (!isBackground) {
      setLoading(true);
      if (entriesCountRef.current > 0) {
        setRefreshing(true);
      }
    }
    setError(null);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        limit: String(pageSize),
      });
      if (searchQuery.trim()) qs.set("search", searchQuery.trim());
      if (entryTypeFilter !== "all") qs.set("entry_type", entryTypeFilter);
      if (categoryFilter !== "all") qs.set("category", categoryFilter);
      if (fromDate) qs.set("from_date", fromDate);
      if (toDate) qs.set("to_date", toDate);

      const res = await apiRequest(`/api/stock-entries?${qs.toString()}`, {
        signal: controller.signal,
      });
      if (seq !== fetchSeqRef.current) return;
      const nextItems = Array.isArray(res?.items) ? res.items : [];
      entriesCountRef.current = nextItems.length;
      setEntries(nextItems);
      setTotalPages(Math.max(1, Number(res?.total_pages ?? 1)));
      setTotalItems(Number(res?.total ?? nextItems.length));
    } catch (err: any) {
      if (err?.name === "AbortError" || seq !== fetchSeqRef.current) return;
      setError(err?.message || "Failed to load stock entry history.");
      if (entriesCountRef.current === 0) {
        setEntries([]);
      }
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [page, searchQuery, entryTypeFilter, categoryFilter, fromDate, toDate]);

  useEffect(() => {
    if (isFullyCached) {
      applyLocalFilterAndPaginate(cachedAllItems);
      setLoading(false);
      return;
    }
    // Avoid duplicate /api/stock-entries calls while login-time syncWithD1 is already fetching it
    if (mockEngine.getSyncState().isSyncing) {
      setLoading(true);
      return;
    }
    const isUnfilteredFirstPage =
      page === 1 &&
      !searchQuery.trim() &&
      entryTypeFilter === "all" &&
      categoryFilter === "all" &&
      !fromDate &&
      !toDate;
    fetchEntries(isUnfilteredFirstPage && entriesCountRef.current > 0);
    return () => {
      abortRef.current?.abort();
    };
  }, [isFullyCached, cachedAllItems, applyLocalFilterAndPaginate, fetchEntries, page, searchQuery, entryTypeFilter, categoryFilter, fromDate, toDate]);

  useEffect(() => {
    return mockEngine.subscribe(() => {
      const syncState = mockEngine.getSyncState();
      setIsEngineSyncing(syncState.isSyncing);
      const latest = mockEngine.getStockEntriesPreview();
      if (latest?.fullyLoaded && Array.isArray(latest.items)) {
        setCachedAllItems(latest.items as StockEntryTransaction[]);
        setIsFullyCached(true);
        setLoading(false);
        setRefreshing(false);
      } else if (!syncState.isSyncing) {
        void fetchEntries(entriesCountRef.current > 0);
      }
    });
  }, [fetchEntries]);

  useEffect(() => {
    setPage(1);
  }, [searchQuery, entryTypeFilter, categoryFilter, fromDate, toDate]);

  useRealtimeSubscription(["stock_entries", "purchases", "inventory"], () => {
    if (!isFullyCached && !mockEngine.getSyncState().isSyncing) {
      void fetchEntries(true);
    }
  });

  const handleOpenDetails = async (entry: StockEntryTransaction) => {
    setSelectedEntry(entry);
    setDetailLoading(true);
    try {
      const fresh = await apiRequest(`/api/stock-entries/${encodeURIComponent(entry.id)}`);
      if (fresh && fresh.id) {
        setSelectedEntry(fresh as StockEntryTransaction);
      }
    } catch {
      // Keep row snapshot if single-transaction refresh fails
    } finally {
      setDetailLoading(false);
    }
  };

  const handleClearFilters = () => {
    setSearchQuery("");
    setEntryTypeFilter("all");
    setCategoryFilter("all");
    setFromDate("");
    setToDate("");
    setPage(1);
  };

  const hasActiveFilters = Boolean(
    searchQuery || entryTypeFilter !== "all" || categoryFilter !== "all" || fromDate || toDate,
  );

  const openAddStockEntry = () => {
    setAddIdempotencyKey(`se_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
    setAddForm({
      component_id: "",
      quantity: 1,
      reference_number: `MAN-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${Math.floor(100 + Math.random() * 900)}`,
      supplier_name: "",
      invoice_number: "",
      entry_date: new Date().toISOString().slice(0, 10),
      remarks: "",
    });
    setShowAddModal(true);
  };

  const handleSaveAddEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addSaving) return;
    if (!addForm.component_id) {
      toast.error("Please select a component.");
      return;
    }
    if (!Number.isInteger(Number(addForm.quantity)) || Number(addForm.quantity) <= 0) {
      toast.error("Quantity to add must be a positive whole number.");
      return;
    }
    if (!addForm.reference_number.trim()) {
      toast.error("Reference number is required.");
      return;
    }
    setAddSaving(true);
    try {
      await apiRequest("/api/stock-entries", {
        method: "POST",
        body: JSON.stringify({
          component_id: addForm.component_id,
          quantity: Number(addForm.quantity),
          reference_number: addForm.reference_number.trim(),
          supplier_name: addForm.supplier_name.trim(),
          invoice_number: addForm.invoice_number.trim(),
          entry_date: addForm.entry_date,
          remarks: addForm.remarks.trim(),
          idempotency_key: addIdempotencyKey,
        }),
      });
      toast.success("Stock entry added and inventory updated.");
      setShowAddModal(false);
      void mockEngine.syncWithD1(true).catch(() => {});
      await fetchEntries(false);
    } catch (err: any) {
      toast.error(err?.message || "Failed to add stock entry.");
    } finally {
      setAddSaving(false);
    }
  };

  const openEditStockEntry = (entry: StockEntryTransaction) => {
    setEditingEntry(entry);
    setEditIdempotencyKey(`se_upd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`);
    setEditForm({
      quantity: Math.max(1, Number(entry.total_quantity || 1)),
      reference_number: entry.reference || entry.entry_code || "",
      supplier_name: entry.supplier_name || "",
      invoice_number: entry.invoice_number || "",
      entry_date: String(entry.purchase_date || entry.created_at || "").slice(0, 10) || new Date().toISOString().slice(0, 10),
      remarks: entry.remarks || "",
    });
    setEditLineItems(
      (entry.items || []).map((it) => ({
        id: it.id,
        component_id: it.component_id || "",
        component_name: it.component_name || "",
        sku: it.sku || it.component_code || "",
        component_category: it.component_category || "General",
        hsn_code: it.hsn_code || "",
        manufacturer: it.manufacturer || "",
        model_number: it.model_number || "",
        description: it.description || "",
        quantity: Math.max(1, Number(it.quantity_entered || 1)),
        orig_quantity: Math.max(1, Number(it.quantity_entered || 1)),
        unit: it.unit || "pcs",
        min_stock: Number(it.min_stock ?? 0),
        unit_cost: Number(it.unit_cost ?? 0),
        tax_rate: Number(it.tax_rate ?? 0),
        location: it.location || [it.cabinet, it.shelf].filter(Boolean).join(", "),
        image_url: it.component_image_url || "",
      })),
    );
  };

  const handleSaveEditEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEntry || editSaving) return;
    setEditSaving(true);
    try {
      for (const li of editLineItems) {
        if (!li.component_name.trim()) throw new Error("Component name is required for every line item.");
        if (!Number.isInteger(Number(li.quantity)) || Number(li.quantity) <= 0) {
          throw new Error(`Quantity for '${li.component_name}' must be a positive whole number.`);
        }
        if (Number(li.unit_cost) < 0 || !Number.isFinite(Number(li.unit_cost))) {
          throw new Error(`Unit price for '${li.component_name}' cannot be negative.`);
        }
        if (Number(li.min_stock) < 0 || !Number.isFinite(Number(li.min_stock))) {
          throw new Error(`Minimum stock for '${li.component_name}' cannot be negative.`);
        }
        if (li.image_url.trim() && !/^(https?:\/\/|data:image\/|\/)/i.test(li.image_url.trim())) {
          throw new Error(`Invalid Image URL for '${li.component_name}'. Use https://, http://, /, or data:image/.`);
        }
      }

      if (editingEntry.entry_type === "purchase") {
        const poId = editingEntry.purchase_order_id || editingEntry.purchase_order_ids?.[0] || editingEntry.id.replace(/^po:/, "");
        if (!editForm.supplier_name.trim()) {
          throw new Error("Supplier name is required.");
        }
        await apiRequest(`/api/purchase-orders/${encodeURIComponent(poId)}`, {
          method: "PUT",
          timeout: 60000,
          body: JSON.stringify({
            idempotency_key: editIdempotencyKey,
            po_number: editForm.reference_number.trim() || editingEntry.reference,
            supplier_name: editForm.supplier_name.trim(),
            invoice_number: editForm.invoice_number.trim(),
            invoice_date: editForm.entry_date,
            purchased_at: editForm.entry_date,
            replace_line_items: true,
            line_items: editLineItems.map((li) => ({
              id: li.id,
              component_id: li.component_id || null,
              component_name: li.component_name.trim(),
              sku: li.sku.trim(),
              description: li.description.trim(),
              component_category: li.component_category.trim() || "General",
              hsn_code: li.hsn_code.trim(),
              manufacturer: li.manufacturer.trim(),
              model_number: li.model_number.trim(),
              min_stock: Number(li.min_stock || 0),
              image_url: li.image_url.trim(),
              quantity: Number(li.quantity),
              unit: li.unit.trim() || "pcs",
              unit_cost: Number(li.unit_cost || 0),
              tax_rate: Number(li.tax_rate || 0),
              location: li.location.trim(),
            })),
          }),
        });
        toast.success("Purchase entry updated and inventory synchronized.");
      } else if (editingEntry.entry_type === "import") {
        const histId = editingEntry.import_history_id || editingEntry.import_job_id || editingEntry.id.replace(/^imp:/, "");
        const changedItems = editLineItems.filter((li, idx) => {
          const orig = editingEntry.items[idx];
          return (
            !orig ||
            li.component_name.trim() !== (orig.component_name || "").trim() ||
            li.sku.trim() !== (orig.sku || orig.component_code || "").trim() ||
            li.component_category.trim() !== (orig.component_category || "General").trim() ||
            li.hsn_code.trim() !== (orig.hsn_code || "").trim() ||
            li.manufacturer.trim() !== (orig.manufacturer || "").trim() ||
            li.model_number.trim() !== (orig.model_number || "").trim() ||
            li.description.trim() !== (orig.description || "").trim() ||
            Number(li.quantity) !== Number(orig.quantity_entered || 0) ||
            Number(li.min_stock) !== Number(orig.min_stock ?? 0) ||
            li.unit.trim() !== (orig.unit || "pcs").trim() ||
            Number(li.unit_cost) !== Number(orig.unit_cost ?? 0) ||
            li.location.trim() !== (orig.location || "").trim() ||
            li.image_url.trim() !== (orig.component_image_url || "").trim()
          );
        });
        if (changedItems.length === 0) {
          toast.info("No item changes detected.");
          setEditingEntry(null);
          return;
        }
        for (const li of changedItems) {
          await apiRequest(`/api/imports/history/${encodeURIComponent(histId)}/items/${encodeURIComponent(li.id)}`, {
            method: "PUT",
            timeout: 60000,
            body: JSON.stringify({
              component_name: li.component_name.trim(),
              sku: li.sku.trim(),
              category: li.component_category.trim() || "General",
              hsn_code: li.hsn_code.trim(),
              manufacturer: li.manufacturer.trim(),
              model_number: li.model_number.trim(),
              description: li.description.trim(),
              quantity_added: Number(li.quantity),
              min_stock: Number(li.min_stock || 0),
              unit: li.unit.trim() || "pcs",
              unit_cost: Number.isFinite(Number(li.unit_cost)) ? Number(li.unit_cost) : null,
              location: li.location.trim(),
              image_url: li.image_url.trim(),
            }),
          });
        }
        toast.success("Imported line items updated and inventory synchronized.");
      } else {
        const primaryItem = editLineItems[0];
        const qtyVal = primaryItem ? Number(primaryItem.quantity) : Number(editForm.quantity);
        if (!Number.isInteger(qtyVal) || qtyVal <= 0) {
          throw new Error("Quantity must be a positive whole number.");
        }
        if (!editForm.reference_number.trim()) {
          throw new Error("Reference number is required.");
        }
        await apiRequest(`/api/stock-entries/${encodeURIComponent(editingEntry.id)}`, {
          method: "PUT",
          timeout: 60000,
          body: JSON.stringify({
            quantity: qtyVal,
            reference_number: editForm.reference_number.trim(),
            supplier_name: editForm.supplier_name.trim(),
            invoice_number: editForm.invoice_number.trim(),
            entry_date: editForm.entry_date,
            remarks: editForm.remarks.trim(),
            component_name: primaryItem?.component_name.trim(),
            sku: primaryItem?.sku.trim(),
            category: primaryItem?.component_category.trim() || "General",
            description: primaryItem?.description.trim(),
            manufacturer: primaryItem?.manufacturer.trim(),
            model_number: primaryItem?.model_number.trim(),
            unit: primaryItem?.unit.trim() || "pcs",
            min_stock: primaryItem ? Number(primaryItem.min_stock || 0) : undefined,
            unit_cost: primaryItem ? Number(primaryItem.unit_cost || 0) : undefined,
            location: primaryItem?.location.trim(),
            image_url: primaryItem?.image_url.trim(),
          }),
        });
        toast.success("Stock entry updated and inventory adjusted.");
      }
      setEditingEntry(null);
      void mockEngine.syncWithD1(true).catch(() => {});
      await fetchEntries(false);
    } catch (err: any) {
      toast.error(err?.message || "Failed to update stock entry.");
    } finally {
      setEditSaving(false);
    }
  };

  const openDeleteStockEntry = (entry: StockEntryTransaction) => {
    deletePreviewAbortRef.current?.abort();
    setDeleteTarget(entry);
    setDeleteScope("batch");
    setDeleteItemId(entry.items?.[0]?.id || "");
    setDeleteBlockers(null);
    setDeleteErrorMsg(null);
    setDeletePreview(null);
    setManualDeletePreview(null);
    setManualPreviewLoading(false);
    setShowCorrectionPanel(false);
    setCorrectionReason("");
    setCorrectionSubmitting(false);

    if (entry.entry_type === "import") {
      const histId = entry.import_history_id || entry.import_job_id || entry.id.replace(/^imp:/, "");
      const controller = new AbortController();
      deletePreviewAbortRef.current = controller;
      void apiRequest(`/api/imports/history/${encodeURIComponent(histId)}/delete-preview`, {
        signal: controller.signal,
      })
        .then((res) => {
          if (controller.signal.aborted) return;
          setDeletePreview(res);
          if (Array.isArray(res?.blockers) && res.blockers.length > 0) {
            setDeleteBlockers(res.blockers);
            setDeleteErrorMsg(`Cannot safely delete batch: ${res.blockers[0].component_name} — ${res.blockers[0].reason}`);
          }
        })
        .catch(() => {
          // Ignore preview failure; delete endpoint performs authoritative validation
        });
    } else if (entry.entry_type === "manual" && (entry.id.startsWith("stx:") || entry.id.startsWith("manual:"))) {
      const controller = new AbortController();
      deletePreviewAbortRef.current = controller;
      setManualPreviewLoading(true);
      void apiRequest(`/api/stock-entries/${encodeURIComponent(entry.id)}/delete-preview`, {
        signal: controller.signal,
      })
        .then((res) => {
          if (controller.signal.aborted) return;
          setManualDeletePreview(res);
          if (!res.can_delete) {
            setDeleteErrorMsg(res.reason || "Cannot delete stock entry: units are borrowed or unavailable.");
            const defaultType = res.reversible_quantity > 0 ? "reverse_available" : "reconcile_unavailable";
            setCorrectionType(defaultType);
            setCorrectionQty(defaultType === "reverse_available" ? res.reversible_quantity : res.unavailable_quantity);
          }
        })
        .catch(() => {
          // Authoritative validation still runs on submit
        })
        .finally(() => {
          if (!controller.signal.aborted) setManualPreviewLoading(false);
        });
    }
  };

  const isDeleteBlocked =
    Boolean(deleteErrorMsg) ||
    Boolean(deleteBlockers && deleteBlockers.length > 0) ||
    (deleteTarget?.entry_type === "manual" && manualDeletePreview !== null && !manualDeletePreview.can_delete);

  const handleConfirmDeleteEntry = async () => {
    if (!deleteTarget || deleteSubmitting || isDeleteBlocked || manualPreviewLoading) return;
    setDeleteSubmitting(true);
    setDeleteBlockers(null);
    setDeleteErrorMsg(null);
    try {
      let reversedUnits = deleteTarget.total_quantity;
      if (deleteTarget.entry_type === "purchase") {
        const poIds =
          deleteTarget.purchase_order_ids && deleteTarget.purchase_order_ids.length > 0
            ? deleteTarget.purchase_order_ids
            : [deleteTarget.purchase_order_id || deleteTarget.id.replace(/^po:/, "")];
        for (const pid of poIds) {
          await apiRequest(`/api/purchase-orders/${encodeURIComponent(pid)}`, { method: "DELETE", timeout: 60000 });
        }
      } else if (deleteTarget.entry_type === "import") {
        const histId = deleteTarget.import_history_id || deleteTarget.import_job_id || deleteTarget.id.replace(/^imp:/, "");
        const url =
          deleteScope === "item" && deleteItemId
            ? `/api/imports/history/${encodeURIComponent(histId)}/items/${encodeURIComponent(deleteItemId)}`
            : `/api/imports/history/${encodeURIComponent(histId)}?purge=true`;
        const res = await apiRequest(url, { method: "DELETE", timeout: 60000 });
        if (typeof res?.stock_reversed === "number") reversedUnits = res.stock_reversed;
      } else {
        const res = await apiRequest(`/api/stock-entries/${encodeURIComponent(deleteTarget.id)}`, {
          method: "DELETE",
          timeout: 60000,
        });
        if (typeof res?.stock_reversed === "number") reversedUnits = res.stock_reversed;
      }
      toast.success(`Stock entry deleted (-${reversedUnits} units adjusted).`);
      if (selectedEntry?.id === deleteTarget.id) setSelectedEntry(null);
      setDeleteTarget(null);
      void mockEngine.syncWithD1(true).catch(() => {});
      await fetchEntries(false);
    } catch (err: any) {
      if (err?.status === 409 && Array.isArray(err?.data?.blockers)) {
        setDeleteBlockers(err.data.blockers);
        setDeleteErrorMsg(err?.data?.detail || err?.message);
      } else if (err?.data?.availability) {
        setManualDeletePreview(err.data.availability);
        setDeleteErrorMsg(err?.data?.detail || err?.message);
        const avail = err.data.availability;
        const defaultType = avail.reversible_quantity > 0 ? "reverse_available" : "reconcile_unavailable";
        setCorrectionType(defaultType);
        setCorrectionQty(defaultType === "reverse_available" ? avail.reversible_quantity : avail.unavailable_quantity);
      } else {
        setDeleteErrorMsg(err?.message || "Failed to delete stock entry.");
        toast.error(err?.message || "Failed to delete stock entry.");
      }
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const handleSafeStockCorrection = async () => {
    if (!deleteTarget || correctionSubmitting || !manualDeletePreview) return;
    const trimmedReason = correctionReason.trim();
    if (!trimmedReason) {
      toast.error("Please enter a reason for the stock correction.");
      return;
    }
    const maxQty =
      correctionType === "reverse_available"
        ? manualDeletePreview.reversible_quantity
        : manualDeletePreview.unavailable_quantity;
    if (!Number.isInteger(correctionQty) || correctionQty <= 0 || correctionQty > maxQty) {
      toast.error(`Correction quantity must be between 1 and ${maxQty}.`);
      return;
    }
    setCorrectionSubmitting(true);
    try {
      const res = await apiRequest(`/api/stock-entries/${encodeURIComponent(deleteTarget.id)}/correct`, {
        method: "POST",
        body: JSON.stringify({
          correction_type: correctionType,
          quantity: correctionQty,
          reason: trimmedReason,
        }),
        timeout: 60000,
      });
      toast.success(`Safe stock correction applied (-${res.adjusted_quantity ?? correctionQty} units).`);
      if (selectedEntry?.id === deleteTarget.id) setSelectedEntry(null);
      setDeleteTarget(null);
      void mockEngine.syncWithD1(true).catch(() => {});
      await fetchEntries(false);
    } catch (err: any) {
      if (err?.data?.availability) {
        setManualDeletePreview(err.data.availability);
        setDeleteErrorMsg(err?.data?.detail || err?.message);
      }
      toast.error(err?.message || "Failed to apply stock correction.");
    } finally {
      setCorrectionSubmitting(false);
    }
  };

  const handleArchiveBlockedImport = async () => {
    if (!deleteTarget || deleteTarget.entry_type !== "import" || deleteSubmitting) return;
    setDeleteSubmitting(true);
    try {
      const histId = deleteTarget.import_history_id || deleteTarget.import_job_id || deleteTarget.id.replace(/^imp:/, "");
      await apiRequest(`/api/imports/history/${encodeURIComponent(histId)}/archive`, { method: "POST" });
      toast.success("Import batch archived safely without altering dependent history.");
      setDeleteTarget(null);
      void mockEngine.syncWithD1(true).catch(() => {});
      await fetchEntries(false);
    } catch (err: any) {
      toast.error(err?.message || "Failed to archive import batch.");
    } finally {
      setDeleteSubmitting(false);
    }
  };

  return (
    <div className="space-y-6 min-w-0">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-[#111827] tracking-tight flex items-center gap-2.5">
            <History className="w-6 h-6 text-[#1D4ED8] shrink-0" aria-hidden="true" />
            <span>History – Stock Entry</span>
          </h1>
          <p className="text-xs text-gray-700 mt-1">
            Transaction-level audit trail for stock purchases, manual inventory entries, and CSV/Excel imports.
          </p>
        </div>
        <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
          <button
            type="button"
            onClick={openAddStockEntry}
            className="px-4 py-2 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-semibold flex items-center gap-1.5 transition-colors shadow-sm"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Stock Entry</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setError(null);
              if (isFullyCached) {
                setLoading(true);
                setRefreshing(true);
                void mockEngine.syncWithD1(true).finally(() => {
                  setLoading(false);
                  setRefreshing(false);
                });
              } else {
                void fetchEntries(false);
              }
            }}
            disabled={loading || refreshing}
            className="px-4 py-2 rounded-xl bg-white hover:bg-slate-50 border border-[#E5E7EB] text-xs font-semibold text-[#111827] flex items-center gap-2 transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading || refreshing ? "animate-spin" : ""}`} />
            <span>{loading || refreshing ? "Refreshing..." : "Refresh"}</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="p-4 rounded-xl bg-white border border-[#111827]/8 shadow-card space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3">
          <div className="relative sm:col-span-2 lg:col-span-4 min-w-0">
            <Search className="w-4 h-4 text-[#4B5565] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search entry ID, component, code, supplier, reference, or user..."
              aria-label="Search stock entry history"
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-[#E5E7EB] text-xs text-[#111827] focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>

          <div className="relative lg:col-span-2 min-w-0">
            <Filter className="w-3.5 h-3.5 text-[#4B5565] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <select
              value={entryTypeFilter}
              onChange={(e) => setEntryTypeFilter(e.target.value)}
              aria-label="Filter by entry type"
              className="w-full pl-8 pr-3 py-2 rounded-xl border border-[#E5E7EB] text-xs text-[#111827] bg-white focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="all">All Entry Types</option>
              <option value="purchase">Purchase</option>
              <option value="manual">Manual Entry</option>
            </select>
          </div>

          <div className="lg:col-span-2 min-w-0">
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filter by category"
              className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] text-xs text-[#111827] bg-white focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="all">All Categories</option>
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2 lg:col-span-4 grid grid-cols-1 sm:grid-cols-2 gap-2 min-w-0">
            <div className="relative min-w-0">
              <Calendar className="w-3.5 h-3.5 text-[#4B5565] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                aria-label="From date"
                title="From date"
                className="w-full min-w-0 pl-8 pr-2 py-2 rounded-xl border border-[#E5E7EB] text-xs text-[#111827] focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
            <div className="relative min-w-0">
              <Calendar className="w-3.5 h-3.5 text-[#4B5565] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                aria-label="To date"
                title="To date"
                className="w-full min-w-0 pl-8 pr-2 py-2 rounded-xl border border-[#E5E7EB] text-xs text-[#111827] focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
          </div>
        </div>

        {hasActiveFilters && (
          <div className="flex items-center justify-between pt-1">
            <p className="text-[11px] text-gray-600">
              Showing {totalItems} matching {totalItems === 1 ? "transaction" : "transactions"}
            </p>
            <button
              type="button"
              onClick={handleClearFilters}
              className="text-xs font-semibold text-[#1D4ED8] hover:underline"
            >
              Clear Filters
            </button>
          </div>
        )}
      </div>

      {/* Mobile Stock Entry Cards (< md) */}
      <div className="md:hidden space-y-3">
        {entries.length === 0 && !(loading || refreshing || (!isFullyCached && isEngineSyncing)) ? (
          <div className="rounded-xl bg-white border border-[#111827]/8 p-6 text-center text-xs text-[#4B5565]">
            No stock entry records found
          </div>
        ) : (
          <>
            {entries.map((entry) => {
              const meta = getEntryTypeMeta(entry.entry_type);
              return (
                <div
                  key={entry.id}
                  className="bg-white rounded-xl border border-[#111827]/8 p-3.5 shadow-card space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-[#0B1F4A]">
                      {entry.entry_code}
                    </span>
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${meta.badgeClass}`}>
                      {meta.label}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <p className="text-[10px] text-[#4B5565]">Components</p>
                      <p className="font-semibold text-[#111827] tabular-nums">{entry.total_components ?? 1}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-[#4B5565]">Total Quantity</p>
                      <p className="font-mono font-semibold text-[#16A34A] tabular-nums">+{entry.total_quantity}</p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-2 border-t border-[#111827]/6">
                    <button
                      type="button"
                      onClick={() => handleOpenDetails(entry)}
                      className="flex-1 min-h-[44px] px-3 py-1.5 rounded-lg bg-[#EFF6FF] text-[#0B1F4A] text-xs font-semibold flex items-center justify-center gap-1"
                    >
                      <Eye className="w-3.5 h-3.5" /> View Details
                    </button>
                  </div>
                </div>
              );
            })}
            <div className="rounded-xl bg-white border border-[#111827]/8 shadow-card overflow-hidden">
              <PaginationBar
                currentPage={page}
                totalPages={totalPages}
                totalItems={totalItems}
                pageSize={pageSize}
                onPrev={() => setPage((p) => Math.max(1, p - 1))}
                onNext={() => setPage((p) => Math.min(totalPages, p + 1))}
                itemLabel="transactions"
              />
            </div>
          </>
        )}
      </div>

      {/* Grouped Transaction Table (>= md) */}
      <div className="hidden md:block rounded-xl bg-white border border-[#111827]/8 shadow-card overflow-hidden">
        {(loading || refreshing || (!isFullyCached && isEngineSyncing)) && (
          <div className="px-4 py-2 bg-[#F8FAFC] border-b border-[#E5E7EB] flex items-center gap-2 text-[11px] font-medium text-[#1D4ED8]">
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>Loading stock entry records...</span>
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F9FAFB] text-[10px] font-bold uppercase tracking-wider text-gray-700">
                <th className="py-3.5 px-4">Entry ID</th>
                <th className="py-3.5 px-4">Entry Type</th>
                <th className="py-3.5 px-4">Reference</th>
                <th className="py-3.5 px-4 text-right">Total Components</th>
                <th className="py-3.5 px-4 text-right">Total Quantity</th>
                <th className="py-3.5 px-4">Entered By</th>
                <th className="py-3.5 px-4">Entry Date</th>
                <th className="py-3.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB] text-xs">
              {loading || refreshing || (!isFullyCached && isEngineSyncing && entries.length === 0) ? (
                Array.from({ length: 6 }).map((_, idx) => (
                  <tr key={`skeleton-${idx}`} className="animate-pulse" aria-hidden="true">
                    <td className="py-3.5 px-4">
                      <div className="h-4 w-24 rounded bg-slate-200" />
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="h-5 w-20 rounded-full bg-slate-200" />
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="h-4 w-28 rounded bg-slate-200" />
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="h-4 w-8 rounded bg-slate-200 ml-auto" />
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="h-4 w-12 rounded bg-slate-200 ml-auto" />
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="h-4 w-24 rounded bg-slate-200" />
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="h-4 w-32 rounded bg-slate-200" />
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="h-7 w-7 rounded-xl bg-slate-200 ml-auto" />
                    </td>
                  </tr>
                ))
              ) : error && entries.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center space-y-2">
                    <p className="text-rose-700 font-semibold">{error}</p>
                    <button
                      type="button"
                      onClick={() => fetchEntries(false)}
                      className="px-4 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 text-xs font-semibold transition-colors"
                    >
                      Retry
                    </button>
                  </td>
                </tr>
              ) : entries.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-gray-600 space-y-2">
                    {hasActiveFilters ? (
                      <>
                        <p>No stock entries match your current search or filter criteria.</p>
                        <button
                          type="button"
                          onClick={handleClearFilters}
                          className="px-4 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#111827] text-xs font-semibold transition-colors"
                        >
                          Clear Filters
                        </button>
                      </>
                    ) : (
                      <p>No stock entry records found</p>
                    )}
                  </td>
                </tr>
              ) : (
                entries.map((entry) => {
                  const meta = getEntryTypeMeta(entry.entry_type);
                  const TypeIcon = meta.icon;
                  return (
                    <tr key={entry.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3.5 px-4 font-mono font-bold text-[#0B1F4A] whitespace-nowrap">
                        {entry.entry_code}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${meta.badgeClass}`}
                        >
                          <TypeIcon className="w-3 h-3" />
                          <span>{meta.label}</span>
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-gray-700 whitespace-nowrap">
                        {entry.reference || "—"}
                      </td>
                      <td className="py-3.5 px-4 text-right font-bold text-[#111827] whitespace-nowrap">
                        {entry.total_components}
                      </td>
                      <td className="py-3.5 px-4 text-right font-bold text-emerald-800 whitespace-nowrap">
                        +{entry.total_quantity}
                      </td>
                      <td className="py-3.5 px-4 text-gray-700">
                        {entry.entered_by_name || entry.entered_by || "—"}
                      </td>
                      <td className="py-3.5 px-4 text-gray-700 whitespace-nowrap">
                        {entry.created_at
                          ? new Date(entry.created_at).toLocaleString()
                          : "—"}
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleOpenDetails(entry)}
                            className="p-1.5 rounded-xl bg-slate-100 hover:bg-[#E6F0FF] text-[#0B1F4A] border border-slate-200 transition-colors"
                            title="View Details"
                            aria-label={`View details for ${entry.entry_code}`}
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          {isAdmin && entry.can_edit !== false && (
                            <button
                              type="button"
                              onClick={() => openEditStockEntry(entry)}
                              className="p-1.5 rounded-xl bg-slate-100 hover:bg-amber-50 text-amber-700 border border-slate-200 hover:border-amber-200 transition-colors"
                              title="Edit Stock Entry"
                              aria-label={`Edit ${entry.entry_code}`}
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {isAdmin && entry.can_delete !== false && (
                            <button
                              type="button"
                              onClick={() => openDeleteStockEntry(entry)}
                              className="p-1.5 rounded-xl bg-slate-100 hover:bg-red-50 text-red-700 border border-slate-200 hover:border-red-200 transition-colors"
                              title="Delete Stock Entry"
                              aria-label={`Delete ${entry.entry_code}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <PaginationBar
          currentPage={page}
          totalPages={totalPages}
          totalItems={totalItems}
          pageSize={pageSize}
          onPrev={() => setPage((p) => Math.max(1, p - 1))}
          onNext={() => setPage((p) => Math.min(totalPages, p + 1))}
          itemLabel="transactions"
        />
      </div>

      {/* Transaction Details Modal */}
      {selectedEntry && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm"
          onClick={() => setSelectedEntry(null)}
        >
          <div
            className="relative w-full max-w-4xl rounded-2xl bg-white border border-[#111827]/10 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E5E7EB]">
              <div className="flex items-center gap-3 min-w-0">
                <h2 className="text-lg font-bold text-[#111827] truncate">
                  Stock Entry {selectedEntry.entry_code}
                </h2>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-xs font-bold border shrink-0 ${
                    getEntryTypeMeta(selectedEntry.entry_type).badgeClass
                  }`}
                >
                  {getEntryTypeMeta(selectedEntry.entry_type).label}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEntry(null)}
                aria-label="Close stock entry details"
                className="p-1.5 rounded-lg text-[#4B5565] hover:text-[#111827] hover:bg-slate-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-6 text-xs">
              {detailLoading && (
                <p className="text-xs text-[#4B5565]">Refreshing transaction details...</p>
              )}

              {/* Organized Details by Entry Type */}
              {selectedEntry.entry_type === "purchase" && (
                <div>
                  <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#0B1F4A] mb-3">
                    Purchase Entry Details
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Entry ID</p>
                      <p className="font-mono font-bold text-[#111827] mt-1">{selectedEntry.entry_code}</p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Purchase Order Number</p>
                      <p className="font-mono font-bold text-[#0B1F4A] mt-1">{selectedEntry.purchase_reference || selectedEntry.reference || "—"}</p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Supplier Name</p>
                      <p className="font-semibold text-[#111827] mt-1">{selectedEntry.supplier_name || "—"}</p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Invoice Number / Ref</p>
                      <p className="font-mono font-semibold text-[#111827] mt-1">{selectedEntry.invoice_number || "—"}</p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Purchase Date</p>
                      <p className="font-mono font-semibold text-[#111827] mt-1">
                        {selectedEntry.purchase_date ? new Date(selectedEntry.purchase_date).toLocaleDateString() : "—"}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Entered By</p>
                      <p className="font-semibold text-[#111827] mt-1">
                        {selectedEntry.entered_by_name || selectedEntry.entered_by}
                        {selectedEntry.entered_by_role ? ` (${selectedEntry.entered_by_role})` : ""}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Entry Date &amp; Time</p>
                      <p className="font-mono text-[#111827] mt-1">
                        {selectedEntry.created_at ? new Date(selectedEntry.created_at).toLocaleString() : "—"}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Total Components / Qty</p>
                      <p className="font-mono font-bold text-[#111827] mt-1">
                        {selectedEntry.items?.length || selectedEntry.total_components} items (+{selectedEntry.total_quantity} units)
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#EFF6FF] border border-blue-200">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#1D4ED8]">Total Purchase Amount</p>
                      <p className="font-mono font-bold text-[#0B1F4A] text-sm mt-1">
                        ₹{Number(selectedEntry.total_amount || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {selectedEntry.entry_type === "manual" && (
                <div>
                  <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#0B1F4A] mb-3">
                    Manual Entry Details
                  </h3>
                  {(() => {
                    const m = selectedEntry.items?.[0];
                    return (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Entry ID</p>
                          <p className="font-mono font-bold text-[#111827] mt-1">{selectedEntry.entry_code}</p>
                        </div>
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Component Name</p>
                          <p className="font-semibold text-[#111827] mt-1">{m?.component_name || "—"}</p>
                        </div>
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Component Code / SKU</p>
                          <p className="font-mono font-semibold text-[#111827] mt-1">{m?.component_code || selectedEntry.reference || "—"}</p>
                        </div>
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Category / HSN</p>
                          <p className="font-medium text-[#111827] mt-1">
                            {m?.component_category || "—"} · HSN: <span className="font-mono">{m?.hsn_code || "—"}</span>
                          </p>
                        </div>
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Quantity Added</p>
                          <p className="font-mono font-bold text-emerald-700 mt-1">
                            +{m?.quantity_entered ?? selectedEntry.total_quantity} {m?.unit || "pcs"}
                          </p>
                        </div>
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Unit Cost</p>
                          <p className="font-mono font-semibold text-[#111827] mt-1">
                            {m?.unit_cost !== null && m?.unit_cost !== undefined ? `₹${Number(m.unit_cost).toFixed(2)}` : "—"}
                          </p>
                        </div>
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Cabinet / Shelf / Location</p>
                          <p className="text-[#111827] mt-1">
                            {[m?.cabinet, m?.shelf].filter(Boolean).join(" / ") || m?.location || "—"}
                          </p>
                        </div>
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Entered By</p>
                          <p className="font-semibold text-[#111827] mt-1">{selectedEntry.entered_by_name || selectedEntry.entered_by}</p>
                        </div>
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Entry Date &amp; Time</p>
                          <p className="font-mono text-[#111827] mt-1">
                            {selectedEntry.created_at ? new Date(selectedEntry.created_at).toLocaleString() : "—"}
                          </p>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}

              {selectedEntry.entry_type === "import" && (
                <div>
                  <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#0B1F4A] mb-3">
                    CSV / Excel Import Details
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Import Ref / Job ID</p>
                      <p className="font-mono font-bold text-[#111827] mt-1 break-all">{selectedEntry.import_job_id || selectedEntry.entry_code}</p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Original Filename</p>
                      <p className="font-mono font-semibold text-[#111827] mt-1 break-all">{selectedEntry.import_filename || selectedEntry.reference || "—"}</p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Import Date &amp; Time</p>
                      <p className="font-mono text-[#111827] mt-1">
                        {selectedEntry.created_at ? new Date(selectedEntry.created_at).toLocaleString() : "—"}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Imported By</p>
                      <p className="font-semibold text-[#111827] mt-1">{selectedEntry.entered_by_name || selectedEntry.entered_by}</p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">Row Breakdown (Total / New / Upd / Skip)</p>
                      <p className="font-mono font-semibold text-[#111827] mt-1">
                        {selectedEntry.total_rows ?? selectedEntry.total_components} /{" "}
                        <span className="text-emerald-700">{selectedEntry.imported_count ?? 0}</span> /{" "}
                        <span className="text-blue-700">{selectedEntry.updated_count ?? 0}</span> /{" "}
                        <span className="text-[#4B5565]">{selectedEntry.skipped_count ?? 0}</span>
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-800">Total Stock Added</p>
                      <p className="font-mono font-bold text-emerald-900 mt-1">+{selectedEntry.total_quantity} units</p>
                    </div>
                  </div>
                </div>
              )}

              {/* Component Details Table */}
              <div>
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#4B5565] mb-3">
                  Component Details ({selectedEntry.items?.length || selectedEntry.total_components})
                </h3>
                {selectedEntry.legacy_details_unavailable || (selectedEntry.items || []).length === 0 ? (
                  <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                    Details not available in historical records.
                  </div>
                ) : (
                  <div className="rounded-xl border border-[#E5E7EB] overflow-x-auto max-h-[360px] overflow-y-auto">
                    <table className="min-w-[1280px] w-full text-left border-collapse">
                      <thead className="sticky top-0 z-10 bg-[#F9FAFB]">
                        <tr className="border-b border-[#E5E7EB] text-[10px] font-bold uppercase tracking-wider text-gray-700">
                          <th className="py-2.5 px-3">Component</th>
                          <th className="py-2.5 px-3">Code / SKU</th>
                          <th className="py-2.5 px-3">Category</th>
                          <th className="py-2.5 px-3">HSN</th>
                          <th className="py-2.5 px-3">Mfg / Model</th>
                          <th className="py-2.5 px-3">Description</th>
                          <th className="py-2.5 px-3 text-right">Qty</th>
                          <th className="py-2.5 px-3">Unit</th>
                          <th className="py-2.5 px-3 text-right">Unit Price</th>
                          <th className="py-2.5 px-3 text-right">Total Price</th>
                          <th className="py-2.5 px-3 text-right">Prev Stock</th>
                          <th className="py-2.5 px-3 text-right">Updated Stock</th>
                          <th className="py-2.5 px-3 text-right">Min</th>
                          <th className="py-2.5 px-3">Storage</th>
                          <th className="py-2.5 px-3">Image URL</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E5E7EB] text-xs bg-white">
                        {(selectedEntry.items || []).map((item) => (
                          <tr key={item.id} className="hover:bg-slate-50/70 align-top">
                            <td className="py-2.5 px-3">
                              <div className="flex items-center gap-2">
                                <ComponentImage
                                  src={item.component_image_url}
                                  name={item.component_name || "Component"}
                                  className="w-8 h-8 rounded-lg bg-[#F6F7F9] border border-[#E5E7EB] shrink-0"
                                  imgClassName="w-full h-full object-contain"
                                  textClassName="text-[8px] font-semibold text-[#0B1F4A] line-clamp-2"
                                />
                                <div>
                                  <p className="font-semibold text-[#111827]">{item.component_name}</p>
                                  {selectedEntry.entry_type === "import" && item.item_status && (
                                    <span
                                      className={`inline-block mt-0.5 px-1.5 py-0.2 rounded text-[9px] font-bold uppercase ${
                                        item.item_status === "created"
                                          ? "bg-emerald-50 text-emerald-700"
                                          : "bg-blue-50 text-blue-700"
                                      }`}
                                    >
                                      {item.item_status}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-gray-700 whitespace-nowrap">
                              <div>{item.component_code || "—"}</div>
                              {item.sku && item.sku !== item.component_code && (
                                <div className="text-[10px] text-[#4B5565]">SKU: {item.sku}</div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-gray-700">{item.component_category || "—"}</td>
                            <td className="py-2.5 px-3 font-mono text-gray-600">{item.hsn_code || "—"}</td>
                            <td className="py-2.5 px-3 text-gray-700">
                              <div>{item.manufacturer || "—"}</div>
                              {item.model_number && <div className="text-[10px] font-mono text-[#4B5565]">{item.model_number}</div>}
                            </td>
                            <td className="py-2.5 px-3 text-gray-600 max-w-[200px]" title={item.description || ""}>
                              <span className="line-clamp-2">{item.description || "—"}</span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-800 whitespace-nowrap">+{item.quantity_entered}</td>
                            <td className="py-2.5 px-3 text-gray-600">{item.unit || "pcs"}</td>
                            <td className="py-2.5 px-3 text-right font-mono text-gray-800 whitespace-nowrap">
                              {item.unit_cost !== null && item.unit_cost !== undefined ? `₹${Number(item.unit_cost).toFixed(2)}` : "—"}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-semibold text-[#111827] whitespace-nowrap">
                              {item.total_cost !== null && item.total_cost !== undefined ? `₹${Number(item.total_cost).toFixed(2)}` : "—"}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono text-gray-700 whitespace-nowrap">{item.previous_stock}</td>
                            <td className="py-2.5 px-3 text-right font-mono font-bold text-[#111827] whitespace-nowrap">{item.updated_stock}</td>
                            <td className="py-2.5 px-3 text-right font-mono text-gray-600 whitespace-nowrap">{item.min_stock ?? "—"}</td>
                            <td className="py-2.5 px-3 text-gray-700">
                              {item.location || [item.cabinet, item.shelf].filter(Boolean).join(", ") || "—"}
                            </td>
                            <td className="py-2.5 px-3 text-gray-600 max-w-[160px] truncate" title={item.component_image_url || ""}>
                              {item.component_image_url ? (
                                <a href={item.component_image_url} target="_blank" rel="noreferrer" className="text-[#1D4ED8] hover:underline font-mono text-[10px]">
                                  {item.component_image_url}
                                </a>
                              ) : (
                                "—"
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Summary Footer */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="p-3 rounded-xl bg-slate-50 border border-[#E5E7EB]">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">
                    Total Components
                  </p>
                  <p className="text-base font-bold font-mono text-[#111827] mt-0.5">
                    {selectedEntry.items?.length || selectedEntry.total_components}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-800">
                    Total Quantity Added
                  </p>
                  <p className="text-base font-bold font-mono text-emerald-900 mt-0.5">
                    +{selectedEntry.total_quantity}
                  </p>
                </div>
                {selectedEntry.total_amount > 0 && (
                  <div className="p-3 rounded-xl bg-blue-50/70 border border-blue-200">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-blue-800">
                      Total Amount
                    </p>
                    <p className="text-base font-bold font-mono text-blue-900 mt-0.5">
                      ₹{selectedEntry.total_amount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                    </p>
                  </div>
                )}
              </div>
            </div>

            <div className="flex justify-end px-6 py-4 border-t border-[#E5E7EB] bg-[#F9FAFB]">
              <button
                type="button"
                onClick={() => setSelectedEntry(null)}
                className="px-4 py-2 rounded-xl border border-[#E5E7EB] bg-white hover:bg-slate-50 text-xs font-semibold text-[#111827] transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Stock Entry Modal */}
      {showAddModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm"
          onClick={() => { if (!addSaving) setShowAddModal(false); }}
        >
          <div
            className="relative w-full max-w-xl rounded-2xl bg-white border border-[#111827]/10 shadow-2xl overflow-hidden max-h-[92vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E5E7EB]">
              <h2 className="text-base font-bold text-[#111827] flex items-center gap-2">
                <PackagePlus className="w-4 h-4 text-[#1D4ED8]" />
                <span>Add Stock Entry</span>
              </h2>
              <button
                type="button"
                disabled={addSaving}
                onClick={() => setShowAddModal(false)}
                className="p-1.5 rounded-lg text-[#4B5565] hover:text-[#111827] hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveAddEntry} className="p-6 overflow-y-auto space-y-4 text-xs">
              <div>
                <SearchableSelect
                  id="add-stock-component"
                  label="Component Name *"
                  value={
                    selectedAddComponent
                      ? `${selectedAddComponent.name} (${selectedAddComponent.sku || `COMP-${String(selectedAddComponent.id).slice(0, 4).toUpperCase()}`})`
                      : ""
                  }
                  onChange={(label) => {
                    const matched = componentLabelMap.get(label);
                    setAddForm((prev) => ({ ...prev, component_id: matched?.id || "" }));
                  }}
                  options={componentOptions}
                  placeholder="Search and select a component..."
                  emptyMessage="No matching components found"
                />
              </div>

              {selectedAddComponent && (
                <div className="grid grid-cols-3 gap-2.5 p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                  <div>
                    <span className="text-[10px] font-bold uppercase text-[#4B5565] block">Component Code</span>
                    <span className="font-mono font-bold text-[#0B1F4A]">
                      {selectedAddComponent.sku || `COMP-${String(selectedAddComponent.id).slice(0, 4).toUpperCase()}`}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase text-[#4B5565] block">Category</span>
                    <span className="font-semibold text-[#111827]">{selectedAddComponent.category || "General"}</span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase text-[#4B5565] block">Available Stock</span>
                    <span className="font-mono font-bold text-emerald-700">
                      {selectedAddComponent.available_stock} {selectedAddComponent.unit || "pcs"}
                    </span>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Entry Type</label>
                  <input
                    type="text"
                    readOnly
                    value="Manual Entry"
                    className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-slate-50 text-gray-600 font-medium"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Quantity to Add *</label>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    required
                    value={addForm.quantity}
                    onChange={(e) => setAddForm((prev) => ({ ...prev, quantity: Number(e.target.value) }))}
                    className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] focus:outline-none focus:border-[#1D4ED8] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Reference Number *</label>
                  <input
                    type="text"
                    required
                    value={addForm.reference_number}
                    onChange={(e) => setAddForm((prev) => ({ ...prev, reference_number: e.target.value }))}
                    placeholder="e.g. MAN-2026-001"
                    className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] focus:outline-none focus:border-[#1D4ED8] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Entry Date *</label>
                  <input
                    type="date"
                    required
                    value={addForm.entry_date}
                    onChange={(e) => setAddForm((prev) => ({ ...prev, entry_date: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Supplier Name (optional)</label>
                  <input
                    type="text"
                    value={addForm.supplier_name}
                    onChange={(e) => setAddForm((prev) => ({ ...prev, supplier_name: e.target.value }))}
                    placeholder="Optional supplier"
                    className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Invoice Number (optional)</label>
                  <input
                    type="text"
                    value={addForm.invoice_number}
                    onChange={(e) => setAddForm((prev) => ({ ...prev, invoice_number: e.target.value }))}
                    placeholder="Optional invoice #"
                    className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] focus:outline-none focus:border-[#1D4ED8] font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-gray-700 mb-1">Remarks</label>
                <textarea
                  rows={2}
                  value={addForm.remarks}
                  onChange={(e) => setAddForm((prev) => ({ ...prev, remarks: e.target.value }))}
                  placeholder="Optional notes or reason for stock addition..."
                  className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>

              <div className="flex items-center justify-between text-[11px] text-[#4B5565] pt-1">
                <span>Entered By: <strong className="text-gray-800">{user?.full_name || user?.email || "Staff"}</strong></span>
                {selectedAddComponent && Number(addForm.quantity) > 0 && (
                  <span>
                    New Stock:{" "}
                    <strong className="text-emerald-700 font-mono">
                      {Number(selectedAddComponent.total_stock ?? 0) + Number(addForm.quantity)} {selectedAddComponent.unit || "pcs"}
                    </strong>
                  </span>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
                <button
                  type="button"
                  disabled={addSaving}
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 rounded-xl border border-[#E5E7EB] bg-white hover:bg-slate-50 text-xs font-semibold text-[#111827]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addSaving}
                  className="px-4 py-2 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] disabled:opacity-50 text-white text-xs font-semibold"
                >
                  {addSaving ? "Saving..." : "Save Stock Entry"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Stock Entry Modal */}
      {editingEntry && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm"
          onClick={() => { if (!editSaving) setEditingEntry(null); }}
        >
          <div
            className="relative w-full max-w-4xl rounded-2xl bg-white border border-[#111827]/10 shadow-2xl overflow-hidden max-h-[92vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E5E7EB]">
              <div className="flex items-center gap-2.5 min-w-0">
                <Pencil className="w-4 h-4 text-amber-600 shrink-0" />
                <h2 className="text-base font-bold text-[#111827] truncate">
                  Edit Stock Entry {editingEntry.entry_code}
                </h2>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${getEntryTypeMeta(editingEntry.entry_type).badgeClass}`}>
                  {getEntryTypeMeta(editingEntry.entry_type).label}
                </span>
              </div>
              <button
                type="button"
                disabled={editSaving}
                onClick={() => setEditingEntry(null)}
                className="p-1.5 rounded-lg text-[#4B5565] hover:text-[#111827] hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEditEntry} className="p-6 overflow-y-auto space-y-5 text-xs">
              {/* Entry Metadata */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 p-4 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB]">
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">
                    {editingEntry.entry_type === "purchase" ? "PO / Reference #" : "Reference Number *"}
                  </label>
                  <input
                    type="text"
                    required={editingEntry.entry_type === "manual"}
                    readOnly={editingEntry.entry_type === "import"}
                    value={editForm.reference_number}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, reference_number: e.target.value }))}
                    className={`w-full px-3 py-2 rounded-xl border border-[#E5E7EB] font-mono ${
                      editingEntry.entry_type === "import" ? "bg-slate-100 text-gray-600" : "bg-white focus:outline-none focus:border-[#1D4ED8]"
                    }`}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">
                    Supplier Name {editingEntry.entry_type === "purchase" ? "*" : ""}
                  </label>
                  <input
                    type="text"
                    required={editingEntry.entry_type === "purchase"}
                    value={editForm.supplier_name}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, supplier_name: e.target.value }))}
                    placeholder="Supplier / Vendor"
                    className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Invoice Number</label>
                  <input
                    type="text"
                    value={editForm.invoice_number}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, invoice_number: e.target.value }))}
                    placeholder="Invoice #"
                    className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white focus:outline-none focus:border-[#1D4ED8] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Entry / Purchase Date</label>
                  <input
                    type="date"
                    value={editForm.entry_date}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, entry_date: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
                {editingEntry.entry_type === "manual" && (
                  <div className="sm:col-span-2 lg:col-span-4">
                    <label className="block font-semibold text-gray-700 mb-1">Remarks / Notes</label>
                    <input
                      type="text"
                      value={editForm.remarks}
                      onChange={(e) => setEditForm((prev) => ({ ...prev, remarks: e.target.value }))}
                      placeholder="Remarks or notes..."
                      className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                )}
              </div>

              {/* Standardized Complete Line Items Editor */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-[#0B1F4A] uppercase text-[11px]">
                    Component &amp; Stock Details ({editLineItems.length} {editLineItems.length === 1 ? "item" : "items"})
                  </span>
                  <div className="flex items-center gap-4 text-[11px]">
                    <span className="text-gray-600">
                      Total Stock Delta:{" "}
                      <strong className="font-mono text-[#0B1F4A]">
                        {editLineItems.reduce((s, li) => s + (Number(li.quantity) - li.orig_quantity), 0) >= 0 ? "+" : ""}
                        {editLineItems.reduce((s, li) => s + (Number(li.quantity) - li.orig_quantity), 0)} units
                      </strong>
                    </span>
                    <span className="text-gray-600">
                      Total Value:{" "}
                      <strong className="font-mono text-emerald-700">
                        ₹
                        {editLineItems
                          .reduce((s, li) => {
                            const sub = Number(li.quantity) * Number(li.unit_cost || 0);
                            return s + sub * (1 + Math.max(0, Number(li.tax_rate || 0)) / 100);
                          }, 0)
                          .toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </strong>
                    </span>
                  </div>
                </div>

                <div className="space-y-3 max-h-[46vh] overflow-y-auto pr-1">
                  {editLineItems.map((li, idx) => {
                    const lineTotal = (Number(li.quantity) * Number(li.unit_cost || 0) * (1 + Math.max(0, Number(li.tax_rate || 0)) / 100)).toFixed(2);
                    const delta = Number(li.quantity) - li.orig_quantity;
                    return (
                      <div key={li.id || idx} className="p-4 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB] space-y-3">
                        <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#E5E7EB]">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <ComponentImage
                              src={li.image_url}
                              name={li.component_name || "Component"}
                              className="w-9 h-9 rounded-lg bg-white border border-[#E5E7EB] shrink-0"
                              imgClassName="w-full h-full object-contain"
                              textClassName="text-[8px] font-semibold text-[#0B1F4A] line-clamp-2"
                            />
                            <div className="min-w-0">
                              <p className="font-bold text-[#111827] truncate">
                                #{idx + 1} · {li.component_name || "Component"}
                              </p>
                              <p className="text-[10px] font-mono text-[#4B5565]">
                                ID: {li.component_id || li.id} · Delta: {delta >= 0 ? "+" : ""}{delta} · Line Total: ₹{lineTotal}
                              </p>
                            </div>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-semibold text-gray-600 mb-0.5">Component Name *</label>
                            <input
                              type="text"
                              required
                              value={li.component_name}
                              onChange={(e) =>
                                setEditLineItems((prev) => prev.map((row, i) => (i === idx ? { ...row, component_name: e.target.value } : row)))
                              }
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[#E5E7EB] bg-white text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-semibold text-gray-600 mb-0.5">Code / SKU</label>
                            <input
                              type="text"
                              value={li.sku}
                              onChange={(e) =>
                                setEditLineItems((prev) => prev.map((row, i) => (i === idx ? { ...row, sku: e.target.value } : row)))
                              }
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[#E5E7EB] bg-white text-xs font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-semibold text-gray-600 mb-0.5">Category</label>
                            <input
                              type="text"
                              value={li.component_category}
                              onChange={(e) =>
                                setEditLineItems((prev) => prev.map((row, i) => (i === idx ? { ...row, component_category: e.target.value } : row)))
                              }
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[#E5E7EB] bg-white text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-semibold text-gray-600 mb-0.5">HSN Code</label>
                            <input
                              type="text"
                              value={li.hsn_code}
                              onChange={(e) =>
                                setEditLineItems((prev) => prev.map((row, i) => (i === idx ? { ...row, hsn_code: e.target.value } : row)))
                              }
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[#E5E7EB] bg-white text-xs font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-semibold text-gray-600 mb-0.5">Manufacturer</label>
                            <input
                              type="text"
                              value={li.manufacturer}
                              onChange={(e) =>
                                setEditLineItems((prev) => prev.map((row, i) => (i === idx ? { ...row, manufacturer: e.target.value } : row)))
                              }
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[#E5E7EB] bg-white text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-semibold text-gray-600 mb-0.5">Model Number</label>
                            <input
                              type="text"
                              value={li.model_number}
                              onChange={(e) =>
                                setEditLineItems((prev) => prev.map((row, i) => (i === idx ? { ...row, model_number: e.target.value } : row)))
                              }
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[#E5E7EB] bg-white text-xs font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-semibold text-gray-600 mb-0.5">Storage Location</label>
                            <input
                              type="text"
                              value={li.location}
                              onChange={(e) =>
                                setEditLineItems((prev) => prev.map((row, i) => (i === idx ? { ...row, location: e.target.value } : row)))
                              }
                              placeholder="Cabinet, Shelf"
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[#E5E7EB] bg-white text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-semibold text-gray-600 mb-0.5">Quantity *</label>
                            <input
                              type="number"
                              min={1}
                              step={1}
                              required
                              value={li.quantity}
                              onChange={(e) =>
                                setEditLineItems((prev) => prev.map((row, i) => (i === idx ? { ...row, quantity: Number(e.target.value) } : row)))
                              }
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[#E5E7EB] bg-white text-xs font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-semibold text-gray-600 mb-0.5">Unit</label>
                            <input
                              type="text"
                              value={li.unit}
                              onChange={(e) =>
                                setEditLineItems((prev) => prev.map((row, i) => (i === idx ? { ...row, unit: e.target.value } : row)))
                              }
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[#E5E7EB] bg-white text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-semibold text-gray-600 mb-0.5">Unit Price (₹)</label>
                            <input
                              type="number"
                              min={0}
                              step="0.01"
                              value={li.unit_cost}
                              onChange={(e) =>
                                setEditLineItems((prev) => prev.map((row, i) => (i === idx ? { ...row, unit_cost: Number(e.target.value) } : row)))
                              }
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[#E5E7EB] bg-white text-xs font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-semibold text-gray-600 mb-0.5">Min Stock</label>
                            <input
                              type="number"
                              min={0}
                              step={1}
                              value={li.min_stock}
                              onChange={(e) =>
                                setEditLineItems((prev) => prev.map((row, i) => (i === idx ? { ...row, min_stock: Number(e.target.value) } : row)))
                              }
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[#E5E7EB] bg-white text-xs font-mono"
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-semibold text-gray-600 mb-0.5">Description</label>
                            <input
                              type="text"
                              value={li.description}
                              onChange={(e) =>
                                setEditLineItems((prev) => prev.map((row, i) => (i === idx ? { ...row, description: e.target.value } : row)))
                              }
                              placeholder="Component specifications / description"
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[#E5E7EB] bg-white text-xs"
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-semibold text-gray-600 mb-0.5">Image URL</label>
                            <input
                              type="text"
                              value={li.image_url}
                              onChange={(e) =>
                                setEditLineItems((prev) => prev.map((row, i) => (i === idx ? { ...row, image_url: e.target.value } : row)))
                              }
                              placeholder="https://..."
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[#E5E7EB] bg-white text-xs font-mono"
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
                <button
                  type="button"
                  disabled={editSaving}
                  onClick={() => setEditingEntry(null)}
                  className="px-4 py-2 rounded-xl border border-[#E5E7EB] bg-white hover:bg-slate-50 text-xs font-semibold text-[#111827]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editSaving}
                  className="px-4 py-2 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] disabled:opacity-50 text-white text-xs font-semibold"
                >
                  {editSaving ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Stock Entry Confirmation */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          onClick={() => { if (!deleteSubmitting) setDeleteTarget(null); }}
        >
          <div
            className="bg-white rounded-2xl border border-[#111827]/10 shadow-2xl w-full max-w-md overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-[#E5E7EB] flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#111827] flex items-center gap-2">
                <Trash2 className="w-4 h-4 text-red-600" />
                <span>Delete Stock Entry?</span>
              </h3>
              <button
                type="button"
                disabled={deleteSubmitting}
                onClick={() => setDeleteTarget(null)}
                className="p-1 text-[#4B5565] hover:text-gray-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-gray-700">
              <p className="text-red-700 font-medium">
                Warning: This stock entry and its associated transaction records will be permanently deleted and stock quantities will be reversed. This action cannot be undone.
              </p>
              <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB] space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-[#4B5565]">Entry Type</span>
                  <span className="font-semibold text-[#111827]">{getEntryTypeMeta(deleteTarget.entry_type).label}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#4B5565]">Entry Reference Number</span>
                  <span className="font-mono font-bold text-[#0B1F4A]">{deleteTarget.entry_code}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#4B5565]">Entry Date</span>
                  <span className="font-mono text-[#111827]">
                    {deleteTarget.created_at ? new Date(deleteTarget.created_at).toLocaleString() : "—"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#4B5565]">Associated Components</span>
                  <span className="font-mono font-semibold text-[#111827]">
                    {deleteScope === "item" && deleteTarget.entry_type === "import"
                      ? 1
                      : (deletePreview?.total_components ?? deleteTarget.total_components)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#4B5565]">Stock quantity to reverse</span>
                  <span className="font-mono font-semibold text-[#111827]">
                    {(() => {
                      const selectedItem =
                        deleteScope === "item"
                          ? deleteTarget.items.find((it) => it.id === deleteItemId)
                          : null;
                      const qtyToReverse = selectedItem
                        ? Number(selectedItem.quantity_entered || 0)
                        : Number(deletePreview?.stock_to_reverse ?? deleteTarget.total_quantity ?? 0);
                      return `${qtyToReverse.toLocaleString()} units`;
                    })()}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#4B5565]">Actual signed stock adjustment</span>
                  <span className="font-mono font-semibold text-red-700">
                    {(() => {
                      const selectedItem =
                        deleteScope === "item"
                          ? deleteTarget.items.find((it) => it.id === deleteItemId)
                          : null;
                      const qtyToReverse = selectedItem
                        ? Number(selectedItem.quantity_entered || 0)
                        : Number(deletePreview?.stock_to_reverse ?? deleteTarget.total_quantity ?? 0);
                      return `-${qtyToReverse.toLocaleString()} units`;
                    })()}
                  </span>
                </div>
              </div>

              {deleteTarget.entry_type === "import" && deleteScope === "batch" && deletePreview && deletePreview.shared_components.length > 0 && (
                <div className="p-3 rounded-xl bg-blue-50 border border-blue-200 text-blue-900 space-y-1.5">
                  <p className="font-semibold">
                    Shared components detected. These components will be retained because other transactions reference them. Only stock contributed by this import batch will be reversed.
                  </p>
                  <div className="grid grid-cols-2 gap-2 pt-1 text-[11px]">
                    <div>
                      <span className="text-blue-700">Shared components retained: </span>
                      <strong className="font-mono">{deletePreview.shared_components.length}</strong>
                    </div>
                    <div>
                      <span className="text-blue-700">Exclusively owned eligible for removal: </span>
                      <strong className="font-mono">{deletePreview.exclusive_components_count}</strong>
                    </div>
                  </div>
                </div>
              )}

              {deleteTarget.entry_type === "import" && deleteTarget.items.length > 0 && (
                <div className="space-y-2 pt-1">
                  <span className="block font-semibold text-gray-700">Deletion Scope</span>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setDeleteScope("batch")}
                      className={`px-3 py-2 rounded-xl border text-xs font-semibold ${
                        deleteScope === "batch"
                          ? "bg-[#0B1F4A] text-white border-[#0B1F4A]"
                          : "bg-white text-gray-700 border-[#E5E7EB]"
                      }`}
                    >
                      Entire Batch
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteScope("item")}
                      className={`px-3 py-2 rounded-xl border text-xs font-semibold ${
                        deleteScope === "item"
                          ? "bg-[#0B1F4A] text-white border-[#0B1F4A]"
                          : "bg-white text-gray-700 border-[#E5E7EB]"
                      }`}
                    >
                      Single Line Item
                    </button>
                  </div>
                  {deleteScope === "item" && (
                    <select
                      value={deleteItemId}
                      onChange={(e) => setDeleteItemId(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] text-xs bg-white"
                    >
                      {deleteTarget.items.map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.component_name} (-{it.quantity_entered} {it.unit || "pcs"})
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}

              {deleteTarget.entry_type === "manual" && (manualPreviewLoading || manualDeletePreview) && (
                <div className="p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#0B1F4A]">Live Stock Breakdown</span>
                    {manualPreviewLoading && <span className="text-[11px] text-[#4B5565]">Checking availability...</span>}
                  </div>
                  {manualDeletePreview && (
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="p-2 rounded-lg bg-white border border-[#E5E7EB]">
                        <div className="text-[10px] text-[#4B5565] uppercase">Available</div>
                        <div className="font-mono font-bold text-emerald-700">{manualDeletePreview.available_stock}</div>
                      </div>
                      <div className="p-2 rounded-lg bg-white border border-[#E5E7EB]">
                        <div className="text-[10px] text-[#4B5565] uppercase">Borrowed</div>
                        <div className="font-mono font-bold text-amber-700">{manualDeletePreview.borrowed_quantity}</div>
                      </div>
                      <div className="p-2 rounded-lg bg-white border border-[#E5E7EB]">
                        <div className="text-[10px] text-[#4B5565] uppercase">Unavailable</div>
                        <div className="font-mono font-bold text-red-700">{manualDeletePreview.unavailable_quantity}</div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {deleteErrorMsg && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 space-y-1.5">
                  <p className="font-semibold">Deletion blocked</p>
                  <p>{deleteErrorMsg}</p>
                  {manualDeletePreview?.required_action && (
                    <p className="text-[11px] text-amber-800 border-t border-amber-200 pt-1.5">
                      <strong>Required action:</strong> {manualDeletePreview.required_action}
                    </p>
                  )}
                </div>
              )}

              {deleteTarget.entry_type === "manual" && manualDeletePreview?.can_correct_stock && (
                <div className="p-3 rounded-xl bg-blue-50/70 border border-blue-200 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-blue-950">Safe Stock Correction</span>
                    <button
                      type="button"
                      onClick={() => setShowCorrectionPanel((v) => !v)}
                      className="text-[11px] font-semibold text-blue-700 hover:underline"
                    >
                      {showCorrectionPanel ? "Hide" : "Adjust Safely"}
                    </button>
                  </div>
                  {showCorrectionPanel && (
                    <div className="space-y-2 pt-1 border-t border-blue-200">
                      <div className="grid grid-cols-2 gap-2">
                        {manualDeletePreview.reversible_quantity > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setCorrectionType("reverse_available");
                              setCorrectionQty(manualDeletePreview.reversible_quantity);
                            }}
                            className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold ${
                              correctionType === "reverse_available"
                                ? "bg-[#0B1F4A] text-white border-[#0B1F4A]"
                                : "bg-white text-gray-700 border-[#E5E7EB]"
                            }`}
                          >
                            Reverse Available ({manualDeletePreview.reversible_quantity})
                          </button>
                        )}
                        {manualDeletePreview.unavailable_quantity > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setCorrectionType("reconcile_unavailable");
                              setCorrectionQty(manualDeletePreview.unavailable_quantity);
                            }}
                            className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold ${
                              correctionType === "reconcile_unavailable"
                                ? "bg-[#0B1F4A] text-white border-[#0B1F4A]"
                                : "bg-white text-gray-700 border-[#E5E7EB]"
                            }`}
                          >
                            Reconcile Unavailable ({manualDeletePreview.unavailable_quantity})
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-3 gap-2 items-center">
                        <label className="text-[11px] font-medium text-gray-700">Units to adjust</label>
                        <input
                          type="number"
                          min={1}
                          max={
                            correctionType === "reverse_available"
                              ? manualDeletePreview.reversible_quantity
                              : manualDeletePreview.unavailable_quantity
                          }
                          value={correctionQty}
                          onChange={(e) => setCorrectionQty(Math.max(1, Math.floor(Number(e.target.value) || 0)))}
                          className="col-span-2 px-2.5 py-1.5 rounded-lg border border-[#E5E7EB] bg-white text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-gray-700 mb-1">
                          Audit Reason <span className="text-red-600">*</span>
                        </label>
                        <input
                          type="text"
                          value={correctionReason}
                          onChange={(e) => setCorrectionReason(e.target.value)}
                          placeholder="e.g., Reverse unborrowed units / reconcile consumed stock"
                          className="w-full px-2.5 py-1.5 rounded-lg border border-[#E5E7EB] bg-white text-xs"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={correctionSubmitting || !correctionReason.trim()}
                        onClick={handleSafeStockCorrection}
                        className="w-full py-2 rounded-xl bg-[#0B1F4A] hover:bg-[#0B1F4A]/90 text-white text-xs font-semibold disabled:opacity-50"
                      >
                        {correctionSubmitting ? "Applying Correction..." : "Apply Safe Correction"}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="px-5 py-3 bg-[#F9FAFB] border-t border-[#E5E7EB] flex justify-end gap-2">
              <button
                type="button"
                disabled={deleteSubmitting || correctionSubmitting}
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-xl border border-[#E5E7EB] bg-white text-xs font-semibold text-[#111827]"
              >
                Cancel
              </button>
              {deleteBlockers && deleteTarget.entry_type === "import" ? (
                <button
                  type="button"
                  disabled={deleteSubmitting}
                  onClick={handleArchiveBlockedImport}
                  className="px-4 py-2 rounded-xl bg-[#0B1F4A] text-white text-xs font-semibold disabled:opacity-50"
                >
                  Archive Batch Instead
                </button>
              ) : (
                <button
                  type="button"
                  disabled={deleteSubmitting || manualPreviewLoading || correctionSubmitting || isDeleteBlocked}
                  onClick={handleConfirmDeleteEntry}
                  className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {deleteSubmitting ? "Deleting..." : isDeleteBlocked ? "Deletion Blocked" : "Permanently Delete"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
