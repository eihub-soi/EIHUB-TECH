import React, { useEffect, useState } from "react";
import { ComponentImage } from "../../components/common/ComponentImage";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import { useCart } from "../../contexts/CartContext";
import { mockEngine } from "../../services/mockEngine";
import { useD1SyncState } from "../../hooks/useD1SyncState";
import { PageErrorBanner } from "../../components/common/PageDataStatus";
import { ComponentItem } from "../../types";
import { toast } from "sonner";
import {
  ShoppingBag,
  Trash2,
  FileText,
  ArrowLeft,
  Boxes,
  Plus,
  Search,
  Calendar,
  Clock,
  User,
} from "lucide-react";

export const CartPage: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { cart, addToCart, removeFromCart, updateCartQuantity, clearCart, totalItems } =
    useCart();

  const [inventory, setInventory] = useState<ComponentItem[]>(mockEngine.getComponents());
  const [showAddPicker, setShowAddPicker] = useState(false);
  const [pickerSearch, setPickerSearch] = useState("");
  const [selectedCompId, setSelectedCompId] = useState("");
  const [selectedQty, setSelectedQty] = useState(1);

  const { isLoading: isSyncLoading, error: syncError, retry: retrySync } = useD1SyncState(() => {
    setInventory(mockEngine.getComponents());
  });

  // Requirements Form Fields
  const [purpose, setPurpose] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [toTime, setToTime] = useState("17:00");
  const [projectGuide, setProjectGuide] = useState("");
  const [projectDescription, setProjectDescription] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const filteredInventory = inventory.filter((c) => {
    if (c.is_active === false) return false;
    if (c.available_stock <= 0) return false;
    const q = pickerSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      c.category.toLowerCase().includes(q) ||
      (c.sku || "").toLowerCase().includes(q)
    );
  });

  const handleAddComponentRow = () => {
    const comp = inventory.find((c) => c.id === selectedCompId);
    if (!comp) {
      toast.error("Please select a component from inventory");
      return;
    }
    if (comp.is_active === false) {
      toast.error(`${comp.name} is currently disabled and cannot be requested`);
      return;
    }
    if (comp.available_stock <= 0) {
      toast.error(`${comp.name} is out of stock`);
      return;
    }
    const existing = cart.find((i) => i.component.id === comp.id);
    const totalDesired = (existing?.quantity || 0) + selectedQty;
    if (totalDesired > comp.available_stock) {
      toast.error(`Only ${comp.available_stock} unit(s) of ${comp.name} available`);
      return;
    }
    addToCart(comp, selectedQty);
    toast.success(
      existing
        ? `Combined ${comp.name} quantity to ${totalDesired}`
        : `Added ${selectedQty}x ${comp.name}`,
    );
    setSelectedCompId("");
    setSelectedQty(1);
    setPickerSearch("");
    setShowAddPicker(false);
  };

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cart.length === 0 || !user || isSubmitting) return;

    const disabledItem = cart.find((item) => {
      const latest = inventory.find((c) => c.id === item.component.id);
      return item.component.is_active === false || latest?.is_active === false;
    });
    if (disabledItem) {
      toast.error(`${disabledItem.component.name} is currently disabled. Remove it from your cart before submitting.`);
      return;
    }

    if (!purpose.trim()) {
      toast.error("Please type your project purpose");
      return;
    }
    if (!fromDate) {
      toast.error("Please select a From Date");
      return;
    }
    if (!toDate) {
      toast.error("Please select a To Date");
      return;
    }
    if (new Date(toDate) < new Date(fromDate)) {
      toast.error("To Date cannot be earlier than From Date");
      return;
    }
    if (!projectGuide.trim()) {
      toast.error("Please type your project guide name");
      return;
    }
    if (!projectDescription.trim()) {
      toast.error("Please type your project description");
      return;
    }

    setIsSubmitting(true);
    try {
      const start = new Date(fromDate);
      const end = new Date(toDate);
      const days = Math.max(
        1,
        Math.ceil((end.getTime() - start.getTime()) / (1000 * 3600 * 24)),
      );

      const formatTimeTo12Hour = (time24: string) => {
        if (!time24) return "05:00 PM";
        const [hoursStr, minutesStr] = time24.split(":");
        let hours = parseInt(hoursStr, 10);
        const minutes = parseInt(minutesStr, 10);
        const ampm = hours >= 12 ? "PM" : "AM";
        hours = hours % 12;
        hours = hours ? hours : 12;
        const minutesFormatted = minutes < 10 ? '0' + minutes : minutes;
        const hoursFormatted = hours < 10 ? '0' + hours : hours;
        return `${hoursFormatted}:${minutesFormatted} ${ampm}`;
      };

      const fullPurpose = `Project Purpose: ${purpose}\nFrom Date: ${fromDate}\nTo Date: ${toDate}\nTo Time: ${formatTimeTo12Hour(toTime)}\nProject Guide: ${projectGuide}\nDescription: ${projectDescription}`;
      const created = await mockEngine.submitMultiBorrowRequest(
        user.id,
        cart.map((item) => ({
          component_id: item.component.id,
          quantity: item.quantity,
        })),
        fullPurpose,
        days,
      );

      toast.success(
        `Submitted request ${created.request_code} with ${cart.length} component(s) (${totalItems} units) to ${projectGuide}!`,
      );
      clearCart();
      navigate("/student/requests");
    } catch (err: any) {
      toast.error(err.message || "Failed to submit borrow request");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-4 sm:space-y-6 mobile-page-enter">
      <PageErrorBanner error={syncError} onRetry={retrySync} isRetrying={isSyncLoading} />
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => navigate("/student/browse")}
            aria-label="Back to Browse Components"
            className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 flex items-center justify-center p-2 rounded-xl bg-white border border-[#E5E7EB] hover:border-[#60A5FA] text-gray-700 hover:text-[#111827] transition-colors shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <h1 className="text-xl sm:text-2xl font-semibold text-[#111827] tracking-tight flex items-center gap-2">
              <ShoppingBag className="w-5 h-5 text-[#1D4ED8]" aria-hidden="true" />{" "}
              Requirements Cart
            </h1>
            <p className="text-xs text-[#4B5565] mt-0.5">
              Add multiple components and submit them under one request code
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setShowAddPicker((prev) => !prev)}
          className="min-h-[44px] sm:min-h-0 px-4 py-2 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 w-full sm:w-auto"
        >
          <Plus className="w-4 h-4" /> Add Component
        </button>
      </div>

      {showAddPicker && (
        <div className="p-4 rounded-2xl bg-white border border-[#1D4ED8]/25 shadow-card space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end text-xs">
            <div className="md:col-span-4">
              <label className="block text-[#111827] font-semibold mb-1">Search Inventory</label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#4B5565] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={pickerSearch}
                  onChange={(e) => setPickerSearch(e.target.value)}
                  placeholder="Filter by name, category, SKU..."
                  className="w-full pl-8 pr-3 py-2 rounded-xl glass-input text-[#111827]"
                />
              </div>
            </div>
            <div className="md:col-span-5">
              <label className="block text-[#111827] font-semibold mb-1">Select Component</label>
              <select
                value={selectedCompId}
                onChange={(e) => setSelectedCompId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
              >
                <option value="">-- Choose Component --</option>
                {filteredInventory.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.category}) — Avail: {c.available_stock}
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-1">
              <label className="block text-[#111827] font-semibold mb-1">Qty</label>
              <input
                type="number"
                min={1}
                value={selectedQty}
                onChange={(e) => setSelectedQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
                className="w-full px-2.5 py-2 rounded-xl glass-input text-[#111827] font-bold"
              />
            </div>
            <div className="md:col-span-2">
              <button
                type="button"
                onClick={handleAddComponentRow}
                className="w-full py-2 rounded-xl bg-[#16A34A] hover:bg-emerald-700 text-white font-bold"
              >
                Add Row
              </button>
            </div>
          </div>
        </div>
      )}

      {cart.length === 0 ? (
        <div className="p-12 rounded-2xl border border-dashed border-[#111827]/15 bg-white text-center space-y-4 max-w-lg mx-auto mt-8">
          <div className="w-14 h-14 rounded-xl bg-[#F6F7F9] border border-[#111827]/8 flex items-center justify-center mx-auto text-[#4B5565]">
            <ShoppingBag className="w-8 h-8" />
          </div>
          <div>
            <p className="text-[#111827] text-sm font-bold">
              Your requirements cart is empty
            </p>
            <p className="text-xs text-slate-450 mt-1">
              Add electronic components from the inventory first to request
              them.
            </p>
          </div>
          <button
            onClick={() => navigate("/student/browse")}
            className="px-5 py-2.5 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-bold transition-colors flex items-center gap-2 mx-auto"
          >
            <Boxes className="w-4 h-4" />
            <span>Browse Components</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Cart Item Cards list */}
          <div className="lg:col-span-2 space-y-3.5">
            {cart.map((item) => (
              <div
                key={item.component.id}
                className="flex flex-col sm:flex-row items-start sm:items-center justify-between p-3.5 sm:p-4 rounded-2xl bg-white border border-[#111827]/8 shadow-card gap-3 sm:gap-4"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <ComponentImage
                    src={item.component.image_url}
                    name={item.component.name}
                    className="w-14 h-14 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB] p-1 shrink-0"
                    imgClassName="w-full h-full object-contain"
                    textClassName="text-[10px] font-semibold text-[#334155] line-clamp-2"
                  />
                  <div className="min-w-0">
                    <h3 className="text-xs sm:text-sm font-semibold text-[#111827] truncate">
                      {item.component.name}
                    </h3>
                    <p className="text-[11px] text-[#4B5565] mt-0.5">
                      {item.component.category}
                    </p>
                    <p className="text-[10px] text-[#4B5565] truncate">
                      Cabinet: {item.component.cabinet} · SKU:{" "}
                      {item.component.sku}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3 w-full sm:w-auto justify-between sm:justify-end border-t sm:border-t-0 border-[#111827]/8 pt-3 sm:pt-0">
                  <div className="flex items-center bg-white border border-[#E5E7EB] rounded-xl overflow-hidden shadow-inner">
                    <button
                      type="button"
                      onClick={() =>
                        updateCartQuantity(item.component.id, item.quantity - 1)
                      }
                      className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 px-3 py-1 text-gray-700 hover:text-[#111827] font-semibold text-xs transition-colors"
                    >
                      -
                    </button>
                    <span className="px-2.5 font-semibold text-[#111827] text-xs tabular-nums">
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        updateCartQuantity(item.component.id, item.quantity + 1)
                      }
                      disabled={item.quantity >= item.component.available_stock}
                      className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 px-3 py-1 text-gray-700 hover:text-[#111827] font-semibold text-xs transition-colors disabled:opacity-40"
                    >
                      +
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => removeFromCart(item.component.id)}
                    className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 flex items-center justify-center p-2 rounded-xl bg-red-50 hover:bg-red-100 text-[#DC2626] border border-red-200 transition-colors"
                    title="Remove from cart"
                    aria-label={`Remove ${item.component.name} from cart`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}

            <div className="flex items-center justify-between pt-2">
              <button
                onClick={clearCart}
                className="px-4 py-2 rounded-xl bg-white border border-[#E5E7EB] hover:border-slate-500 text-gray-700 hover:text-[#111827] text-xs font-bold transition-colors"
              >
                Clear Cart
              </button>
              <div className="text-right">
                <span className="text-xs text-blue-900 font-bold">
                  {cart.length} distinct component(s) • {totalItems} total units
                </span>
              </div>
            </div>
          </div>

          {/* Borrow Request Form */}
          <div className="p-6 rounded-2xl bg-white border border-[#111827]/8 shadow-card space-y-5">
            <h3 className="text-sm font-semibold text-[#111827] flex items-center gap-2 border-b border-[#111827]/8 pb-3">
              <FileText className="w-4 h-4 text-[#1D4ED8]" aria-hidden="true" />{" "}
              Borrow Request Form
            </h3>

            <form onSubmit={handleSubmitRequest} className="space-y-4 text-xs">
              <div>
                <label className="block text-[#111827] font-semibold mb-1">
                  Project Purpose / Topic
                </label>
                <input
                  type="text"
                  value={purpose}
                  onChange={(e) => setPurpose(e.target.value)}
                  placeholder="E.g. Smart IoT Irrigation Circuit"
                  className="w-full px-3 py-2.5 rounded-xl glass-input text-[#111827] font-semibold"
                  required
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[#111827] font-semibold mb-1 flex items-center gap-1 text-[11px] whitespace-nowrap">
                    <Calendar className="w-3.5 h-3.5 text-blue-900" /> From Date
                  </label>
                  <input
                    type="date"
                    value={fromDate}
                    onChange={(e) => setFromDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-semibold text-xs"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[#111827] font-semibold mb-1 flex items-center gap-1 text-[11px] whitespace-nowrap">
                    <Calendar className="w-3.5 h-3.5 text-blue-900" /> To Date
                  </label>
                  <input
                    type="date"
                    value={toDate}
                    onChange={(e) => setToDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-semibold text-xs"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[#111827] font-semibold mb-1 flex items-center gap-1 text-[11px] whitespace-nowrap">
                    <Clock className="w-3.5 h-3.5 text-indigo-900" /> To Time
                  </label>
                  <input
                    type="time"
                    value={toTime}
                    onChange={(e) => setToTime(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-semibold text-xs"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block text-[#111827] font-semibold mb-1 flex items-center gap-1">
                  <User className="w-3.5 h-3.5 text-emerald-900" /> Project
                  Guide
                </label>
                <input
                  type="text"
                  list="faculty-guides-list"
                  value={projectGuide}
                  onChange={(e) => setProjectGuide(e.target.value)}
                  placeholder="Type project guide (e.g. Prof. Robert Chen)"
                  className="w-full px-3 py-2.5 rounded-xl glass-input text-[#111827] font-semibold"
                  required
                />
                <datalist id="faculty-guides-list">
                  {mockEngine
                    .getProfiles()
                    .filter((p) => p.role === "faculty" && p.full_name)
                    .map((fac) => (
                      <option key={fac.id} value={fac.full_name} />
                    ))}
                </datalist>
              </div>

              <div>
                <label className="block text-[#111827] font-semibold mb-1 flex items-center gap-1">
                  <FileText className="w-3.5 h-3.5 text-amber-900" /> Description
                  & Hardware Notes
                </label>
                <textarea
                  rows={3}
                  value={projectDescription}
                  onChange={(e) => setProjectDescription(e.target.value)}
                  placeholder="Circuit description or component usage pinouts..."
                  className="w-full px-3 py-2.5 rounded-xl glass-input text-[#111827] resize-none"
                  required
                />
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-2.5 px-4 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white font-semibold text-sm transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {isSubmitting
                  ? "Submitting Borrowing Request..."
                  : "Submit Hardware Request"}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
