import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { mockEngine } from "../../services/mockEngine";
import { useAuth } from "../../contexts/AuthContext";
import { formatDateOnly, parseUTCDate } from "../../utils/timestamp";
import { PurchaseOrder, PurchaseOrderLineItem, ComponentCategory } from "../../types";
import { ConfirmDialog } from "../../components/common/ConfirmDialog";
import { PaginationBar } from "../../components/common/PaginationBar";
import { toast } from "sonner";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { usePagination } from "../../hooks/usePagination";
import {
  ShoppingBag,
  Plus,
  Search,
  TrendingUp,
  DollarSign,
  CheckCircle2,
  Clock,
  XCircle,
  X,
  FileText,
  Eye,
  Edit3,
  Trash2,
} from "lucide-react";

type PurchaseStatusFilter = "all" | "delivered" | "processing" | "cancelled";

interface GroupedPurchaseOrder {
  groupKey: string;
  parentPoIds: string[];
  po_number: string;
  supplier_name: string;
  invoice_ref?: string;
  purchased_by: string;
  purchased_by_name: string;
  purchased_at: string;
  status: PurchaseOrder["status"];
  items: Array<PurchaseOrderLineItem & { parent_po_id: string }>;
  totalComponents: number;
  totalQuantity: number;
  totalAmount: number;
  storageSummary: string;
  legacyLineItemsUnavailable: boolean;
}

interface EditablePOLine {
  id: string;
  parent_po_id: string;
  component_id?: string | null;
  component_name: string;
  component_category: string;
  quantity: number;
  unit_cost: number;
  cabinet: string;
  shelf: string;
  location: string;
}

const getOrderStatus = (items: PurchaseOrder[]): PurchaseOrder["status"] => {
  const statuses = new Set(items.map((i) => i.status || "delivered"));
  if (statuses.has("processing")) return "processing";
  if (statuses.size === 1 && statuses.has("cancelled")) return "cancelled";
  return "delivered";
};

