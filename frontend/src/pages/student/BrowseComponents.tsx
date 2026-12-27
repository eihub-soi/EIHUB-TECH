import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { mockEngine } from "../../services/mockEngine";
import { useD1SyncState } from "../../hooks/useD1SyncState";
import { PageErrorBanner } from "../../components/common/PageDataStatus";
import { useAuth } from "../../contexts/AuthContext";
import { useCart } from "../../contexts/CartContext";
import { ComponentItem, ComponentCategory } from "../../types";
import { PaginationBar } from "../../components/common/PaginationBar";
import { usePagination } from "../../hooks/usePagination";
import { toast } from "sonner";
import {
  Search,
  Plus,
  CheckCircle2,
  AlertCircle,
  X,
  Info,
  ShoppingBag,
  Trash2,
  Calendar,
  User,
  ArrowRight,
  FileText,
  Sparkles,
} from "lucide-react";

export function getStudentComponentDescription(raw?: string | null): string | null {
  if (!raw) return null;
  let cleaned = String(raw).trim();
  if (!cleaned) return null;

  // Strip appended "[Imported Metadata] ..." block if present after a real description
  cleaned = cleaned.split(/\s*\|\s*\[Imported Metadata\]/i)[0].trim();

  if (
    !cleaned ||
    /^\[Imported Metadata\]/i.test(cleaned) ||
    /^Imported via Purchase Bill OCR\b/i.test(cleaned) ||
    /^Invoice Item:\s*/i.test(cleaned) ||
    /\b(OCR CONFIDENCE|VERIFIED NEW|Price:\s*\d|Features:\s*)/i.test(cleaned)
  ) {
    return null;
  }
  return cleaned;
}

