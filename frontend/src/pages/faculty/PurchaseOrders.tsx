import React, { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { mockEngine } from "../../services/mockEngine";
import { useAuth } from "../../contexts/AuthContext";
import { CategoryDropdown } from "../../components/common/CategoryDropdown";
import { useD1SyncState } from "../../hooks/useD1SyncState";
import { PageErrorBanner } from "../../components/common/PageDataStatus";
import { formatDateOnly, parseUTCDate } from "../../utils/timestamp";
import { PurchaseOrder, PurchaseOrderLineItem, ComponentCategory } from "../../types";
import { ConfirmDialog } from "../../components/common/ConfirmDialog";
import { PaginationBar } from "../../components/common/PaginationBar";
import { toast } from "sonner";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";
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
  supplier_contact?: string;
  supplier_address?: string;
  supplier_gst?: string;
  invoice_ref?: string;
  invoice_number?: string;
  invoice_date?: string;
  due_date?: string;
  storage_location?: string;
  subtotal?: number | null;
  discount?: number | null;
  cgst?: number | null;
  sgst?: number | null;
  igst?: number | null;
  cess?: number | null;
  freight_charges?: number | null;
  packing_charges?: number | null;
  other_charges?: number | null;
  round_off?: number | null;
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
  description: string;
  component_category: string;
  hsn_code: string;
  quantity: number;
  unit: string;
  unit_cost: number;
  discount: number;
  tax_rate: number;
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
  const { isLoading: isSyncLoading, error: syncError, retry: retrySync } = useD1SyncState(() => {
    setPurchases(mockEngine.getPurchases());
    setComponents(mockEngine.getComponents());
  });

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
  const [editSupplierContact, setEditSupplierContact] = useState("");
  const [editSupplierAddress, setEditSupplierAddress] = useState("");
  const [editSupplierGst, setEditSupplierGst] = useState("");
  const [editInvoiceDate, setEditInvoiceDate] = useState("");
  const [editDueDate, setEditDueDate] = useState("");
  const [editStorageLocation, setEditStorageLocation] = useState("");
  const [editDiscount, setEditDiscount] = useState(0);
  const [editCgst, setEditCgst] = useState(0);
  const [editSgst, setEditSgst] = useState(0);
  const [editIgst, setEditIgst] = useState(0);
  const [editFreight, setEditFreight] = useState(0);
  const [editPacking, setEditPacking] = useState(0);
  const [editOtherCharges, setEditOtherCharges] = useState(0);
  const [editRoundOff, setEditRoundOff] = useState(0);
  const [editLines, setEditLines] = useState<EditablePOLine[]>([]);

  const createDialogRef = useRef<HTMLDivElement>(null);
  const detailsDialogRef = useRef<HTMLDivElement>(null);
  const editDialogRef = useRef<HTMLDivElement>(null);

  useEscapeKey(() => setShowCreateModal(false), showCreateModal);
  useEscapeKey(
    () => setSelectedDetailsGroupKey(null),
    selectedDetailsGroupKey !== null,
  );
  useEscapeKey(() => setShowEditModal(false), showEditModal);

  useDialogFocusTrap(showCreateModal, createDialogRef);
  useDialogFocusTrap(selectedDetailsGroupKey !== null, detailsDialogRef);
  useDialogFocusTrap(showEditModal, editDialogRef);

  // Create Form State (Multi-Component Purchase Order)
  interface CreatePOLine {
    rowId: string;
    selectedComponentId: string;
    customComponentName: string;
    category: ComponentCategory;
    quantity: number;
    unitCost: number;
    cabinet: string;
    shelf: string;
    description: string;
    imageUrl: string;
    imageError: boolean;
  }
  const makeBlankCreateLine = (): CreatePOLine => ({
    rowId: `line_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    selectedComponentId: "custom",
    customComponentName: "",
    category: "Microcontrollers",
    quantity: 1,
    unitCost: 0,
    cabinet: "",
    shelf: "",
    description: "",
    imageUrl: "",
    imageError: false,
  });
  const [createPoNumber, setCreatePoNumber] = useState("");
  const [createPurchaseDate, setCreatePurchaseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [createIdempotencyKey, setCreateIdempotencyKey] = useState("");
  const [createLines, setCreateLines] = useState<CreatePOLine[]>(() => [makeBlankCreateLine()]);
  const [supplierName, setSupplierName] = useState("");
  const [invoiceRef, setInvoiceRef] = useState("");
  const [isSubmittingPO, setIsSubmittingPO] = useState(false);

  const isValidHttpUrl = (val: string): boolean => {
    const trimmed = val.trim();
    if (!trimmed) return true;
    try {
      const u = new URL(trimmed);
      return (u.protocol === "http:" || u.protocol === "https:") && Boolean(u.hostname);
    } catch {
      return false;
    }
  };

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
        supplier_contact: first.supplier_contact || "",
        supplier_address: first.supplier_address || "",
        supplier_gst: first.supplier_gst || "",
        invoice_ref: first.invoice_number || poRows.find((i) => i.invoice_ref)?.invoice_ref || "",
        invoice_number: first.invoice_number || poRows.find((i) => i.invoice_ref)?.invoice_ref || "",
        invoice_date: first.invoice_date || "",
        due_date: first.due_date || "",
        storage_location: first.storage_location || "",
        subtotal: first.subtotal ?? null,
        discount: first.discount ?? null,
        cgst: first.cgst ?? null,
        sgst: first.sgst ?? null,
        igst: first.igst ?? null,
        cess: first.cess ?? null,
        freight_charges: first.freight_charges ?? null,
        packing_charges: first.packing_charges ?? null,
        other_charges: first.other_charges ?? null,
        round_off: first.round_off ?? null,
        purchased_by: first.purchased_by,
        purchased_by_name: first.purchased_by_name || "Staff",
        purchased_at: latestItem.purchased_at || latestItem.created_at,
        status: getOrderStatus(poRows),
        items: expandedItems,
        totalComponents,
        totalQuantity,
        totalAmount: first.total_cost ? Number(first.total_cost) : totalAmount,
        storageSummary:
          first.storage_location ||
          (uniqueLocations.length > 0 ? uniqueLocations.join(" · ") : "N/A"),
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
    setEditSupplierContact(group.supplier_contact || "");
    setEditSupplierAddress(group.supplier_address || "");
    setEditSupplierGst(group.supplier_gst || "");
    setInvoiceRef(group.invoice_number || group.invoice_ref || "");
    setEditInvoiceDate(group.invoice_date ? String(group.invoice_date).slice(0, 10) : "");
    setEditDueDate(group.due_date ? String(group.due_date).slice(0, 10) : "");
    setEditStorageLocation(group.storage_location || "");
    setEditDiscount(Number(group.discount ?? 0));
    setEditCgst(Number(group.cgst ?? 0));
    setEditSgst(Number(group.sgst ?? 0));
    setEditIgst(Number(group.igst ?? 0));
    setEditFreight(Number(group.freight_charges ?? 0));
    setEditPacking(Number(group.packing_charges ?? 0));
    setEditOtherCharges(Number(group.other_charges ?? 0));
    setEditRoundOff(Number(group.round_off ?? 0));
    setEditLines(
      group.items.map((item) => ({
        id: item.id,
        parent_po_id: item.parent_po_id,
        component_id: item.component_id,
        component_name: item.component_name,
        description: item.description || "",
        component_category: item.component_category,
        hsn_code: item.hsn_code || "",
        quantity: Number(item.quantity || 1),
        unit: item.unit || "pcs",
        unit_cost: Number(item.unit_cost || 0),
        discount: Number(item.discount || 0),
        tax_rate: Number(item.tax_rate || 0),
        cabinet: item.cabinet || "",
        shelf: item.shelf || "",
        location: item.location || [item.cabinet, item.shelf].filter(Boolean).join(", "),
      })),
    );
    setShowEditModal(true);
  };

  const handleEditLineChange = (
    lineId: string,
    field: keyof Omit<EditablePOLine, "id" | "parent_po_id">,
    value: string | number,
  ) => {
    setEditLines((prev) =>
      prev.map((line) =>
        line.id === lineId ? { ...line, [field]: value } : line,
      ),
    );
  };

  const handleAddEditLine = () => {
    setEditLines((prev) => [
      ...prev,
      {
        id: `new_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        parent_po_id: editingGroup?.parentPoIds[0] || "",
        component_id: null,
        component_name: "",
        description: "",
        component_category: "General",
        hsn_code: "",
        quantity: 1,
        unit: "pcs",
        unit_cost: 0,
        discount: 0,
        tax_rate: 0,
        cabinet: "",
        shelf: "",
        location: "",
      },
    ]);
  };

  const handleRemoveEditLine = (lineId: string) => {
    if (editLines.length <= 1) {
      toast.error("A purchase order must keep at least one component row.");
      return;
    }
    setEditLines((prev) => prev.filter((l) => l.id !== lineId));
  };

  const computeEditLineTotal = (l: EditablePOLine) => {
    const gross = Number(l.quantity || 0) * Number(l.unit_cost || 0);
    const discAmt = (gross * Math.max(0, Math.min(100, Number(l.discount || 0)))) / 100;
    const taxable = Math.max(0, gross - discAmt);
    const gstAmt = (taxable * Math.max(0, Math.min(100, Number(l.tax_rate || 0)))) / 100;
    return Number((taxable + gstAmt).toFixed(2));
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
      if (!line.component_name.trim()) {
        toast.error("Every line item must have a component name.");
        return;
      }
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
          supplier_contact: editSupplierContact.trim(),
          supplier_address: editSupplierAddress.trim(),
          supplier_gst: editSupplierGst.trim(),
          invoice_number: invoiceRef.trim(),
          invoice_ref: invoiceRef.trim(),
          invoice_date: editInvoiceDate,
          due_date: editDueDate,
          storage_location: editStorageLocation.trim(),
          discount: editDiscount,
          cgst: editCgst,
          sgst: editSgst,
          igst: editIgst,
          freight_charges: editFreight,
          packing_charges: editPacking,
          other_charges: editOtherCharges,
          round_off: editRoundOff,
          replace_line_items: true,
          line_items: editLines.map((l) => ({
            id: l.id,
            component_id: l.component_id,
            component_name: l.component_name.trim(),
            description: l.description.trim(),
            component_category: l.component_category.trim() || "General",
            hsn_code: l.hsn_code.trim(),
            quantity: l.quantity,
            unit: l.unit || "pcs",
            unit_cost: l.unit_cost,
            discount: l.discount,
            tax_rate: l.tax_rate,
            total_cost: computeEditLineTotal(l),
            cabinet: l.cabinet.trim(),
            shelf: l.shelf.trim(),
            location: l.location.trim() || [l.cabinet.trim(), l.shelf.trim()].filter(Boolean).join(", "),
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

  const handleCreateLineComponentChange = (rowId: string, compId: string) => {
    setCreateLines((prev) =>
      prev.map((line) => {
        if (line.rowId !== rowId) return line;
        if (compId === "custom") {
          return { ...line, selectedComponentId: "custom", imageError: false };
        }
        const found = components.find((c) => c.id === compId);
        if (!found) return { ...line, selectedComponentId: compId };
        return {
          ...line,
          selectedComponentId: compId,
          customComponentName: found.name,
          category: found.category,
          unitCost: Number(found.unit_cost ?? 0),
          cabinet: found.cabinet || "",
          shelf: found.shelf || "",
          description: found.description || "",
          imageUrl: found.image_url || "",
          imageError: false,
        };
      }),
    );
  };

  const handleCreateLineField = <K extends keyof CreatePOLine>(
    rowId: string,
    field: K,
    value: CreatePOLine[K],
  ) => {
    setCreateLines((prev) =>
      prev.map((line) =>
        line.rowId === rowId
          ? { ...line, [field]: value, ...(field === "imageUrl" ? { imageError: false } : {}) }
          : line,
      ),
    );
  };

  const handleAddCreateLine = () => {
    setCreateLines((prev) => [...prev, makeBlankCreateLine()]);
  };

  const handleRemoveCreateLine = (rowId: string) => {
    setCreateLines((prev) => (prev.length > 1 ? prev.filter((l) => l.rowId !== rowId) : prev));
  };

  const createTotalUnits = useMemo(
    () => createLines.reduce((sum, l) => sum + Math.max(0, Number(l.quantity || 0)), 0),
    [createLines],
  );
  const createGrandTotal = useMemo(
    () => createLines.reduce((sum, l) => sum + Math.max(0, Number(l.quantity || 0)) * Math.max(0, Number(l.unitCost || 0)), 0),
    [createLines],
  );

  const handleCreatePurchaseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingPO) return;

    if (!supplierName.trim()) {
      toast.error("Supplier Name is required.");
      return;
    }

    const preparedItems: Array<Record<string, unknown>> = [];
    for (let i = 0; i < createLines.length; i++) {
      const line = createLines[i];
      const existingComp =
        line.selectedComponentId !== "custom"
          ? components.find((c) => c.id === line.selectedComponentId)
          : null;
      const compName = existingComp ? existingComp.name : line.customComponentName.trim();
      if (!compName) {
        toast.error(`Item #${i + 1}: Please specify component name.`);
        return;
      }
      if (!Number.isInteger(line.quantity) || line.quantity < 1) {
        toast.error(`Item #${i + 1} (${compName}): Quantity must be at least 1.`);
        return;
      }
      if (!Number.isFinite(line.unitCost) || line.unitCost < 0) {
        toast.error(`Item #${i + 1} (${compName}): Unit cost cannot be negative.`);
        return;
      }
      if (line.imageUrl.trim() && !isValidHttpUrl(line.imageUrl)) {
        toast.error(`Item #${i + 1} (${compName}): Image URL must be a valid HTTP or HTTPS URL.`);
        return;
      }
      preparedItems.push({
        component_id: existingComp ? existingComp.id : "",
        component_name: compName,
        component_category: existingComp ? existingComp.category : line.category,
        quantity: line.quantity,
        unit_cost: line.unitCost,
        total_cost: Number((line.quantity * line.unitCost).toFixed(2)),
        cabinet: line.cabinet.trim(),
        shelf: line.shelf.trim(),
        description: line.description.trim(),
        image_url: line.imageUrl.trim(),
      });
    }

    setIsSubmittingPO(true);
    try {
      await mockEngine.addPurchaseOrder({
        po_number: createPoNumber.trim(),
        purchase_date: createPurchaseDate,
        supplier_name: supplierName.trim(),
        invoice_number: invoiceRef.trim(),
        invoice_ref: invoiceRef.trim(),
        purchased_by: user?.id || "usr-faculty-1",
        purchased_by_name: user?.full_name || "Lab Staff",
        idempotency_key: createIdempotencyKey,
        items: preparedItems,
      });

      toast.success(
        `Purchase order ${createPoNumber.trim() || "created"} confirmed! Added ${createTotalUnits} units across ${preparedItems.length} component${preparedItems.length === 1 ? "" : "s"}.`,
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
      <PageErrorBanner error={syncError} onRetry={retrySync} isRetrying={isSyncLoading} />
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
              const autoPo = `PO-${new Date().getFullYear()}-${String(Date.now()).slice(-4)}`;
              setCreatePoNumber(autoPo);
              setCreatePurchaseDate(new Date().toISOString().slice(0, 10));
              setCreateIdempotencyKey(`po_ui_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
              setSupplierName("");
              setInvoiceRef("");
              setCreateLines([makeBlankCreateLine()]);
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
          <p className="text-2xl font-semibold text-[#111827] tabular-nums">
            {groupedPurchases.length} Orders
          </p>
        </div>

        <div className="p-5 rounded-2xl glass-card border border-[#E5E7EB] space-y-1">
          <p className="text-xs text-gray-700 font-semibold flex items-center gap-1.5">
            <DollarSign className="w-4 h-4 text-emerald-900" /> Total
            Expenditure
          </p>
          <p className="text-2xl font-semibold text-emerald-900 tabular-nums">
            ₹
            {totalCostSum.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
          </p>
        </div>

        <div className="p-5 rounded-2xl glass-card border border-[#E5E7EB] space-y-1">
          <p className="text-xs text-gray-700 font-semibold flex items-center gap-1.5">
            <TrendingUp className="w-4 h-4 text-amber-900" /> Units Procured &amp;
            Stocked
          </p>
          <p className="text-2xl font-semibold text-amber-900 tabular-nums">
            +{totalUnitsSum} Units
          </p>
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
            aria-label="Search purchase orders"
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

      {/* Mobile Purchase Orders Cards (< md) */}
      <div className="md:hidden space-y-3">
        {filteredGroups.length === 0 ? (
          <div className="bg-white rounded-xl border border-[#111827]/8 p-6 text-center text-xs text-[#4B5565]">
            {searchQuery || statusFilter !== "all"
              ? "No matching purchase orders found."
              : "No purchase orders recorded yet."}
          </div>
        ) : (
          <>
            {pagedGroups.map((group) => (
              <div
                key={group.groupKey}
                className="bg-white rounded-xl border border-[#111827]/8 p-3.5 shadow-card space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono text-xs font-bold text-[#0B1F4A] truncate">
                      {group.po_number}
                    </p>
                    <p className="text-sm font-semibold text-[#111827] truncate mt-0.5">
                      {group.supplier_name}
                    </p>
                  </div>
                  {renderStatusBadge(group.status)}
                </div>

                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#111827]/6 text-xs">
                  <div>
                    <p className="text-[10px] text-[#4B5565]">Items</p>
                    <p className="font-semibold text-[#111827] tabular-nums">{group.totalComponents}</p>
                  </div>
                  <div>
                    <p className="text-[10px] text-[#4B5565]">Units</p>
                    <p className="font-mono font-semibold text-[#16A34A] tabular-nums">+{group.totalQuantity}</p>
                  </div>
                  <div>
                    <p className="text-[10px] text-[#4B5565]">Amount</p>
                    <p className="font-mono font-semibold text-[#111827] tabular-nums">
                      ₹{group.totalAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setSelectedDetailsGroupKey(group.groupKey)}
                    className="flex-1 min-h-[44px] px-3 py-1.5 rounded-lg bg-[#EFF6FF] text-[#1D4ED8] text-xs font-semibold flex items-center justify-center gap-1"
                  >
                    <Eye className="w-3.5 h-3.5" /> Details
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenEdit(group)}
                    aria-label={`Edit ${group.po_number}`}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg bg-slate-100 border border-slate-200 text-[#0B1F4A]"
                  >
                    <Edit3 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeletePO(group)}
                    aria-label={`Delete ${group.po_number}`}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg bg-red-50 border border-red-200 text-[#DC2626]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
            <div className="rounded-xl bg-white border border-[#111827]/8 shadow-card overflow-hidden">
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
          </>
        )}
      </div>

      {/* Grouped Purchase Orders Table (One Row Per Purchase Order) (>= md) */}
      <div className="hidden md:block glass-card rounded-2xl border border-[#E5E7EB] overflow-hidden">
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
                        <p className="text-[10px] font-mono text-[#4B5565] mt-0.5">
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
        <div
          ref={createDialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="po-create-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]"
        >
          <div className="w-full max-w-3xl bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-3">
              <h3 id="po-create-modal-title" className="text-sm font-bold text-[#111827] flex items-center gap-2">
                <ShoppingBag className="w-4 h-4 text-blue-900" aria-hidden="true" /> New Hardware
                Purchase Order
              </h3>
              <button
                type="button"
                aria-label="Close create purchase order modal"
                onClick={() => setShowCreateModal(false)}
                className="p-1 text-gray-700 hover:text-[#111827]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={handleCreatePurchaseSubmit}
              className="space-y-4 text-xs"
            >
              {/* Common Purchase Order Details */}
              <div className="p-4 rounded-2xl bg-[#F8FAFC] border border-[#E5E7EB] space-y-3">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#0B1F4A]">
                  Purchase Order Details (Shared)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">
                      PO Number *
                    </label>
                    <input
                      type="text"
                      value={createPoNumber}
                      onChange={(e) => setCreatePoNumber(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-mono"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">
                      Purchase Date *
                    </label>
                    <input
                      type="date"
                      value={createPurchaseDate}
                      onChange={(e) => setCreatePurchaseDate(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">
                      Supplier Name *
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
                      placeholder="INV-2026-..."
                      className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-mono"
                    />
                  </div>
                </div>
              </div>

              {/* Dynamic Component Rows */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#0B1F4A]">
                    Purchase Items ({createLines.length})
                  </p>
                  <button
                    type="button"
                    onClick={handleAddCreateLine}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-semibold text-xs transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Another Component
                  </button>
                </div>

                {createLines.map((line, index) => {
                  const rowSubtotal = Math.max(0, Number(line.quantity || 0)) * Math.max(0, Number(line.unitCost || 0));
                  const hasValidUrl = line.imageUrl.trim() !== "" && isValidHttpUrl(line.imageUrl);
                  return (
                    <div
                      key={line.rowId}
                      className="p-4 rounded-2xl border border-[#E5E7EB] bg-white shadow-xs space-y-3"
                    >
                      <div className="flex items-center justify-between border-b border-[#F3F4F6] pb-2">
                        <span className="font-bold text-[#0B1F4A]">
                          Component #{index + 1}
                        </span>
                        <div className="flex items-center gap-3">
                          <span className="font-mono font-semibold text-[#111827]">
                            Subtotal: ₹{rowSubtotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                          </span>
                          <button
                            type="button"
                            disabled={createLines.length <= 1}
                            onClick={() => handleRemoveCreateLine(line.rowId)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            <Trash2 className="w-3.5 h-3.5" /> Remove Item
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[#111827] font-semibold mb-1">
                            Select Existing or Unlisted Component *
                          </label>
                          <select
                            value={line.selectedComponentId}
                            onChange={(e) => handleCreateLineComponentChange(line.rowId, e.target.value)}
                            className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                          >
                            <option value="custom">+ Add New Unlisted Component</option>
                            {components.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name} ({c.category}) — Stock: {c.total_stock}
                              </option>
                            ))}
                          </select>
                        </div>

                        {line.selectedComponentId === "custom" ? (
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="block text-[#111827] font-semibold mb-1">
                                Component Name *
                              </label>
                              <input
                                type="text"
                                value={line.customComponentName}
                                onChange={(e) => handleCreateLineField(line.rowId, "customComponentName", e.target.value)}
                                placeholder="E.g. Raspberry Pi Pico W"
                                className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                                required
                              />
                            </div>
                            <div>
                              <label className="block text-[#111827] font-semibold mb-1">
                                Category
                              </label>
                              <CategoryDropdown
                                value={line.category}
                                onChange={(nextCat) => handleCreateLineField(line.rowId, "category", nextCat as ComponentCategory)}
                              />
                            </div>
                          </div>
                        ) : (
                          <div>
                            <label className="block text-[#111827] font-semibold mb-1">
                              Component Name
                            </label>
                            <input
                              type="text"
                              value={line.customComponentName}
                              readOnly
                              className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB] text-[#4B5565] font-semibold"
                            />
                          </div>
                        )}
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div>
                          <label className="block text-[#111827] font-semibold mb-1">
                            Quantity Purchased *
                          </label>
                          <input
                            type="number"
                            min={1}
                            value={line.quantity}
                            onChange={(e) => handleCreateLineField(line.rowId, "quantity", Math.max(1, parseInt(e.target.value, 10) || 1))}
                            className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-bold font-mono"
                            required
                          />
                        </div>
                        <div>
                          <label className="block text-[#111827] font-semibold mb-1">
                            Unit Cost (₹) *
                          </label>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={line.unitCost}
                            onChange={(e) => handleCreateLineField(line.rowId, "unitCost", Math.max(0, parseFloat(e.target.value) || 0))}
                            className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-bold font-mono"
                            required
                          />
                        </div>
                        <div>
                          <label className="block text-[#111827] font-semibold mb-1">
                            Destination Cabinet
                          </label>
                          <input
                            type="text"
                            value={line.cabinet}
                            onChange={(e) => handleCreateLineField(line.rowId, "cabinet", e.target.value)}
                            placeholder="E.g. Lab A"
                            className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                          />
                        </div>
                        <div>
                          <label className="block text-[#111827] font-semibold mb-1">
                            Shelf Location
                          </label>
                          <input
                            type="text"
                            value={line.shelf}
                            onChange={(e) => handleCreateLineField(line.rowId, "shelf", e.target.value)}
                            placeholder="E.g. Shelf 2"
                            className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[#111827] font-semibold mb-1">
                            Component Description
                          </label>
                          <textarea
                            rows={2}
                            value={line.description}
                            onChange={(e) => handleCreateLineField(line.rowId, "description", e.target.value)}
                            placeholder="Specifications, pinout, voltage ratings, technical details..."
                            className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] resize-y"
                          />
                        </div>
                        <div>
                          <label className="block text-[#111827] font-semibold mb-1">
                            Image URL (HTTP / HTTPS)
                          </label>
                          <div className="flex items-start gap-2.5">
                            <div className="flex-1 space-y-1">
                              <input
                                type="url"
                                value={line.imageUrl}
                                onChange={(e) => handleCreateLineField(line.rowId, "imageUrl", e.target.value)}
                                placeholder="https://example.com/component.jpg"
                                className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                              />
                              {line.imageUrl.trim() && !isValidHttpUrl(line.imageUrl) && (
                                <p className="text-[11px] text-rose-600 font-medium">
                                  Enter a valid http:// or https:// image URL.
                                </p>
                              )}
                            </div>
                            <div className="w-14 h-14 rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] flex items-center justify-center overflow-hidden shrink-0">
                              {hasValidUrl && !line.imageError ? (
                                <img
                                  src={line.imageUrl.trim()}
                                  alt={line.customComponentName || "Preview"}
                                  className="w-full h-full object-cover"
                                  onError={() => handleCreateLineField(line.rowId, "imageError", true)}
                                />
                              ) : (
                                <span className="text-[10px] text-[#4B5565] text-center px-1">
                                  {line.imageUrl.trim() ? "No img" : "Preview"}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="p-3.5 rounded-2xl bg-emerald-950/10 border border-emerald-500/30 text-emerald-950 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-4 text-xs">
                  <span>
                    Components: <strong className="font-mono">{createLines.length}</strong>
                  </span>
                  <span>
                    Total Units: <strong className="font-mono">{createTotalUnits}</strong>
                  </span>
                </div>
                <div className="text-xs">
                  Grand Total:{" "}
                  <strong className="font-mono text-sm">
                    ₹{createGrandTotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                  </strong>
                </div>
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
          ref={detailsDialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="po-details-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedDetailsGroupKey(null);
          }}
        >
          <div className="w-full max-w-6xl bg-white border border-[#111827]/10 shadow-dialog rounded-2xl max-h-[90vh] flex flex-col overflow-hidden text-xs">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E5E7EB] shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#EFF6FF] text-[#1D4ED8] flex items-center justify-center border border-blue-200 font-mono font-bold">
                  PO
                </div>
                <div>
                  <h3 id="po-details-modal-title" className="text-sm font-bold text-[#111827]">
                    Purchase Order Details — {selectedDetailsGroup.po_number}
                  </h3>
                  <p className="text-[11px] text-[#4B5565]">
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
                className="p-1.5 rounded-lg text-[#4B5565] hover:text-[#111827] hover:bg-[#ECEFF3]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5 flex-1">
              {/* PURCHASE INFORMATION */}
              <div className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#4B5565]">
                  Purchase Information
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 p-4 rounded-xl bg-[#F6F7F9] border border-[#111827]/8">
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">Purchase Order Number</span>
                    <span className="font-mono font-bold text-[#0B1F4A]">{selectedDetailsGroup.po_number}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">Supplier Name</span>
                    <span className="font-semibold text-[#111827]">{selectedDetailsGroup.supplier_name}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">Supplier Contact</span>
                    <span className="font-mono text-[#111827]">{selectedDetailsGroup.supplier_contact || "—"}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">Supplier GSTIN</span>
                    <span className="font-mono text-[#111827]">{selectedDetailsGroup.supplier_gst || "—"}</span>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="text-[10px] text-[#4B5565] block">Supplier Address</span>
                    <span className="text-[#111827]">{selectedDetailsGroup.supplier_address || "—"}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">Invoice Number / Ref</span>
                    <span className="font-mono text-[#111827]">{selectedDetailsGroup.invoice_number || selectedDetailsGroup.invoice_ref || "—"}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">Invoice Date</span>
                    <span className="font-mono text-[#111827]">{selectedDetailsGroup.invoice_date || "—"}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">Purchase Date</span>
                    <span className="font-mono font-semibold text-[#111827]">
                      {selectedDetailsGroup.purchased_at ? formatDateOnly(selectedDetailsGroup.purchased_at) : "N/A"}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">Due Date</span>
                    <span className="font-mono text-[#111827]">{selectedDetailsGroup.due_date || "—"}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">Purchased By</span>
                    <span className="font-semibold text-[#111827]">{selectedDetailsGroup.purchased_by_name}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#4B5565] block mb-0.5">Purchase Status</span>
                    {renderStatusBadge(selectedDetailsGroup.status)}
                  </div>
                  <div className="sm:col-span-2">
                    <span className="text-[10px] text-[#4B5565] block">Storage Information</span>
                    <span className="font-medium text-[#111827]">{selectedDetailsGroup.storageSummary}</span>
                  </div>
                </div>
              </div>

              {/* COMPONENT DETAILS TABLE */}
              <div className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#4B5565]">
                  Component Details ({selectedDetailsGroup.items.length})
                </p>
                {selectedDetailsGroup.legacyLineItemsUnavailable ? (
                  <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 space-y-2">
                    <p className="font-semibold text-xs">Historical Line Items Not Stored</p>
                    <p className="text-[11px] text-amber-800">
                      This purchase order was recorded before multi-item line storage was enabled, so only the summary total ({selectedDetailsGroup.totalQuantity} units, ₹{selectedDetailsGroup.totalAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}) exists in the database.
                    </p>
                  </div>
                ) : (
                  <div className="rounded-xl border border-[#111827]/10 overflow-hidden">
                    <div className="max-h-[340px] overflow-y-auto overflow-x-auto">
                      <table className="min-w-[1180px] w-full text-left border-collapse">
                        <thead className="sticky top-0 z-10">
                          <tr className="bg-[#F6F7F9] border-b border-[#111827]/10 text-[10px] font-bold uppercase tracking-wider text-[#4B5565]">
                            <th className="py-2.5 px-3">Component Name</th>
                            <th className="py-2.5 px-3">Description / Specs</th>
                            <th className="py-2.5 px-3">Category</th>
                            <th className="py-2.5 px-3">HSN / SAC</th>
                            <th className="py-2.5 px-3 text-right">Qty</th>
                            <th className="py-2.5 px-3">Unit</th>
                            <th className="py-2.5 px-3 text-right">Unit Price</th>
                            <th className="py-2.5 px-3 text-right">Discount</th>
                            <th className="py-2.5 px-3 text-right">Tax / GST</th>
                            <th className="py-2.5 px-3 text-right">Addl Charges</th>
                            <th className="py-2.5 px-3 text-right">Line Total</th>
                            <th className="py-2.5 px-3">Cabinet</th>
                            <th className="py-2.5 px-3">Shelf</th>
                            <th className="py-2.5 px-3">Storage</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#111827]/8">
                          {selectedDetailsGroup.items.map((item) => {
                            const lineTotal = Number(
                              item.total_cost ??
                                Number(item.quantity || 0) * Number(item.unit_cost || 0),
                            );
                            const discPct = Number(item.discount ?? 0);
                            const discAmt = Number(item.discount_amount ?? 0);
                            const taxPct = Number(item.tax_rate ?? 0);
                            const gstAmt = Number(item.gst_amount ?? 0);
                            const addl = Number(item.additional_charges ?? 0);
                            return (
                              <tr key={item.id} className="hover:bg-[#F9FAFB]">
                                <td className="py-2.5 px-3 font-semibold text-[#111827]">{item.component_name}</td>
                                <td className="py-2.5 px-3 text-[#4B5565] max-w-[200px] break-words">{item.description || "—"}</td>
                                <td className="py-2.5 px-3 text-[#4B5565]">{item.component_category}</td>
                                <td className="py-2.5 px-3 font-mono text-[#4B5565]">{item.hsn_code || "—"}</td>
                                <td className="py-2.5 px-3 text-right font-mono font-bold text-[#16A34A] tabular-nums">+{item.quantity}</td>
                                <td className="py-2.5 px-3 text-[#4B5565]">{item.unit || "pcs"}</td>
                                <td className="py-2.5 px-3 text-right font-mono text-[#111827] tabular-nums">
                                  ₹{Number(item.unit_cost || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono text-[#4B5565] tabular-nums">
                                  {discPct > 0 || discAmt > 0 ? `${discPct}% (₹${discAmt.toFixed(2)})` : "0%"}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono text-[#4B5565] tabular-nums">
                                  {taxPct > 0 || gstAmt > 0 ? `${taxPct}% (₹${gstAmt.toFixed(2)})` : "0%"}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono text-[#4B5565] tabular-nums">
                                  {addl !== 0 ? `₹${addl.toFixed(2)}` : "—"}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono font-semibold text-[#111827] tabular-nums">
                                  ₹{lineTotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                                </td>
                                <td className="py-2.5 px-3 text-[#4B5565]">{item.cabinet || "—"}</td>
                                <td className="py-2.5 px-3 text-[#4B5565]">{item.shelf || "—"}</td>
                                <td className="py-2.5 px-3 text-[#4B5565]">{item.location || "—"}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>

              {/* PURCHASE FINANCIAL SUMMARY */}
              <div className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#4B5565]">
                  Purchase Financial Summary
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3 p-4 rounded-xl bg-[#EFF6FF] border border-blue-200">
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">Components / Qty</span>
                    <span className="text-sm font-bold text-[#0B1F4A] tabular-nums">
                      {selectedDetailsGroup.totalComponents} (+{selectedDetailsGroup.totalQuantity} units)
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">Subtotal</span>
                    <span className="text-sm font-semibold text-[#111827] font-mono tabular-nums">
                      {selectedDetailsGroup.subtotal !== null && selectedDetailsGroup.subtotal !== undefined
                        ? `₹${Number(selectedDetailsGroup.subtotal).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`
                        : `₹${selectedDetailsGroup.items.reduce((s, i) => s + Number(i.total_cost ?? 0), 0).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`}
                    </span>
                  </div>
                  {selectedDetailsGroup.discount !== null && selectedDetailsGroup.discount !== undefined && (
                    <div>
                      <span className="text-[10px] text-[#4B5565] block">Discount</span>
                      <span className="text-sm font-mono text-[#111827] tabular-nums">₹{Number(selectedDetailsGroup.discount).toFixed(2)}</span>
                    </div>
                  )}
                  {(Number(selectedDetailsGroup.cgst ?? 0) > 0 || Number(selectedDetailsGroup.sgst ?? 0) > 0) && (
                    <>
                      <div>
                        <span className="text-[10px] text-[#4B5565] block">CGST</span>
                        <span className="text-sm font-mono text-[#111827] tabular-nums">₹{Number(selectedDetailsGroup.cgst ?? 0).toFixed(2)}</span>
                      </div>
                      <div>
                        <span className="text-[10px] text-[#4B5565] block">SGST</span>
                        <span className="text-sm font-mono text-[#111827] tabular-nums">₹{Number(selectedDetailsGroup.sgst ?? 0).toFixed(2)}</span>
                      </div>
                    </>
                  )}
                  {Number(selectedDetailsGroup.igst ?? 0) > 0 && (
                    <div>
                      <span className="text-[10px] text-[#4B5565] block">IGST</span>
                      <span className="text-sm font-mono text-[#111827] tabular-nums">₹{Number(selectedDetailsGroup.igst).toFixed(2)}</span>
                    </div>
                  )}
                  {Number(selectedDetailsGroup.cess ?? 0) > 0 && (
                    <div>
                      <span className="text-[10px] text-[#4B5565] block">Cess</span>
                      <span className="text-sm font-mono text-[#111827] tabular-nums">₹{Number(selectedDetailsGroup.cess).toFixed(2)}</span>
                    </div>
                  )}
                  {Number(selectedDetailsGroup.freight_charges ?? 0) > 0 && (
                    <div>
                      <span className="text-[10px] text-[#4B5565] block">Freight</span>
                      <span className="text-sm font-mono text-[#111827] tabular-nums">₹{Number(selectedDetailsGroup.freight_charges).toFixed(2)}</span>
                    </div>
                  )}
                  {Number(selectedDetailsGroup.packing_charges ?? 0) > 0 && (
                    <div>
                      <span className="text-[10px] text-[#4B5565] block">Packing</span>
                      <span className="text-sm font-mono text-[#111827] tabular-nums">₹{Number(selectedDetailsGroup.packing_charges).toFixed(2)}</span>
                    </div>
                  )}
                  {Number(selectedDetailsGroup.other_charges ?? 0) > 0 && (
                    <div>
                      <span className="text-[10px] text-[#4B5565] block">Other Charges</span>
                      <span className="text-sm font-mono text-[#111827] tabular-nums">₹{Number(selectedDetailsGroup.other_charges).toFixed(2)}</span>
                    </div>
                  )}
                  {selectedDetailsGroup.round_off !== null && selectedDetailsGroup.round_off !== undefined && Number(selectedDetailsGroup.round_off) !== 0 && (
                    <div>
                      <span className="text-[10px] text-[#4B5565] block">Round-off</span>
                      <span className="text-sm font-mono text-[#111827] tabular-nums">₹{Number(selectedDetailsGroup.round_off).toFixed(2)}</span>
                    </div>
                  )}
                  <div>
                    <span className="text-[10px] text-[#4B5565] block">Grand Total</span>
                    <span className="text-sm font-bold text-[#0B1F4A] font-mono tabular-nums">
                      ₹{selectedDetailsGroup.totalAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex justify-end px-6 py-3.5 border-t border-[#E5E7EB] bg-[#F9FAFB] shrink-0">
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
        <div
          ref={editDialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="po-edit-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]"
        >
          <div className="w-full max-w-5xl bg-white border border-[#111827]/10 shadow-dialog rounded-2xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E5E7EB] shrink-0">
              <h3 id="po-edit-modal-title" className="text-sm font-bold text-[#111827] flex items-center gap-2">
                <ShoppingBag className="w-4 h-4 text-blue-900" aria-hidden="true" /> Edit Purchase Order ({editingGroup.po_number})
              </h3>
              <button
                type="button"
                aria-label="Close edit purchase order modal"
                onClick={() => setShowEditModal(false)}
                className="p-1 text-gray-700 hover:text-[#111827]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={handleEditPurchaseSubmit}
              className="flex flex-col flex-1 overflow-hidden text-xs"
            >
              <div className="p-6 overflow-y-auto space-y-5 flex-1">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">PO Number *</label>
                    <input type="text" value={editPoNumber} onChange={(e) => setEditPoNumber(e.target.value)} className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-mono" required />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Supplier Name *</label>
                    <input type="text" value={supplierName} onChange={(e) => setSupplierName(e.target.value)} className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]" required />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Supplier Contact</label>
                    <input type="text" value={editSupplierContact} onChange={(e) => setEditSupplierContact(e.target.value)} className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]" />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Supplier GSTIN</label>
                    <input type="text" value={editSupplierGst} onChange={(e) => setEditSupplierGst(e.target.value)} className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-mono" />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[#111827] font-semibold mb-1">Supplier Address</label>
                    <input type="text" value={editSupplierAddress} onChange={(e) => setEditSupplierAddress(e.target.value)} className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]" />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Invoice Ref / #</label>
                    <input type="text" value={invoiceRef} onChange={(e) => setInvoiceRef(e.target.value)} className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-mono" />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Purchase Date</label>
                    <input type="date" value={editPurchaseDate} onChange={(e) => setEditPurchaseDate(e.target.value)} className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]" />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Invoice Date</label>
                    <input type="date" value={editInvoiceDate} onChange={(e) => setEditInvoiceDate(e.target.value)} className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]" />
                  </div>
                  <div>
                    <label className="block text-[#111827] font-semibold mb-1">Due Date</label>
                    <input type="date" value={editDueDate} onChange={(e) => setEditDueDate(e.target.value)} className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]" />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[#111827] font-semibold mb-1">Storage Location</label>
                    <input type="text" value={editStorageLocation} onChange={(e) => setEditStorageLocation(e.target.value)} className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]" />
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-[#4B5565]">
                      Components in this Purchase Order ({editLines.length})
                    </p>
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-mono font-bold text-[#0B1F4A] tabular-nums">
                        Line Items Total: ₹
                        {editLines
                          .reduce((sum, l) => sum + computeEditLineTotal(l), 0)
                          .toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                      </span>
                      <button
                        type="button"
                        onClick={handleAddEditLine}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#EFF6FF] border border-blue-200 text-[#1D4ED8] font-semibold text-xs hover:bg-blue-100"
                      >
                        <Plus className="w-3.5 h-3.5" /> Add Component
                      </button>
                    </div>
                  </div>
                  <div className="max-h-[340px] overflow-y-auto space-y-3 pr-1">
                    {editLines.map((line, idx) => (
                      <div
                        key={line.id}
                        className="p-3.5 rounded-xl bg-[#F6F7F9] border border-[#111827]/8 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-mono font-semibold text-[#4B5565]">
                            Item #{idx + 1}
                          </span>
                          <div className="flex items-center gap-3">
                            <span className="font-mono font-bold text-[#0B1F4A]">
                              ₹{computeEditLineTotal(line).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                            </span>
                            {editLines.length > 1 && (
                              <button
                                type="button"
                                onClick={() => handleRemoveEditLine(line.id)}
                                className="text-red-600 hover:text-red-800 p-1 rounded hover:bg-red-50"
                                title="Remove line item"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">Component Name *</label>
                            <input type="text" required value={line.component_name} onChange={(e) => handleEditLineChange(line.id, "component_name", e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg glass-input text-[#111827] font-semibold" />
                          </div>
                          <div>
                            <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">Category</label>
                            <input type="text" value={line.component_category} onChange={(e) => handleEditLineChange(line.id, "component_category", e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg glass-input text-[#111827]" />
                          </div>
                          <div>
                            <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">HSN / SAC</label>
                            <input type="text" value={line.hsn_code} onChange={(e) => handleEditLineChange(line.id, "hsn_code", e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg glass-input text-[#111827] font-mono" />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">Description / Specs</label>
                            <input type="text" value={line.description} onChange={(e) => handleEditLineChange(line.id, "description", e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg glass-input text-[#111827]" />
                          </div>
                          <div>
                            <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">Quantity *</label>
                            <input type="number" min={1} value={line.quantity} onChange={(e) => handleEditLineChange(line.id, "quantity", parseInt(e.target.value) || 1)} className="w-full px-2.5 py-1.5 rounded-lg glass-input text-[#111827] font-bold font-mono" required />
                          </div>
                          <div>
                            <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">Unit</label>
                            <input type="text" value={line.unit} onChange={(e) => handleEditLineChange(line.id, "unit", e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg glass-input text-[#111827]" />
                          </div>
                          <div>
                            <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">Unit Cost (₹)</label>
                            <input type="number" step="0.01" min={0} value={line.unit_cost} onChange={(e) => handleEditLineChange(line.id, "unit_cost", parseFloat(e.target.value) || 0)} className="w-full px-2.5 py-1.5 rounded-lg glass-input text-[#111827] font-bold font-mono" required />
                          </div>
                          <div>
                            <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">Discount (%)</label>
                            <input type="number" step="0.1" min={0} max={100} value={line.discount} onChange={(e) => handleEditLineChange(line.id, "discount", parseFloat(e.target.value) || 0)} className="w-full px-2.5 py-1.5 rounded-lg glass-input text-[#111827] font-mono" />
                          </div>
                          <div>
                            <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">GST / Tax (%)</label>
                            <input type="number" step="0.1" min={0} max={100} value={line.tax_rate} onChange={(e) => handleEditLineChange(line.id, "tax_rate", parseFloat(e.target.value) || 0)} className="w-full px-2.5 py-1.5 rounded-lg glass-input text-[#111827] font-mono" />
                          </div>
                          <div>
                            <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">Cabinet</label>
                            <input type="text" value={line.cabinet} onChange={(e) => handleEditLineChange(line.id, "cabinet", e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg glass-input text-[#111827]" />
                          </div>
                          <div>
                            <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">Shelf</label>
                            <input type="text" value={line.shelf} onChange={(e) => handleEditLineChange(line.id, "shelf", e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg glass-input text-[#111827]" />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">Storage Location</label>
                            <input type="text" value={line.location} onChange={(e) => handleEditLineChange(line.id, "location", e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg glass-input text-[#111827]" />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Invoice-level financial adjustments */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3.5 rounded-xl bg-[#F6F7F9] border border-[#111827]/8">
                  <div>
                    <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">Addl Discount (₹)</label>
                    <input type="number" step="0.01" min={0} value={editDiscount} onChange={(e) => setEditDiscount(parseFloat(e.target.value) || 0)} className="w-full px-2.5 py-1.5 rounded-lg glass-input font-mono" />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">CGST (₹)</label>
                    <input type="number" step="0.01" min={0} value={editCgst} onChange={(e) => setEditCgst(parseFloat(e.target.value) || 0)} className="w-full px-2.5 py-1.5 rounded-lg glass-input font-mono" />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">SGST (₹)</label>
                    <input type="number" step="0.01" min={0} value={editSgst} onChange={(e) => setEditSgst(parseFloat(e.target.value) || 0)} className="w-full px-2.5 py-1.5 rounded-lg glass-input font-mono" />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">IGST (₹)</label>
                    <input type="number" step="0.01" min={0} value={editIgst} onChange={(e) => setEditIgst(parseFloat(e.target.value) || 0)} className="w-full px-2.5 py-1.5 rounded-lg glass-input font-mono" />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">Freight (₹)</label>
                    <input type="number" step="0.01" min={0} value={editFreight} onChange={(e) => setEditFreight(parseFloat(e.target.value) || 0)} className="w-full px-2.5 py-1.5 rounded-lg glass-input font-mono" />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">Packing (₹)</label>
                    <input type="number" step="0.01" min={0} value={editPacking} onChange={(e) => setEditPacking(parseFloat(e.target.value) || 0)} className="w-full px-2.5 py-1.5 rounded-lg glass-input font-mono" />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">Other Charges (₹)</label>
                    <input type="number" step="0.01" min={0} value={editOtherCharges} onChange={(e) => setEditOtherCharges(parseFloat(e.target.value) || 0)} className="w-full px-2.5 py-1.5 rounded-lg glass-input font-mono" />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#4B5565] font-semibold mb-1">Round-off (₹)</label>
                    <input type="number" step="0.01" value={editRoundOff} onChange={(e) => setEditRoundOff(parseFloat(e.target.value) || 0)} className="w-full px-2.5 py-1.5 rounded-lg glass-input font-mono" />
                  </div>
                </div>

                <div className="p-3 rounded-2xl bg-[#EFF6FF] border border-blue-200 text-[#0B1F4A] flex items-center justify-between text-[11px]">
                  <span className="font-semibold">Grand Total Purchase Order Cost:</span>
                  <span className="font-semibold text-sm font-mono tabular-nums">
                    ₹
                    {Math.max(
                      0,
                      editLines.reduce((sum, l) => sum + computeEditLineTotal(l), 0) +
                        editFreight +
                        editPacking +
                        editOtherCharges +
                        editRoundOff -
                        editDiscount,
                    ).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 px-6 py-3.5 border-t border-[#E5E7EB] bg-[#F9FAFB] shrink-0">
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
