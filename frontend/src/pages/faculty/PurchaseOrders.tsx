import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { mockEngine } from "../../services/mockEngine";
import { useAuth } from "../../contexts/AuthContext";
import { formatDateOnly, parseUTCDate } from "../../utils/timestamp";
import { PurchaseOrder, ComponentCategory } from "../../types";
import { ConfirmDialog } from "../../components/common/ConfirmDialog";
import { toast } from "sonner";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import {
  ShoppingBag,
  Plus,
  Search,
  TrendingUp,
  DollarSign,
  CheckCircle2,
  X,
  Building2,
  Boxes,
  FileText,
  Eye,
  Edit3,
  Trash2,
} from "lucide-react";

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
    mockEngine.syncWithD1(true);
    const unsub = mockEngine.subscribe(() => {
      setPurchases(mockEngine.getPurchases());
      setComponents(mockEngine.getComponents());
    });
    return unsub;
  }, []);
  const [searchQuery, setSearchQuery] = useState("");
  const [showCreateModal, setShowCreateModal] = useState(false);

  // Actions state
  const [showDetailsModal, setShowDetailsModal] = useState(false);
  const [selectedDetailsPO, setSelectedDetailsPO] =
    useState<PurchaseOrder | null>(null);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingPO, setEditingPO] = useState<PurchaseOrder | null>(null);

  useEscapeKey(() => setShowCreateModal(false), showCreateModal);
  useEscapeKey(() => setShowDetailsModal(false), showDetailsModal);
  useEscapeKey(() => setShowEditModal(false), showEditModal);

  // Form State (Start empty so user enters their own data manually)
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

  const handleOpenEdit = (po: PurchaseOrder) => {
    setEditingPO(po);
    setSelectedComponentId(po.component_id || "custom");
    setCustomComponentName(po.component_name);
    setSupplierName(po.supplier_name);
    setCategory(po.component_category);
    setQuantity(po.quantity);
    setUnitCost(po.unit_cost);
    setInvoiceRef(po.invoice_ref || "");
    setCabinet(po.cabinet || "");
    setShelf(po.shelf || "");
    setShowEditModal(true);
  };

  const [isSubmittingPO, setIsSubmittingPO] = useState(false);

  const handleEditPurchaseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPO || isSubmittingPO) return;
    setIsSubmittingPO(true);
    try {
      await mockEngine.updatePurchaseOrder(editingPO.id, {
        supplier_name: supplierName,
        quantity,
        unit_cost: unitCost,
        total_cost: quantity * unitCost,
        invoice_ref: invoiceRef,
        cabinet,
        shelf,
      });
      toast.success("Purchase order updated successfully!");
      setPurchases(mockEngine.getPurchases());
      setShowEditModal(false);
      setEditingPO(null);
    } catch (err: any) {
      toast.error(err.message || "Failed to update purchase order");
    } finally {
      setIsSubmittingPO(false);
    }
  };

  const [deletePOTarget, setDeletePOTarget] = useState<PurchaseOrder | null>(null);
  const [isDeletingPO, setIsDeletingPO] = useState(false);

  const handleDeletePO = (po: PurchaseOrder) => {
    setDeletePOTarget(po);
  };

  const handleConfirmDeletePO = async () => {
    if (!deletePOTarget || isDeletingPO) return;
    setIsDeletingPO(true);
    try {
      await mockEngine.deletePurchaseOrder(deletePOTarget.id);
      toast.success("Purchase order deleted!");
      setPurchases(mockEngine.getPurchases());
      setDeletePOTarget(null);
    } catch (err: any) {
      toast.error(err.message || "Failed to delete purchase order");
    } finally {
      setIsDeletingPO(false);
    }
  };

  const sortedPurchases = [...purchases].sort((a, b) => {
    const dateA = parseUTCDate(a.purchased_at || a.created_at).getTime();
    const dateB = parseUTCDate(b.purchased_at || b.created_at).getTime();
    return dateB - dateA;
  });

  const filteredPurchases = sortedPurchases.filter(
    (p) =>
      p.po_number.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.supplier_name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.component_name.toLowerCase().includes(searchQuery.toLowerCase()),
  );

  const totalCostSum = purchases.reduce((acc, p) => acc + p.total_cost, 0);
  const totalUnitsSum = purchases.reduce((acc, p) => acc + p.quantity, 0);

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

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-black tracking-tight">
            Stock Purchase & Procurement Orders
          </h1>
          <p className="text-xs text-gray-700 mt-0.5">
            Procure hardware stock from suppliers and automatically update
            inventory stock counts
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate(user?.role === 'admin' ? '/admin/imports?tab=ocr' : '/faculty/imports?tab=ocr')}
            className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs transition-all hover:scale-105 shadow-xs"
          >
            <FileText className="w-4 h-4" /> Import Bill (OCR)
          </button>
          <button
            onClick={() => setShowCreateModal(true)}
            className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-bold text-xs transition-all hover:scale-105"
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
          <h3 className="text-2xl font-extrabold text-black">
            {purchases.length} Orders
          </h3>
        </div>

        <div className="p-5 rounded-2xl glass-card border border-[#E5E7EB] space-y-1">
          <p className="text-xs text-gray-700 font-semibold flex items-center gap-1.5">
            <DollarSign className="w-4 h-4 text-emerald-900" /> Total
            Expenditure
          </p>
          <h3 className="text-2xl font-extrabold text-emerald-900">
            ₹
            {totalCostSum.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
          </h3>
        </div>

        <div className="p-5 rounded-2xl glass-card border border-[#E5E7EB] space-y-1">
          <p className="text-xs text-gray-700 font-semibold flex items-center gap-1.5">
            <TrendingUp className="w-4 h-4 text-amber-900" /> Units Procured &
            Stocked
          </p>
          <h3 className="text-2xl font-extrabold text-amber-900">
            +{totalUnitsSum} Units
          </h3>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="p-4 rounded-2xl glass-card border border-[#E5E7EB] flex items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-gray-700 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by PO code, supplier name, or component..."
            className="w-full pl-10 pr-4 py-2 rounded-2xl glass-input text-xs"
          />
        </div>
      </div>

      {/* Purchase Orders Table */}
      <div className="glass-card rounded-2xl border border-[#E5E7EB] overflow-hidden ">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-white text-[10px] font-bold uppercase tracking-wider text-gray-700">
                <th className="py-3.5 px-6">PO Number</th>
                <th className="py-3.5 px-6">Component Purchased</th>
                <th className="py-3.5 px-6">Supplier</th>
                <th className="py-3.5 px-6">Qty</th>
                <th className="py-3.5 px-6">Unit / Total Cost</th>
                <th className="py-3.5 px-6">Storage Rack</th>
                <th className="py-3.5 px-6">Purchased By</th>
                <th className="py-3.5 px-6">Status</th>
                <th className="py-3.5 px-6 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-xs">
              {filteredPurchases.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-gray-600">
                    No purchase orders recorded yet.
                  </td>
                </tr>
              ) : (
              filteredPurchases.map((po) => (
                <tr key={po.id} className="hover:bg-white transition-colors">
                  <td className="py-4 px-6 font-mono font-bold text-indigo-900">
                    {po.po_number}
                  </td>
                  <td className="py-4 px-6">
                    <p className="font-bold text-black">{po.component_name}</p>
                    <p className="text-[10px] text-gray-700">
                      {po.component_category}
                    </p>
                  </td>
                  <td className="py-4 px-6 text-black font-semibold">
                    {po.supplier_name}
                  </td>
                  <td className="py-4 px-6 font-extrabold text-emerald-900">
                    +{po.quantity}
                  </td>
                  <td className="py-4 px-6">
                    <p className="font-bold text-black">
                      ₹
                      {po.total_cost.toLocaleString("en-IN", {
                        minimumFractionDigits: 2,
                      })}
                    </p>
                    <p className="text-[10px] text-gray-700">
                      ₹{po.unit_cost.toFixed(2)} / unit
                    </p>
                  </td>
                  <td className="py-4 px-6 text-gray-700">
                    {po.cabinet}, {po.shelf}
                  </td>
                  <td className="py-4 px-6 text-black">
                    {po.purchased_by_name}
                  </td>
                  <td className="py-4 px-6">
                    <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-emerald-500/20 text-emerald-900 border border-emerald-500/30 flex items-center gap-1 w-fit">
                      <CheckCircle2 className="w-3 h-3" /> Delivered & Stocked
                    </span>
                  </td>
                  <td className="py-4 px-6 text-right">
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedDetailsPO(po);
                          setShowDetailsModal(true);
                        }}
                        className="p-1.5 rounded-lg bg-[#E6F0FF] border border-[#E5E7EB] text-gray-700 hover:text-black hover:bg-[#E6F0FF] transition-colors"
                        title="View Details"
                        aria-label={`View details for ${po.po_number}`}
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleOpenEdit(po)}
                        className="p-1.5 rounded-lg bg-[#EFF6FF] border border-blue-200 text-[#0B1F4A] hover:text-white hover:bg-[#0B1F4A] transition-colors"
                        title="Edit PO"
                        aria-label={`Edit ${po.po_number}`}
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeletePO(po)}
                        className="p-1.5 rounded-lg bg-rose-600/10 border border-rose-500/20 text-rose-900 hover:text-black hover:bg-rose-600 transition-colors"
                        title="Delete PO"
                        aria-label={`Delete ${po.po_number}`}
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
      </div>

      {/* Create Purchase Order Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]">
          <div className="w-full max-w-lg bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-3">
              <h3 className="text-sm font-bold text-black flex items-center gap-2">
                <ShoppingBag className="w-4 h-4 text-blue-900" /> New Hardware
                Purchase Order
              </h3>
              <button
                onClick={() => setShowCreateModal(false)}
                className="p-1 text-gray-700 hover:text-black"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleCreatePurchaseSubmit}
              className="space-y-4 text-xs"
            >
              <div>
                <label className="block text-black font-semibold mb-1">
                  Select Hardware Component
                </label>
                <select
                  value={selectedComponentId}
                  onChange={(e) => handleComponentSelectChange(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl glass-input text-black"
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
                  <label className="block text-black font-semibold mb-1">
                    New Component Name
                  </label>
                  <input
                    type="text"
                    value={customComponentName}
                    onChange={(e) => setCustomComponentName(e.target.value)}
                    placeholder="E.g. Raspberry Pi Pico W"
                    className="w-full px-3 py-2 rounded-xl glass-input text-black"
                    required
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-black font-semibold mb-1">
                    Supplier Name
                  </label>
                  <input
                    type="text"
                    value={supplierName}
                    onChange={(e) => setSupplierName(e.target.value)}
                    placeholder="Element14 / Mouser / RS"
                    className="w-full px-3 py-2 rounded-xl glass-input text-black"
                    required
                  />
                </div>

                <div>
                  <label className="block text-black font-semibold mb-1">
                    Invoice Ref / Code
                  </label>
                  <input
                    type="text"
                    value={invoiceRef}
                    onChange={(e) => setInvoiceRef(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-black font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-black font-semibold mb-1">
                    Quantity Purchased
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={quantity}
                    onChange={(e) => setQuantity(parseInt(e.target.value) || 1)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-black font-bold"
                    required
                  />
                </div>

                <div>
                  <label className="block text-black font-semibold mb-1">
                    Unit Cost (₹ INR)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={unitCost}
                    onChange={(e) =>
                      setUnitCost(parseFloat(e.target.value) || 0)
                    }
                    className="w-full px-3 py-2 rounded-xl glass-input text-black font-bold"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-black font-semibold mb-1">
                    Destination Cabinet
                  </label>
                  <input
                    type="text"
                    value={cabinet}
                    onChange={(e) => setCabinet(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-black"
                  />
                </div>

                <div>
                  <label className="block text-black font-semibold mb-1">
                    Shelf Location
                  </label>
                  <input
                    type="text"
                    value={shelf}
                    onChange={(e) => setShelf(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-black"
                  />
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-emerald-950/40 border border-emerald-500/30 text-emerald-900 flex items-center justify-between text-[11px]">
                <span>Total Purchase Order Cost:</span>
                <span className="font-extrabold text-sm">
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
                  className="px-4 py-2 text-gray-700 hover:text-black"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingPO}
                  className="px-5 py-2.5 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold "
                >
                  {isSubmittingPO ? "Saving..." : "Confirm Purchase & Add Stock"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* View Purchase Order Details Modal */}
      {showDetailsModal && selectedDetailsPO && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]">
          <div className="w-full max-w-md bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-5 max-h-[90vh] overflow-y-auto text-xs">
            <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-3">
              <h3 className="text-sm font-bold text-black flex items-center gap-2">
                <ShoppingBag className="w-4 h-4 text-blue-900" /> Purchase
                Order Details
              </h3>
              <button
                onClick={() => setShowDetailsModal(false)}
                className="p-1 rounded-xl text-gray-700 hover:text-black"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-4">
              <div className="flex flex-col items-center text-center p-4 rounded-2xl bg-white border border-white/5 space-y-2">
                <div className="w-12 h-12 rounded-2xl bg-[#E6F0FF] text-blue-900 flex items-center justify-center border border-[#60A5FA] font-mono font-bold text-sm">
                  PO
                </div>
                <div>
                  <h4 className="text-sm font-bold text-black">
                    {selectedDetailsPO.po_number}
                  </h4>
                  <p className="text-[10px] text-gray-700">
                    Purchased at{" "}
                    {selectedDetailsPO.purchased_at
                      ? formatDateOnly(selectedDetailsPO.purchased_at)
                      : "N/A"}
                  </p>
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="grid grid-cols-2 gap-3 p-3 rounded-2xl bg-white border border-white/5">
                  <div>
                    <span className="text-[10px] text-[#6B7280] block">
                      Component Name
                    </span>
                    <span className="font-semibold text-black">
                      {selectedDetailsPO.component_name}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#6B7280] block">
                      Category
                    </span>
                    <span className="font-semibold text-black">
                      {selectedDetailsPO.component_category}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 p-3 rounded-2xl bg-white border border-white/5">
                  <div>
                    <span className="text-[10px] text-[#6B7280] block">
                      Supplier
                    </span>
                    <span className="font-semibold text-black">
                      {selectedDetailsPO.supplier_name}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#6B7280] block">
                      Invoice Reference
                    </span>
                    <span className="font-semibold text-black font-mono">
                      {selectedDetailsPO.invoice_ref || "N/A"}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 p-3 rounded-2xl bg-white border border-white/5">
                  <div>
                    <span className="text-[10px] text-[#6B7280] block">
                      Quantity Purchased
                    </span>
                    <span className="font-semibold text-emerald-900 font-mono">
                      +{selectedDetailsPO.quantity} units
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#6B7280] block">
                      Storage Rack Location
                    </span>
                    <span className="font-semibold text-black">
                      {selectedDetailsPO.cabinet || "N/A"},{" "}
                      {selectedDetailsPO.shelf || "N/A"}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 p-3 rounded-2xl bg-white border border-white/5">
                  <div>
                    <span className="text-[10px] text-[#6B7280] block">
                      Unit Cost
                    </span>
                    <span className="font-semibold text-black">
                      ₹
                      {selectedDetailsPO.unit_cost.toLocaleString("en-IN", {
                        minimumFractionDigits: 2,
                      })}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#6B7280] block">
                      Total Expenditure
                    </span>
                    <span className="font-semibold text-emerald-900">
                      ₹
                      {selectedDetailsPO.total_cost.toLocaleString("en-IN", {
                        minimumFractionDigits: 2,
                      })}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 p-3 rounded-2xl bg-white border border-white/5">
                  <div>
                    <span className="text-[10px] text-[#6B7280] block">
                      Purchased By
                    </span>
                    <span className="font-semibold text-indigo-900">
                      {selectedDetailsPO.purchased_by_name}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => setShowDetailsModal(false)}
                  className="px-5 py-2 rounded-xl bg-white hover:bg-[#E6F0FF] text-black font-bold transition-colors"
                >
                  Close Detail Panel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Edit Purchase Order Modal */}
      {showEditModal && editingPO && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]">
          <div className="w-full max-w-lg bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-3">
              <h3 className="text-sm font-bold text-black flex items-center gap-2">
                <ShoppingBag className="w-4 h-4 text-blue-900" /> Edit Purchase
                Order
              </h3>
              <button
                onClick={() => setShowEditModal(false)}
                className="p-1 text-gray-700 hover:text-black"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleEditPurchaseSubmit}
              className="space-y-4 text-xs"
            >
              <div>
                <label className="block text-black font-semibold mb-1">
                  Component Purchased
                </label>
                <input
                  type="text"
                  value={customComponentName}
                  disabled
                  className="w-full px-3 py-2 rounded-xl glass-input text-gray-700 cursor-not-allowed bg-white"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-black font-semibold mb-1">
                    Supplier Name
                  </label>
                  <input
                    type="text"
                    value={supplierName}
                    onChange={(e) => setSupplierName(e.target.value)}
                    placeholder="Element14 / Mouser / RS"
                    className="w-full px-3 py-2 rounded-xl glass-input text-black"
                    required
                  />
                </div>

                <div>
                  <label className="block text-black font-semibold mb-1">
                    Invoice Ref / Code
                  </label>
                  <input
                    type="text"
                    value={invoiceRef}
                    onChange={(e) => setInvoiceRef(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-black font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-black font-semibold mb-1">
                    Quantity Purchased
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={quantity}
                    onChange={(e) => setQuantity(parseInt(e.target.value) || 1)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-black font-bold"
                    required
                  />
                </div>

                <div>
                  <label className="block text-black font-semibold mb-1">
                    Unit Cost (₹ INR)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={unitCost}
                    onChange={(e) =>
                      setUnitCost(parseFloat(e.target.value) || 0)
                    }
                    className="w-full px-3 py-2 rounded-xl glass-input text-black font-bold"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-black font-semibold mb-1">
                    Destination Cabinet
                  </label>
                  <input
                    type="text"
                    value={cabinet}
                    onChange={(e) => setCabinet(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-black"
                  />
                </div>

                <div>
                  <label className="block text-black font-semibold mb-1">
                    Shelf Location
                  </label>
                  <input
                    type="text"
                    value={shelf}
                    onChange={(e) => setShelf(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-black"
                  />
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-emerald-950/40 border border-emerald-500/30 text-emerald-900 flex items-center justify-between text-[11px]">
                <span>Total Purchase Order Cost:</span>
                <span className="font-extrabold text-sm">
                  ₹
                  {(quantity * unitCost).toLocaleString("en-IN", {
                    minimumFractionDigits: 2,
                  })}
                </span>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2 border-t border-[#E5E7EB]">
                <button
                  type="button"
                  onClick={() => setShowEditModal(false)}
                  className="px-4 py-2 text-gray-700 hover:text-black"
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
        isOpen={deletePOTarget !== null}
        title="Delete Purchase Order"
        description={`Are you sure you want to delete purchase order ${deletePOTarget?.po_number || ""}?`}
        confirmLabel="Delete Order"
        variant="danger"
        isSubmitting={isDeletingPO}
        onCancel={() => setDeletePOTarget(null)}
        onConfirm={handleConfirmDeletePO}
      />
    </div>
  );
};