export function hasValidImageUrl(url?: string | null): boolean {
  if (!url || typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  return (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("data:image/")
  );
}

export const BrowseComponents: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const {
    cart,
    addToCart,
    removeFromCart,
    updateCartQuantity,
    clearCart,
    totalItems,
  } = useCart();

  const [components, setComponents] = useState<ComponentItem[]>(
    mockEngine.getComponents(),
  );
  const { isLoading: isSyncLoading, error: syncError, retry: retrySync } = useD1SyncState(() => {
    setComponents(mockEngine.getComponents());
  });
  const [selectedCategory, setSelectedCategory] = useState<
    ComponentCategory | "All"
  >("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  const activeComponents = components.filter((c) => c.is_active !== false);

  const categoriesList = [
    "All",
    ...Array.from(new Set(activeComponents.map((c) => c.category))),
  ];

  // Checkout Wizard Modal State
  const [, setShowCartCheckoutModal] = useState(false);
  const [checkoutStep, setCheckoutStep] = useState<1 | 2>(1);

  // Requirements Form Fields (Start empty so student enters their own data)
  const [purpose, setPurpose] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [projectGuide, setProjectGuide] = useState("");
  const [projectDescription, setProjectDescription] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const filteredComponents = activeComponents.filter((comp) => {
    const matchesCategory =
      selectedCategory === "All" || comp.category === selectedCategory;
    const matchesSearch =
      (comp.name || "").toLowerCase().includes(searchQuery.trim().toLowerCase()) ||
      (comp.sku || "").toLowerCase().includes(searchQuery.trim().toLowerCase()) ||
      (comp.category || "").toLowerCase().includes(searchQuery.trim().toLowerCase()) ||
      (getStudentComponentDescription(comp.description) || "").toLowerCase().includes(searchQuery.trim().toLowerCase());
    return matchesCategory && matchesSearch;
  });

  const sortedComponents = [...filteredComponents].sort((a, b) => {
    const aAvail = Number(a.available_stock ?? 0) > 0 ? 0 : 1;
    const bAvail = Number(b.available_stock ?? 0) > 0 ? 0 : 1;
    if (aAvail !== bAvail) return aAvail - bAvail;
    const nameA = (a.name || "").trim().toLowerCase();
    const nameB = (b.name || "").trim().toLowerCase();
    const nameCmp = nameA.localeCompare(nameB, "en", { sensitivity: "base" });
    if (nameCmp !== 0) return nameCmp;
    const idA = String(a.id || "");
    const idB = String(b.id || "");
    return idA < idB ? -1 : idA > idB ? 1 : 0;
  });

  const {
    currentPage,
    totalPages,
    totalItems: totalFilteredComponents,
    pageSize,
    pageItems: pagedComponents,
    goPrev,
    goNext,
  } = usePagination(sortedComponents, [selectedCategory, searchQuery]);

  const handleAddToCart = (comp: ComponentItem) => {
    if (comp.is_active === false) {
      toast.error("This component is currently disabled and cannot be requested.");
      return;
    }
    if (comp.available_stock <= 0) {
      toast.error("Item is currently out of stock.");
      return;
    }
    addToCart(comp, 1);
    toast.success(`Added ${comp.name} to your Requirements Cart!`);
  };

  const handleConfirmCartRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cart.length === 0 || !user) return;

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
      // Calculate days difference
      const start = new Date(fromDate);
      const end = new Date(toDate);
      const days = Math.max(
        1,
        Math.ceil((end.getTime() - start.getTime()) / (1000 * 3600 * 24)),
      );

      const fullPurpose = `Project Purpose: ${purpose}\nFrom Date: ${fromDate}\nTo Date: ${toDate}\nProject Guide: ${projectGuide}\nDescription: ${projectDescription}`;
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
        `Submitted request ${created.request_code} for ${cart.length} component(s) to ${projectGuide}.`,
      );
      setComponents(mockEngine.getComponents()); // refresh stock
      clearCart();
      setShowCartCheckoutModal(false);
      navigate("/student/requests");
    } catch (err: any) {
      toast.error(err.message || "Failed to submit cart request");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageErrorBanner error={syncError} onRetry={retrySync} isRetrying={isSyncLoading} />
      {/* Header & Search Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#111827] tracking-tight">
            Browse Lab Components
          </h1>
          <p className="text-xs text-gray-700 mt-0.5">
            Select hardware requirements into your cart and submit project
            borrowing requests
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="relative w-full md:w-72">
            <Search className="w-4 h-4 text-gray-700 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search components..."
              className="w-full pl-10 pr-4 py-2.5 rounded-2xl glass-input text-xs"
            />
          </div>

          {/* Floating Cart Trigger Button */}
          <button
            onClick={() => navigate("/student/cart")}
            className="relative flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-bold text-xs transition-colors shrink-0"
          >
            <ShoppingBag className="w-4 h-4" />
            <span className="hidden sm:inline">Requirements Cart</span>
            {totalItems > 0 && (
              <span className="min-w-[20px] h-5 px-1 rounded-md bg-[#B45309] text-white font-mono font-semibold text-[11px] tabular-nums flex items-center justify-center">
                {totalItems}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Category Filter Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto pb-2 scrollbar-none">
        {categoriesList.map((cat) => (
          <button
            key={cat}
            onClick={() => setSelectedCategory(cat)}
            className={`px-4 py-2 rounded-2xl text-xs font-bold transition-colors whitespace-nowrap ${
              selectedCategory === cat
                ? "bg-[#0B1F4A] text-white shadow-sm"
                : "bg-white text-gray-700 hover:text-[#111827] hover:bg-white border border-white/5"
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      {/* Grid of 3D Component Cards */}
      {filteredComponents.length === 0 ? (
        <div className="rounded-xl bg-white p-10 border border-[#111827]/8 shadow-card text-center space-y-2">
          <p className="text-sm font-bold text-[#111827]">No components found</p>
          <p className="text-xs text-[#6B7280]">Try adjusting your search query or category filter.</p>
          {(searchQuery || selectedCategory !== "All") && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setSelectedCategory("All");
              }}
              className="mt-2 px-3 py-1.5 rounded-lg bg-[#0B1F4A] text-white text-xs font-semibold hover:bg-[#163570]"
            >
              Clear Filters
            </button>
          )}
        </div>
      ) : (
      <>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        {pagedComponents.map((comp) => {
          const isOutOfStock = comp.available_stock <= 0;
          const cartItem = cart.find((item) => item.component.id === comp.id);
          const imgKey = `${comp.id}:${comp.image_url || ""}`;
          const showImage = hasValidImageUrl(comp.image_url) && !brokenImages[imgKey];
          const cleanDesc = getStudentComponentDescription(comp.description);

          return (
            <div
              key={comp.id}
              className="group rounded-xl bg-white p-4 border border-[#111827]/8 shadow-card hover:border-[#1D4ED8]/40 transition-colors duration-150 flex flex-col justify-between"
            >
              <div className="space-y-3">
                {/* Image Showcase Box */}
                <div
                  className={`relative h-44 rounded-lg overflow-hidden bg-[#F6F7F9] border border-[#111827]/6 flex items-center justify-center ${
                    showImage ? "p-4" : "px-4 py-8"
                  }`}
                >
                  {showImage ? (
                    <img
                      src={comp.image_url}
                      alt={comp.name}
                      onError={() =>
                        setBrokenImages((prev) =>
                          prev[imgKey] ? prev : { ...prev, [imgKey]: true },
                        )
                      }
                      className="h-full object-contain filter shadow-sm"
                    />
                  ) : (
                    <div className="flex items-center justify-center text-center w-full h-full px-2">
                      <h3 className="text-sm font-bold text-[#0B1F4A] leading-snug break-words line-clamp-3">
                        {comp.name}
                      </h3>
                    </div>
                  )}
                  <span className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-xl text-[10px] font-bold bg-white border border-[#E5E7EB] text-[#111827] ">
                    {comp.category}
                  </span>
                </div>

                <div>
                  <h3 className="text-sm font-bold text-[#111827] group-hover:text-indigo-900 transition-colors">
                    {comp.name}
                  </h3>
                  {cleanDesc && (
                    <p className="text-[11px] text-gray-700 line-clamp-2 mt-1">
                      {cleanDesc}
                    </p>
                  )}
                </div>
              </div>

              {/* Stock status & Add to Cart / Inline Stepper */}
              <div className="pt-4 mt-4 border-t border-[#E5E7EB] flex items-center justify-between">
                <div>
                  {isOutOfStock ? (
                    <span className="text-[11px] font-bold text-rose-900 flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5" /> Out of Stock
                    </span>
                  ) : (
                    <span className="text-[11px] font-bold text-emerald-900 flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Available:{" "}
                      {comp.available_stock}
                    </span>
                  )}
                  {(comp.location || comp.cabinet) && (
                    <p className="text-[10px] text-[#6B7280]">{comp.location || comp.cabinet}</p>
                  )}
                </div>

                {cartItem ? (
                  <div className="flex items-center bg-white border border-[#60A5FA] rounded-xl overflow-hidden ">
                    <button
                      type="button"
                      onClick={() =>
                        updateCartQuantity(comp.id, cartItem.quantity - 1)
                      }
                      className="px-2.5 py-1 text-[#111827] hover:text-[#111827] hover:bg-white font-semibold text-xs transition-colors"
                      title="Decrease quantity"
                    >
                      -
                    </button>
                    <span className="px-2 font-semibold text-indigo-900 text-xs">
                      {cartItem.quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        updateCartQuantity(comp.id, cartItem.quantity + 1)
                      }
                      disabled={cartItem.quantity >= comp.available_stock}
                      className="px-2.5 py-1 text-[#111827] hover:text-[#111827] hover:bg-white font-semibold text-xs transition-colors disabled:opacity-40"
                      title="Increase quantity"
                    >
                      +
                    </button>
                  </div>
                ) : (
                  <button
                    disabled={isOutOfStock}
                    onClick={() => handleAddToCart(comp)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors flex items-center gap-1.5 ${
                      isOutOfStock
                        ? "bg-white text-[#6B7280] cursor-not-allowed"
                        : "bg-[#0B1F4A] hover:bg-[#163570] text-white"
                    }`}
                  >
                    <ShoppingBag className="w-3.5 h-3.5" />
                    <span>Add to Cart</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <div className="rounded-xl bg-white border border-[#111827]/8 shadow-card overflow-hidden">
        <PaginationBar
          currentPage={currentPage}
          totalPages={totalPages}
          totalItems={totalFilteredComponents}
          pageSize={pageSize}
          onPrev={goPrev}
          onNext={goNext}
          itemLabel="components"
        />
      </div>
      </>
      )}
    </div>
  );
};