export const PurchaseOrders: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [purchases, setPurchases] = useState<PurchaseOrder[]>(
    mockEngine.getPurchases(),
  );
  const [components, setComponents] = useState(mockEngine.getComponents());

  React.useEffect(() => {
    setPurchases(mockEngine.getPurchases());
    setComponents(mockEngine.getComponents());
    mockEngine.syncWithD1(false);
    const unsub = mockEngine.subscribe(() => {
      setPurchases(mockEngine.getPurchases());
      setComponents(mockEngine.getComponents());
    });
    return unsub;
  }, []);

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<PurchaseStatusFilter>("all");
  const [showCreateModal, setShowCreateModal] = useState(false);

  // View / Edit / Delete state (grouped by Purchase Order)
  const [selectedDetailsGroupKey, setSelectedDetailsGroupKey] = useState<
    string | null
  >(null);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingGroup, setEditingGroup] =
    useState<GroupedPurchaseOrder | null>(null);
  const [editPoNumber, setEditPoNumber] = useState("");
  const [editPurchaseDate, setEditPurchaseDate] = useState("");
  const [editLines, setEditLines] = useState<EditablePOLine[]>([]);

  useEscapeKey(() => setShowCreateModal(false), showCreateModal);
  useEscapeKey(
    () => setSelectedDetailsGroupKey(null),
    selectedDetailsGroupKey !== null,
  );
  useEscapeKey(() => setShowEditModal(false), showEditModal);

  // Create Form State (Start empty so user enters their own data manually)
  const [selectedComponentId, setSelectedComponentId] =
    useState<string>("custom");
  const [customComponentName, setCustomComponentName] = useState("");
  const [supplierName, setSupplierName] = useState("");
  const [category, setCategory] =
    useState<ComponentCategory>("Microcontrollers");
  const [quantity, setQuantity] = useState(1);
  const [unitCost, setUnitCost] = useState(0);
  const [invoiceRef, setInvoiceRef] = useState("");
  const [cabinet, setCabinet] = useState("");
  const [shelf, setShelf] = useState("");
  const [isSubmittingPO, setIsSubmittingPO] = useState(false);

  // Group all component rows by Purchase Order Number (or unique id if PO number is blank)
  const groupedPurchases = useMemo<GroupedPurchaseOrder[]>(() => {
    const groups = new Map<string, PurchaseOrder[]>();

    for (const po of purchases) {
      const poNum = (po.po_number || "").trim();
      const key = poNum ? poNum : po.id;
      const list = groups.get(key);
      if (list) {
        list.push(po);
      } else {
        groups.set(key, [po]);
      }
    }

    const result: GroupedPurchaseOrder[] = [];
    for (const [groupKey, poRows] of groups.entries()) {
      const first = poRows[0];
      const expandedItems: Array<PurchaseOrderLineItem & { parent_po_id: string }> = [];
      let legacyUnavailable = false;

      for (const row of poRows) {
        if (row.legacy_line_items_unavailable) legacyUnavailable = true;
        if (Array.isArray(row.line_items) && row.line_items.length > 0) {
          for (const li of row.line_items) {
            expandedItems.push({
              ...li,
              parent_po_id: row.id,
              component_name: li.component_name || row.component_name || "Component",
              component_category: li.component_category || row.component_category || "General",
              unit: li.unit || "pcs",
              cabinet: li.cabinet || row.cabinet || "",
              shelf: li.shelf || row.shelf || "",
              location: li.location || [li.cabinet || row.cabinet, li.shelf || row.shelf].filter(Boolean).join(", "),
            });
          }
        } else if (row.component_name) {
          expandedItems.push({
            id: row.id,
            parent_po_id: row.id,
            component_id: row.component_id,
            component_name: row.component_name,
            component_category: row.component_category || "General",
            hsn_code: "",
            quantity: Number(row.quantity || 0),
            unit: "pcs",
            unit_cost: Number(row.unit_cost || 0),
            total_cost: Number(row.total_cost ?? Number(row.quantity || 0) * Number(row.unit_cost || 0)),
            cabinet: row.cabinet || "",
            shelf: row.shelf || "",
            location: [row.cabinet, row.shelf].filter(Boolean).join(", "),
          });
        }
      }

      const totalComponents = expandedItems.length > 0 ? expandedItems.length : poRows.length;
      const totalQuantity =
        expandedItems.length > 0
          ? expandedItems.reduce((sum, item) => sum + Number(item.quantity || 0), 0)
          : poRows.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
      const totalAmount =
        expandedItems.length > 0
          ? expandedItems.reduce(
              (sum, item) =>
                sum + Number(item.total_cost ?? Number(item.quantity || 0) * Number(item.unit_cost || 0)),
              0,
            )
          : poRows.reduce(
              (sum, item) =>
                sum + Number(item.total_cost ?? Number(item.quantity || 0) * Number(item.unit_cost || 0)),
              0,
            );

      const latestTimestamp = poRows.reduce((latest, item) => {
        const ts = parseUTCDate(item.purchased_at || item.created_at).getTime();
        return ts > latest ? ts : latest;
      }, 0);
      const latestItem =
        poRows.find(
          (i) =>
            parseUTCDate(i.purchased_at || i.created_at).getTime() ===
            latestTimestamp,
        ) || first;

      const uniqueLocations = Array.from(
        new Set(
          expandedItems
            .map((i) => i.location || [i.cabinet, i.shelf].filter(Boolean).join(", "))
            .filter(Boolean),
        ),
      );

      result.push({
        groupKey,
        parentPoIds: poRows.map((r) => r.id),
        po_number: first.po_number || groupKey,
        supplier_name: first.supplier_name || "Unknown Supplier",
        invoice_ref: poRows.find((i) => i.invoice_ref)?.invoice_ref,
        purchased_by: first.purchased_by,
        purchased_by_name: first.purchased_by_name || "Staff",
        purchased_at: latestItem.purchased_at || latestItem.created_at,
        status: getOrderStatus(poRows),
        items: expandedItems,
        totalComponents,
        totalQuantity,
        totalAmount,
        storageSummary:
          uniqueLocations.length > 0 ? uniqueLocations.join(" · ") : "N/A",
        legacyLineItemsUnavailable: legacyUnavailable && expandedItems.length === 0,
      });
    }

    return result.sort((a, b) => {
      const dateA = parseUTCDate(a.purchased_at).getTime();
      const dateB = parseUTCDate(b.purchased_at).getTime();
      return dateB - dateA;
    });
  }, [purchases]);

  const selectedDetailsGroup = useMemo(
    () =>
      selectedDetailsGroupKey
        ? groupedPurchases.find((g) => g.groupKey === selectedDetailsGroupKey) ||
          null
        : null,
    [groupedPurchases, selectedDetailsGroupKey],
  );

  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return groupedPurchases.filter((group) => {
      if (statusFilter !== "all" && group.status !== statusFilter) return false;
      if (!q) return true;
      return (
        group.po_number.toLowerCase().includes(q) ||
        group.supplier_name.toLowerCase().includes(q) ||
        (group.invoice_ref || "").toLowerCase().includes(q) ||
        group.purchased_by_name.toLowerCase().includes(q) ||
        group.items.some(
          (item) =>
            item.component_name.toLowerCase().includes(q) ||
            (item.component_category || "").toLowerCase().includes(q),
        )
      );
    });
  }, [groupedPurchases, searchQuery, statusFilter]);

  const {
    currentPage,
    totalPages,
    totalItems,
    pageSize,
    pageItems: pagedGroups,
    goPrev,
    goNext,
  } = usePagination(filteredGroups, [searchQuery, statusFilter]);

  const statusCounts = useMemo(
    () => ({
      all: groupedPurchases.length,
      delivered: groupedPurchases.filter((g) => g.status === "delivered").length,
      processing: groupedPurchases.filter((g) => g.status === "processing")
        .length,
      cancelled: groupedPurchases.filter((g) => g.status === "cancelled").length,
    }),
    [groupedPurchases],
  );

  const totalCostSum = groupedPurchases.reduce(
    (acc, g) => acc + g.totalAmount,
    0,
  );
  const totalUnitsSum = groupedPurchases.reduce(
    (acc, g) => acc + g.totalQuantity,
    0,
  );

  const handleOpenEdit = (group: GroupedPurchaseOrder) => {
    setEditingGroup(group);
    setEditPoNumber(group.po_number);
    setEditPurchaseDate(
      group.purchased_at ? String(group.purchased_at).slice(0, 10) : "",
    );
    setSupplierName(group.supplier_name);
    setInvoiceRef(group.invoice_ref || "");
    setEditLines(
      group.items.map((item) => ({
        id: item.id,
        parent_po_id: item.parent_po_id,
        component_id: item.component_id,
        component_name: item.component_name,
        component_category: item.component_category,
        quantity: Number(item.quantity || 1),
        unit_cost: Number(item.unit_cost || 0),
        cabinet: item.cabinet || "",
        shelf: item.shelf || "",
        location: item.location || [item.cabinet, item.shelf].filter(Boolean).join(", "),
      })),
    );
    setShowEditModal(true);
  };

  const handleEditLineChange = (
    lineId: string,
    field: keyof Omit<EditablePOLine, "id" | "component_name" | "component_category">,
    value: string | number,
  ) => {
    setEditLines((prev) =>
      prev.map((line) =>
        line.id === lineId ? { ...line, [field]: value } : line,
      ),
    );
  };

  const handleEditPurchaseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingGroup || isSubmittingPO) return;
    if (!supplierName.trim()) {
      toast.error("Supplier name is required.");
      return;
    }
    if (!editPoNumber.trim()) {
      toast.error("PO number is required.");
      return;
    }
    for (const line of editLines) {
      if (!Number.isInteger(line.quantity) || line.quantity < 1) {
        toast.error(`Quantity for ${line.component_name} must be at least 1.`);
        return;
      }
      if (!Number.isFinite(line.unit_cost) || line.unit_cost < 0) {
        toast.error(`Unit cost for ${line.component_name} cannot be negative.`);
        return;
      }
    }
    setIsSubmittingPO(true);
    try {
      const hasSingleAtomicParent =
        editingGroup.parentPoIds.length === 1 &&
        editLines.length > 0 &&
        !editLines.some((l) => l.id.endsWith("_legacy_1"));
      if (hasSingleAtomicParent) {
        await mockEngine.updatePurchaseOrder(editingGroup.parentPoIds[0], {
          po_number: editPoNumber.trim(),
          purchased_at: editPurchaseDate
            ? `${editPurchaseDate}T00:00:00.000Z`
            : undefined,
          supplier_name: supplierName.trim(),
          invoice_ref: invoiceRef.trim(),
          line_items: editLines.map((l) => ({
            id: l.id,
            component_id: l.component_id,
            component_name: l.component_name,
            component_category: l.component_category,
            quantity: l.quantity,
            unit_cost: l.unit_cost,
            total_cost: Number((l.quantity * l.unit_cost).toFixed(2)),
            cabinet: l.cabinet,
            shelf: l.shelf,
            location: [l.cabinet, l.shelf].filter(Boolean).join(", ") || l.location,
          })),
        } as any);
      } else {
        for (const poId of editingGroup.parentPoIds) {
          const matchedLine = editLines.find((l) => l.parent_po_id === poId) || editLines[0];
          await mockEngine.updatePurchaseOrder(poId, {
            po_number: editPoNumber.trim(),
            purchased_at: editPurchaseDate
              ? `${editPurchaseDate}T00:00:00.000Z`
              : undefined,
            supplier_name: supplierName.trim(),
            invoice_ref: invoiceRef.trim(),
            ...(matchedLine
              ? {
                  quantity: matchedLine.quantity,
                  unit_cost: matchedLine.unit_cost,
                  total_cost: matchedLine.quantity * matchedLine.unit_cost,
                  cabinet: matchedLine.cabinet,
                  shelf: matchedLine.shelf,
                }
              : {}),
          });
        }
      }
      toast.success(
        `Purchase order ${editPoNumber.trim()} updated successfully!`,
      );
      setPurchases(mockEngine.getPurchases());
      setShowEditModal(false);
      setEditingGroup(null);
    } catch (err: any) {
      toast.error(err.message || "Failed to update purchase order");
    } finally {
      setIsSubmittingPO(false);
    }
  };

  const [deletePOGroup, setDeletePOGroup] =
    useState<GroupedPurchaseOrder | null>(null);
  const [isDeletingPO, setIsDeletingPO] = useState(false);

  const handleDeletePO = (group: GroupedPurchaseOrder) => {
    setDeletePOGroup(group);
  };

  const handleConfirmDeletePO = async () => {
    if (!deletePOGroup || isDeletingPO) return;
    setIsDeletingPO(true);
    try {
      for (const poId of deletePOGroup.parentPoIds) {
        await mockEngine.deletePurchaseOrder(poId);
      }
      toast.success(
        `Purchase order ${deletePOGroup.po_number} (${deletePOGroup.totalComponents} component ${deletePOGroup.totalComponents === 1 ? "record" : "records"}) deleted!`,
      );
      setPurchases(mockEngine.getPurchases());
      if (selectedDetailsGroupKey === deletePOGroup.groupKey) {
        setSelectedDetailsGroupKey(null);
      }
      setDeletePOGroup(null);
    } catch (err: any) {
      toast.error(err.message || "Failed to delete purchase order");
    } finally {
      setIsDeletingPO(false);
    }
  };

  const handleComponentSelectChange = (compId: string) => {
    setSelectedComponentId(compId);
    if (compId !== "custom") {
      const found = components.find((c) => c.id === compId);
      if (found) {
        setCategory(found.category);
        setUnitCost(found.unit_cost);
        setCabinet(found.cabinet);
        setShelf(found.shelf);
      }
    }
  };

  const handleCreatePurchaseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingPO) return;

    let compName = customComponentName;
    if (selectedComponentId !== "custom") {
      const found = components.find((c) => c.id === selectedComponentId);
      if (found) compName = found.name;
    }

    if (!compName.trim()) {
      toast.error("Please specify component name");
      return;
    }

    setIsSubmittingPO(true);
    try {
      await mockEngine.addPurchaseOrder({
        component_id:
          selectedComponentId === "custom" ? "" : selectedComponentId,
        component_name: compName,
        component_category: category,
        supplier_name: supplierName,
        quantity,
        unit_cost: unitCost,
        total_cost: quantity * unitCost,
        purchased_by: user?.id || "usr-faculty-1",
        purchased_by_name: user?.full_name || "Prof. Robert Chen",
        invoice_ref: invoiceRef,
        cabinet,
        shelf,
      });

      toast.success(
        `Purchase order confirmed! Added ${quantity}x ${compName} directly to stock!`,
      );
      setPurchases(mockEngine.getPurchases());
      setShowCreateModal(false);
    } catch (err: any) {
      toast.error(err.message || "Failed to create purchase order");
    } finally {
      setIsSubmittingPO(false);
    }
  };

  const renderStatusBadge = (status: PurchaseOrder["status"]) => {
    if (status === "processing") {
      return (
        <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 text-[#B45309] border border-amber-200 inline-flex items-center gap-1 w-fit">
          <Clock className="w-3 h-3" aria-hidden="true" /> Processing
        </span>
      );
    }
    if (status === "cancelled") {
      return (
        <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-red-50 text-[#DC2626] border border-red-200 inline-flex items-center gap-1 w-fit">
          <XCircle className="w-3 h-3" aria-hidden="true" /> Cancelled
        </span>
      );
    }
    return (
      <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-[#16A34A] border border-emerald-200 inline-flex items-center gap-1 w-fit">
        <CheckCircle2 className="w-3 h-3" aria-hidden="true" /> Delivered &amp; Stocked
      </span>
    );
  };

  const editGrandTotal = editLines.reduce(
    (sum, line) => sum + Number(line.quantity || 0) * Number(line.unit_cost || 0),
    0,
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#111827] tracking-tight">
            Stock Purchase &amp; Procurement Orders
          </h1>
          <p className="text-xs text-gray-700 mt-0.5">
            Procure hardware stock from suppliers and automatically update
            inventory stock counts
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() =>
              navigate(
                user?.role === "admin"
                  ? "/admin/imports?tab=ocr"
                  : "/faculty/imports?tab=ocr",
              )
            }
            className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs transition-colors shadow-xs"
          >
            <FileText className="w-4 h-4" /> Import Bill (OCR)
          </button>
          <button
            type="button"
            onClick={() => {
              setSelectedComponentId("custom");
              setCustomComponentName("");
              setSupplierName("");
              setQuantity(1);
              setUnitCost(0);
              setInvoiceRef("");
              setCabinet("");
              setShelf("");
              setShowCreateModal(true);
            }}
            className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-bold text-xs transition-colors"
          >
            <Plus className="w-4 h-4" /> Create Purchase Order
          </button>
        </div>
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-5 rounded-2xl glass-card border border-[#E5E7EB] space-y-1">
          <p className="text-xs text-gray-700 font-semibold flex items-center gap-1.5">
            <ShoppingBag className="w-4 h-4 text-blue-900" /> Total Purchase
            Orders
          </p>
          <h3 className="text-2xl font-semibold text-[#111827] tabular-nums">
            {groupedPurchases.length} Orders
          </h3>
        </div>

        <div className="p-5 rounded-2xl glass-card border border-[#E5E7EB] space-y-1">
          <p className="text-xs text-gray-700 font-semibold flex items-center gap-1.5">
            <DollarSign className="w-4 h-4 text-emerald-900" /> Total
            Expenditure
          </p>
          <h3 className="text-2xl font-semibold text-emerald-900 tabular-nums">
            ₹
            {totalCostSum.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
          </h3>
        </div>

        <div className="p-5 rounded-2xl glass-card border border-[#E5E7EB] space-y-1">
          <p className="text-xs text-gray-700 font-semibold flex items-center gap-1.5">
            <TrendingUp className="w-4 h-4 text-amber-900" /> Units Procured &amp;
            Stocked
          </p>
          <h3 className="text-2xl font-semibold text-amber-900 tabular-nums">
            +{totalUnitsSum} Units
          </h3>
        </div>
      </div>

      {/* Search & Status Filter Toolbar */}
      <div className="p-4 rounded-2xl glass-card border border-[#E5E7EB] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-gray-700 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by PO number, supplier name, or component name..."
            className="w-full pl-10 pr-4 py-2 rounded-2xl glass-input text-xs"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { key: "all", label: "All", count: statusCounts.all },
              { key: "delivered", label: "Delivered", count: statusCounts.delivered },
              { key: "processing", label: "Processing", count: statusCounts.processing },
              { key: "cancelled", label: "Cancelled", count: statusCounts.cancelled },
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStatusFilter(tab.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                statusFilter === tab.key
                  ? "bg-[#0B1F4A] text-white"
                  : "bg-[#F6F7F9] text-[#4B5565] hover:bg-[#ECEFF3] hover:text-[#111827]"
              }`}
            >
              {tab.label}{" "}
              <span className="ml-1 font-mono opacity-80">{tab.count}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Grouped Purchase Orders Table (One Row Per Purchase Order) */}
      <div className="glass-card rounded-2xl border border-[#E5E7EB] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-white text-[10px] font-bold uppercase tracking-wider text-gray-700">
                <th className="py-3.5 px-5">PO Number</th>
                <th className="py-3.5 px-5">Supplier</th>
                <th className="py-3.5 px-5">Total Components</th>
                <th className="py-3.5 px-5">Total Quantity</th>
                <th className="py-3.5 px-5">Total Purchase Amount</th>
                <th className="py-3.5 px-5">Purchased By</th>
                <th className="py-3.5 px-5">Purchase Date</th>
                <th className="py-3.5 px-5">Status</th>
                <th className="py-3.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]/60 text-xs">
              {filteredGroups.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-gray-600">
                    {searchQuery || statusFilter !== "all"
                      ? "No matching purchase orders found."
                      : "No purchase orders recorded yet."}
                  </td>
                </tr>
              ) : (
                pagedGroups.map((group) => (
                  <tr
                    key={group.groupKey}
                    className="hover:bg-[#F9FAFB] transition-colors"
                  >
                    <td className="py-4 px-5">
                      <p className="font-mono font-bold text-[#0B1F4A]">
                        {group.po_number}
                      </p>
                      {group.invoice_ref && (
                        <p className="text-[10px] font-mono text-[#6B7280] mt-0.5">
                          Inv: {group.invoice_ref}
                        </p>
                      )}
                    </td>
                    <td className="py-4 px-5 text-[#111827] font-semibold">
                      {group.supplier_name}
                    </td>
                    <td className="py-4 px-5">
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-md font-semibold bg-[#EFF6FF] text-[#1D4ED8] border border-blue-200/70">
                        {group.totalComponents}{" "}
                        {group.totalComponents === 1 ? "Component" : "Components"}
                      </span>
                    </td>
                    <td className="py-4 px-5 font-mono font-semibold text-emerald-900">
                      +{group.totalQuantity}
                    </td>
                    <td className="py-4 px-5 font-mono font-bold text-[#111827]">
                      ₹
                      {group.totalAmount.toLocaleString("en-IN", {
                        minimumFractionDigits: 2,
                      })}
                    </td>
                    <td className="py-4 px-5 text-[#111827]">
                      {group.purchased_by_name}
                    </td>
                    <td className="py-4 px-5 font-mono text-gray-700">
                      {group.purchased_at
                        ? formatDateOnly(group.purchased_at)
                        : "N/A"}
                    </td>
                    <td className="py-4 px-5">
                      {renderStatusBadge(group.status)}
                    </td>
                    <td className="py-4 px-5 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedDetailsGroupKey(group.groupKey)
                          }
                          className="p-1.5 rounded-lg bg-[#EFF6FF] border border-blue-200 text-[#1D4ED8] hover:bg-[#0B1F4A] hover:text-white transition-colors"
                          title="View Details"
                          aria-label={`View details for ${group.po_number}`}
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenEdit(group)}
                          className="p-1.5 rounded-lg bg-slate-100 border border-slate-200 text-[#0B1F4A] hover:text-white hover:bg-[#0B1F4A] transition-colors"
                          title="Edit Purchase"
                          aria-label={`Edit ${group.po_number}`}
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeletePO(group)}
                          className="p-1.5 rounded-lg bg-rose-600/10 border border-rose-500/20 text-rose-700 hover:text-white hover:bg-rose-600 transition-colors"
                          title="Delete Purchase"
                          aria-label={`Delete ${group.po_number}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <PaginationBar
          currentPage={currentPage}
          totalPages={totalPages}
          totalItems={totalItems}
          pageSize={pageSize}
          onPrev={goPrev}
          onNext={goNext}
          itemLabel="purchase orders"
        />
      </div>

      {/* Create Purchase Order Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]">
          <div className="w-full max-w-lg bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-3">
              <h3 className="text-sm font-bold text-[#111827] flex items-center gap-2">
                <ShoppingBag className="w-4 h-4 text-blue-900" /> New Hardware
                Purchase Order
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1 text-gray-700 hover:text-[#111827]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleCreatePurchaseSubmit}
              className="space-y-4 text-xs"
            >
              <div>
                <label className="block text-[#111827] font-semibold mb-1">
                  Select Hardware Component
                </label>
                <select
                  value={selectedComponentId}
                  onChange={(e) => handleComponentSelectChange(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                >
                  {components.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.category}) - Current Stock: {c.total_stock}
                    </option>
                  ))}
                  <option value="custom">+ Add New Unlisted Component</option>
                </select>
              </div>

              {selectedComponentId === "custom" && (
                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    New Component Name
                  </label>
                  <input
                    type="text"
                    value={customComponentName}
                    onChange={(e) => setCustomComponentName(e.target.value)}
                    placeholder="E.g. Raspberry Pi Pico W"
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    required
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    PO Number
                  </label>
                  <input
                    type="text"
                    value={editPoNumber}
                    onChange={(e) => setEditPoNumber(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-mono"
                    required
                  />
                </div>

                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Purchase Date
                  </label>
                  <input
                    type="date"
                    value={editPurchaseDate}
                    onChange={(e) => setEditPurchaseDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                  />
                </div>

                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Supplier Name
                  </label>
                  <input
                    type="text"
                    value={supplierName}
                    onChange={(e) => setSupplierName(e.target.value)}
                    placeholder="Element14 / Mouser / RS"
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    required
                  />
                </div>

                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Invoice Ref / Code
                  </label>
                  <input
                    type="text"
                    value={invoiceRef}
                    onChange={(e) => setInvoiceRef(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Quantity Purchased
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={quantity}
                    onChange={(e) => setQuantity(parseInt(e.target.value) || 1)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-bold"
                    required
                  />
                </div>

                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Unit Cost (₹ INR)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={unitCost}
                    onChange={(e) =>
                      setUnitCost(parseFloat(e.target.value) || 0)
                    }
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-bold"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Destination Cabinet
                  </label>
                  <input
                    type="text"
                    value={cabinet}
                    onChange={(e) => setCabinet(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                  />
                </div>

                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Shelf Location
                  </label>
                  <input
                    type="text"
                    value={shelf}
                    onChange={(e) => setShelf(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                  />
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-emerald-950/40 border border-emerald-500/30 text-emerald-900 flex items-center justify-between text-[11px]">
                <span>Total Purchase Order Cost:</span>
                <span className="font-semibold text-sm">
                  ₹
                  {(quantity * unitCost).toLocaleString("en-IN", {
                    minimumFractionDigits: 2,
                  })}
                </span>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2 border-t border-[#E5E7EB]">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 text-gray-700 hover:text-[#111827]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingPO}
                  className="px-5 py-2.5 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold"
                >
                  {isSubmittingPO ? "Saving..." : "Confirm Purchase & Add Stock"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* View Grouped Purchase Order Details Modal */}
      {selectedDetailsGroup && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedDetailsGroupKey(null);
          }}
        >
          <div className="w-full max-w-3xl bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-5 max-h-[90vh] overflow-y-auto text-xs">
            <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#EFF6FF] text-[#1D4ED8] flex items-center justify-center border border-blue-200 font-mono font-bold">
                  PO
                </div>
                <div>
                  <h3 className="text-sm font-bold text-[#111827]">
                    Purchase Order Details — {selectedDetailsGroup.po_number}
                  </h3>
                  <p className="text-[11px] text-[#6B7280]">
                    {selectedDetailsGroup.totalComponents}{" "}
                    {selectedDetailsGroup.totalComponents === 1
                      ? "component"
                      : "components"}{" "}
                    in this purchase order
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedDetailsGroupKey(null)}
                aria-label="Close purchase details"
                className="p-1.5 rounded-lg text-[#6B7280] hover:text-[#111827] hover:bg-[#ECEFF3]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* PURCHASE INFORMATION */}
            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#6B7280]">
                Purchase Information
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-4 rounded-xl bg-[#F6F7F9] border border-[#111827]/8">
                <div>
                  <span className="text-[10px] text-[#6B7280] block">
                    Purchase Order Number
                  </span>
                  <span className="font-mono font-bold text-[#0B1F4A]">
                    {selectedDetailsGroup.po_number}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-[#6B7280] block">
                    Supplier Name
                  </span>
                  <span className="font-semibold text-[#111827]">
                    {selectedDetailsGroup.supplier_name}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-[#6B7280] block">
                    Purchase Date
                  </span>
                  <span className="font-mono font-semibold text-[#111827]">
                    {selectedDetailsGroup.purchased_at
                      ? formatDateOnly(selectedDetailsGroup.purchased_at)
                      : "N/A"}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-[#6B7280] block">
                    Purchased By
                  </span>
                  <span className="font-semibold text-[#111827]">
                    {selectedDetailsGroup.purchased_by_name}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-[#6B7280] block mb-0.5">
                    Purchase Status
                  </span>
                  {renderStatusBadge(selectedDetailsGroup.status)}
                </div>
                <div>
                  <span className="text-[10px] text-[#6B7280] block">
                    Storage / Invoice Info
                  </span>
                  <span className="font-medium text-[#111827]">
                    {selectedDetailsGroup.storageSummary}
                    {selectedDetailsGroup.invoice_ref
                      ? ` · Inv: ${selectedDetailsGroup.invoice_ref}`
                      : ""}
                  </span>
                </div>
              </div>
            </div>

            {/* COMPONENT DETAILS TABLE */}
            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#6B7280]">
                Component Details ({selectedDetailsGroup.items.length})
              </p>
              {selectedDetailsGroup.legacyLineItemsUnavailable ? (
                <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 space-y-2">
                  <p className="font-semibold text-xs">
                    Historical Line Items Not Stored
                  </p>
                  <p className="text-[11px] text-amber-800">
                    This purchase order was recorded before multi-item line storage was enabled, so only the summary total ({selectedDetailsGroup.totalQuantity} units, ₹{selectedDetailsGroup.totalAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}) exists in the database. Re-import the original invoice in Smart Purchase Bill (OCR) to recover individual line items without altering existing stock.
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-[#111827]/10 overflow-hidden">
                  <div className="max-h-[340px] overflow-y-auto overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead className="sticky top-0 z-10">
                        <tr className="bg-[#F6F7F9] border-b border-[#111827]/10 text-[10px] font-bold uppercase tracking-wider text-[#6B7280]">
                          <th className="py-2.5 px-3">Component Name</th>
                          <th className="py-2.5 px-3">Category</th>
                          <th className="py-2.5 px-3">HSN</th>
                          <th className="py-2.5 px-3 text-right">Quantity</th>
                          <th className="py-2.5 px-3">Unit</th>
                          <th className="py-2.5 px-3 text-right">Unit Price</th>
                          <th className="py-2.5 px-3 text-right">Total Price</th>
                          <th className="py-2.5 px-3">Storage</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#111827]/8">
                        {selectedDetailsGroup.items.map((item) => {
                          const lineTotal = Number(
                            item.total_cost ??
                              Number(item.quantity || 0) *
                                Number(item.unit_cost || 0),
                          );
                          const rack =
                            item.location ||
                            [item.cabinet, item.shelf]
                              .filter(Boolean)
                              .join(", ") ||
                            "N/A";
                          return (
                            <tr key={item.id} className="hover:bg-[#F9FAFB]">
                              <td className="py-2.5 px-3 font-semibold text-[#111827]">
                                {item.component_name}
                              </td>
                              <td className="py-2.5 px-3 text-[#4B5565]">
                                {item.component_category}
                              </td>
                              <td className="py-2.5 px-3 font-mono text-[#6B7280]">
                                {item.hsn_code || "—"}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono font-bold text-[#16A34A] tabular-nums">
                                +{item.quantity}
                              </td>
                              <td className="py-2.5 px-3 text-[#4B5565]">
                                {item.unit || "pcs"}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono text-[#111827] tabular-nums">
                                ₹
                                {Number(item.unit_cost || 0).toLocaleString(
                                  "en-IN",
                                  { minimumFractionDigits: 2 },
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono font-semibold text-[#111827] tabular-nums">
                                ₹
                                {lineTotal.toLocaleString("en-IN", {
                                  minimumFractionDigits: 2,
                                })}
                              </td>
                              <td className="py-2.5 px-3 text-[#4B5565]">
                                {rack}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            {/* PURCHASE SUMMARY */}
            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#6B7280]">
                Purchase Summary
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-4 rounded-xl bg-[#EFF6FF] border border-blue-200">
                <div>
                  <span className="text-[10px] text-[#4B5565] block">
                    Total Number of Components
                  </span>
                  <span className="text-sm font-bold text-[#0B1F4A] tabular-nums">
                    {selectedDetailsGroup.totalComponents}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-[#4B5565] block">
                    Total Quantity
                  </span>
                  <span className="text-sm font-bold text-[#16A34A] font-mono tabular-nums">
                    +{selectedDetailsGroup.totalQuantity} units
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-[#4B5565] block">
                    Grand Total Purchase Amount
                  </span>
                  <span className="text-sm font-semibold text-[#0B1F4A] font-mono tabular-nums">
                    ₹
                    {selectedDetailsGroup.totalAmount.toLocaleString("en-IN", {
                      minimumFractionDigits: 2,
                    })}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-2 border-t border-[#E5E7EB]">
              <button
                type="button"
                onClick={() => setSelectedDetailsGroupKey(null)}
                className="px-5 py-2 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-semibold transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Grouped Purchase Order Modal */}
      {showEditModal && editingGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]">
          <div className="w-full max-w-2xl bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-3">
              <h3 className="text-sm font-bold text-[#111827] flex items-center gap-2">
                <ShoppingBag className="w-4 h-4 text-blue-900" /> Edit Purchase
                Order ({editingGroup.po_number})
              </h3>
              <button
                type="button"
                onClick={() => setShowEditModal(false)}
                className="p-1 text-gray-700 hover:text-[#111827]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleEditPurchaseSubmit}
              className="space-y-4 text-xs"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    PO Number
                  </label>
                  <input
                    type="text"
                    value={editPoNumber}
                    onChange={(e) => setEditPoNumber(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-mono"
                    required
                  />
                </div>

                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Purchase Date
                  </label>
                  <input
                    type="date"
                    value={editPurchaseDate}
                    onChange={(e) => setEditPurchaseDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                  />
                </div>

                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Supplier Name
                  </label>
                  <input
                    type="text"
                    value={supplierName}
                    onChange={(e) => setSupplierName(e.target.value)}
                    placeholder="Element14 / Mouser / RS"
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    required
                  />
                </div>

                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Invoice Ref / Code
                  </label>
                  <input
                    type="text"
                    value={invoiceRef}
                    onChange={(e) => setInvoiceRef(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-mono"
                  />
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-[#6B7280]">
                    Components in this Purchase Order ({editLines.length})
                  </p>
                  <span className="text-xs font-mono font-bold text-[#0B1F4A] tabular-nums">
                    Recalculated Total: ₹
                    {editLines
                      .reduce((sum, l) => sum + Number(l.quantity || 0) * Number(l.unit_cost || 0), 0)
                      .toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                  </span>
                </div>
                <div className="max-h-[340px] overflow-y-auto space-y-3 pr-1">
                {editLines.map((line) => (
                  <div
                    key={line.id}
                    className="p-3.5 rounded-xl bg-[#F6F7F9] border border-[#111827]/8 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="font-semibold text-[#111827]">
                          {line.component_name}
                        </p>
                        <p className="text-[10px] text-[#6B7280]">
                          {line.component_category}
                        </p>
                      </div>
                      <span className="font-mono font-bold text-[#0B1F4A]">
                        ₹
                        {(line.quantity * line.unit_cost).toLocaleString(
                          "en-IN",
                          { minimumFractionDigits: 2 },
                        )}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div>
                        <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">
                          Quantity
                        </label>
                        <input
                          type="number"
                          min={1}
                          value={line.quantity}
                          onChange={(e) =>
                            handleEditLineChange(
                              line.id,
                              "quantity",
                              parseInt(e.target.value) || 1,
                            )
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg glass-input text-[#111827] font-bold"
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">
                          Unit Cost (₹)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          value={line.unit_cost}
                          onChange={(e) =>
                            handleEditLineChange(
                              line.id,
                              "unit_cost",
                              parseFloat(e.target.value) || 0,
                            )
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg glass-input text-[#111827] font-bold"
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">
                          Cabinet
                        </label>
                        <input
                          type="text"
                          value={line.cabinet}
                          onChange={(e) =>
                            handleEditLineChange(
                              line.id,
                              "cabinet",
                              e.target.value,
                            )
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg glass-input text-[#111827]"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">
                          Shelf
                        </label>
                        <input
                          type="text"
                          value={line.shelf}
                          onChange={(e) =>
                            handleEditLineChange(
                              line.id,
                              "shelf",
                              e.target.value,
                            )
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg glass-input text-[#111827]"
                        />
                      </div>
                    </div>
                  </div>
                ))}
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-[#EFF6FF] border border-blue-200 text-[#0B1F4A] flex items-center justify-between text-[11px]">
                <span className="font-semibold">
                  Grand Total Purchase Order Cost:
                </span>
                <span className="font-semibold text-sm font-mono">
                  ₹
                  {editGrandTotal.toLocaleString("en-IN", {
                    minimumFractionDigits: 2,
                  })}
                </span>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2 border-t border-[#E5E7EB]">
                <button
                  type="button"
                  onClick={() => setShowEditModal(false)}
                  className="px-4 py-2 text-gray-700 hover:text-[#111827]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingPO}
                  className="px-5 py-2 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold transition-colors"
                >
                  {isSubmittingPO ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={deletePOGroup !== null}
        title="Delete Purchase Order"
        description={
          deletePOGroup
            ? `Delete Purchase Order ${deletePOGroup.po_number} from ${deletePOGroup.supplier_name} (${deletePOGroup.totalComponents} ${deletePOGroup.totalComponents === 1 ? "component" : "components"}, ₹${deletePOGroup.totalAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })})? Received stock for this order will be safely reversed if unused.`
            : ""
        }
        confirmLabel="Delete Purchase"
        variant="danger"
        isSubmitting={isDeletingPO}
        onCancel={() => setDeletePOGroup(null)}
        onConfirm={handleConfirmDeletePO}
      />
    </div>
  );
};
