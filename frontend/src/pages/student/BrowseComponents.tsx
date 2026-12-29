import React, { useState } from "react";
import { ComponentImage } from "../../components/common/ComponentImage";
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
  const { isLoading: isSyncLoading, hasSyncedOnce, error: syncError, retry: retrySync } = useD1SyncState(() => {
    setComponents(mockEngine.getComponents());
  });
  const [selectedCategory, setSelectedCategory] = useState<
    ComponentCategory | "All"
  >("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [detailComp, setDetailComp] = useState<ComponentItem | null>(null);
  const [detailQty, setDetailQty] = useState(1);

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

    if (isSubmitting) return;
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
    <div className="space-y-4 sm:space-y-6 mobile-page-enter">
      <PageErrorBanner error={syncError} onRetry={retrySync} isRetrying={isSyncLoading} />
      {/* Header & Search Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 sm:gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-[#111827] tracking-tight">
            Browse Lab Components
          </h1>
          <p className="text-xs text-[#4B5565] mt-0.5">
            Select hardware requirements into your cart and submit project
            borrowing requests
          </p>
        </div>

        <div className="flex items-center gap-2.5 sm:gap-3">
          <div className="relative flex-1 md:w-72">
            <Search className="w-4 h-4 text-[#4B5565] absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search components"
              aria-label="Search components"
              className="w-full min-h-[44px] sm:min-h-0 pl-10 pr-4 py-2.5 rounded-xl glass-input text-xs sm:text-sm"
            />
          </div>

          {/* Cart Trigger Button */}
          <button
            type="button"
            onClick={() => navigate("/student/cart")}
            aria-label={`Requirements Cart (${totalItems} items)`}
            className="relative min-h-[44px] sm:min-h-0 flex items-center gap-2 px-3.5 sm:px-4 py-2.5 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-semibold text-xs transition-colors shrink-0"
          >
            <ShoppingBag className="w-4 h-4" aria-hidden="true" />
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
      <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
        {categoriesList.map((cat) => (
          <button
            type="button"
            key={cat}
            onClick={() => setSelectedCategory(cat)}
            className={`min-h-[38px] sm:min-h-0 px-3.5 sm:px-4 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              selectedCategory === cat
                ? "bg-[#0B1F4A] text-white shadow-sm"
                : "bg-white text-[#4B5565] hover:text-[#111827] border border-[#111827]/8"
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      {/* Grid of 3D Component Cards */}
      {filteredComponents.length === 0 && !hasSyncedOnce && isSyncLoading ? (
        <div className="rounded-xl bg-white p-10 border border-[#111827]/8 shadow-card text-center space-y-2">
          <div className="w-6 h-6 border-2 border-[#0B1F4A] border-t-transparent rounded-full animate-spin mx-auto" aria-hidden="true" />
          <p className="text-xs font-medium text-[#4B5565]">Loading lab components...</p>
        </div>
      ) : filteredComponents.length === 0 ? (
        <div className="rounded-xl bg-white p-10 border border-[#111827]/8 shadow-card text-center space-y-2">
          <p className="text-sm font-bold text-[#111827]">No components found</p>
          <p className="text-xs text-[#4B5565]">Try adjusting your search query or category filter.</p>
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
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-5">
        {pagedComponents.map((comp) => {
          const isOutOfStock = comp.available_stock <= 0;
          const cartItem = cart.find((item) => item.component.id === comp.id);
          const imgKey = `${comp.id}:${comp.image_url || ""}`;
          const showImage = hasValidImageUrl(comp.image_url) && !brokenImages[imgKey];
          const cleanDesc = getStudentComponentDescription(comp.description);

          return (
            <div
              key={comp.id}
              className="group rounded-xl bg-white p-3.5 sm:p-4 border border-[#111827]/8 shadow-card hover:border-[#1D4ED8]/40 transition-colors duration-150 flex flex-col justify-between"
            >
              <button
                type="button"
                onClick={() => {
                  setDetailComp(comp);
                  setDetailQty(cartItem ? cartItem.quantity : 1);
                }}
                className="text-left space-y-3 w-full"
              >
                {/* Image Showcase Box */}
                <div className="relative h-40 sm:h-44 rounded-lg overflow-hidden bg-[#F6F7F9] border border-[#111827]/6">
                  <ComponentImage
                    src={comp.image_url}
                    name={comp.name}
                    className="w-full h-full bg-[#F6F7F9] p-4"
                    imgClassName="w-full h-full object-contain filter shadow-sm"
                    textClassName="text-sm font-bold text-[#0B1F4A] line-clamp-3"
                  />
                  <span className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-lg text-[10px] font-semibold bg-white border border-[#E5E7EB] text-[#111827]">
                    {comp.category}
                  </span>
                </div>

                <div>
                  <h2 className="text-sm font-semibold text-[#111827] group-hover:text-[#1D4ED8] transition-colors">
                    {comp.name}
                  </h2>
                  {cleanDesc && (
                    <p className="text-[11px] text-[#4B5565] line-clamp-2 mt-1">
                      {cleanDesc}
                    </p>
                  )}
                </div>
              </button>

              {/* Stock status & Add to Cart / Inline Stepper */}
              <div className="pt-3.5 mt-3.5 border-t border-[#E5E7EB] flex items-center justify-between gap-2">
                <div className="min-w-0">
                  {isOutOfStock ? (
                    <span className="text-[11px] font-semibold text-[#DC2626] flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> Out of Stock
                    </span>
                  ) : (
                    <span className="text-[11px] font-semibold text-[#16A34A] flex items-center gap-1 tabular-nums">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> Available:{" "}
                      {comp.available_stock}
                    </span>
                  )}
                  {(comp.location || comp.cabinet) && (
                    <p className="text-[10px] text-[#4B5565] truncate">{comp.location || comp.cabinet}</p>
                  )}
                </div>

                {cartItem ? (
                  <div className="flex items-center bg-white border border-[#1D4ED8]/40 rounded-lg overflow-hidden shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        updateCartQuantity(comp.id, cartItem.quantity - 1)
                      }
                      className="min-h-[38px] min-w-[36px] sm:min-h-0 sm:min-w-0 px-2.5 py-1 text-[#111827] hover:bg-[#F6F7F9] font-semibold text-xs transition-colors"
                      title="Decrease quantity"
                    >
                      -
                    </button>
                    <span className="px-2 font-semibold text-[#0B1F4A] text-xs tabular-nums">
                      {cartItem.quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        updateCartQuantity(comp.id, cartItem.quantity + 1)
                      }
                      disabled={cartItem.quantity >= comp.available_stock}
                      className="min-h-[38px] min-w-[36px] sm:min-h-0 sm:min-w-0 px-2.5 py-1 text-[#111827] hover:bg-[#F6F7F9] font-semibold text-xs transition-colors disabled:opacity-40"
                      title="Increase quantity"
                    >
                      +
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={isOutOfStock}
                    onClick={() => handleAddToCart(comp)}
                    className={`min-h-[44px] sm:min-h-0 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 shrink-0 ${
                      isOutOfStock
                        ? "bg-[#F6F7F9] text-[#4B5565] cursor-not-allowed"
                        : "bg-[#0B1F4A] hover:bg-[#163570] text-white"
                    }`}
                  >
                    <ShoppingBag className="w-3.5 h-3.5" aria-hidden="true" />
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

      {/* Component Details Sheet / Modal */}
      {detailComp && (
        <div
          className="fixed inset-0 z-50 bg-[#111827]/45 flex items-end sm:items-center justify-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`${detailComp.name} details`}
          onClick={() => setDetailComp(null)}
        >
          <div
            className="w-full sm:max-w-lg bg-white rounded-t-2xl sm:rounded-2xl border border-[#111827]/10 shadow-dialog max-h-[88dvh] flex flex-col overflow-hidden mobile-sheet-enter"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 sm:px-5 py-3.5 border-b border-[#111827]/8 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] font-mono text-[#4B5565] truncate">{detailComp.sku}</p>
                <h2 className="text-base font-semibold text-[#111827] truncate">{detailComp.name}</h2>
              </div>
              <button
                type="button"
                onClick={() => setDetailComp(null)}
                aria-label="Close component details"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-[#4B5565] hover:bg-[#ECEFF3] transition-colors shrink-0"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            <div className="overflow-y-auto p-4 sm:p-5 space-y-4 overscroll-contain">
              <div className="h-48 sm:h-56 rounded-xl bg-[#F6F7F9] border border-[#111827]/6 overflow-hidden">
                <ComponentImage
                  src={detailComp.image_url}
                  name={detailComp.name}
                  className="w-full h-full bg-[#F6F7F9] p-4"
                  imgClassName="w-full h-full object-contain"
                  textClassName="text-base font-bold text-[#0B1F4A]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#111827]/6">
                  <p className="text-[#4B5565]">Category</p>
                  <p className="font-semibold text-[#111827] mt-0.5 truncate">{detailComp.category}</p>
                </div>
                <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#111827]/6">
                  <p className="text-[#4B5565]">Available Stock</p>
                  <p className={`font-semibold mt-0.5 tabular-nums ${detailComp.available_stock > 0 ? "text-[#16A34A]" : "text-[#DC2626]"}`}>
                    {detailComp.available_stock > 0 ? `${detailComp.available_stock} ${detailComp.unit || "units"}` : "Out of Stock"}
                  </p>
                </div>
                {(detailComp.location || detailComp.cabinet) && (
                  <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#111827]/6 col-span-2">
                    <p className="text-[#4B5565]">Storage Location</p>
                    <p className="font-medium text-[#111827] mt-0.5">{detailComp.location || detailComp.cabinet}</p>
                  </div>
                )}
              </div>

              {getStudentComponentDescription(detailComp.description) && (
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-[#111827]">Description</p>
                  <p className="text-xs text-[#4B5565] leading-relaxed">
                    {getStudentComponentDescription(detailComp.description)}
                  </p>
                </div>
              )}

              {detailComp.technical_specs && (
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-[#111827]">Specifications</p>
                  <p className="text-xs text-[#4B5565] leading-relaxed whitespace-pre-line">
                    {detailComp.technical_specs}
                  </p>
                </div>
              )}
            </div>

            <div className="px-4 sm:px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] border-t border-[#111827]/8 bg-[#F8FAFC] flex items-center justify-between gap-3">
              <div className="flex items-center border border-[#111827]/12 bg-white rounded-lg overflow-hidden">
                <button
                  type="button"
                  onClick={() => setDetailQty((q) => Math.max(1, q - 1))}
                  disabled={detailComp.available_stock <= 0 || detailQty <= 1}
                  className="min-h-[42px] min-w-[44px] flex items-center justify-center text-sm font-semibold text-[#111827] hover:bg-[#F6F7F9] disabled:opacity-40"
                >
                  -
                </button>
                <span className="px-3 text-sm font-semibold text-[#0B1F4A] tabular-nums">
                  {detailQty}
                </span>
                <button
                  type="button"
                  onClick={() => setDetailQty((q) => Math.min(detailComp.available_stock, q + 1))}
                  disabled={detailComp.available_stock <= 0 || detailQty >= detailComp.available_stock}
                  className="min-h-[42px] min-w-[44px] flex items-center justify-center text-sm font-semibold text-[#111827] hover:bg-[#F6F7F9] disabled:opacity-40"
                >
                  +
                </button>
              </div>

              <button
                type="button"
                disabled={detailComp.available_stock <= 0}
                onClick={() => {
                  addToCart(detailComp, detailQty);
                  toast.success(`Added ${detailQty}x ${detailComp.name} to Requirements Cart`);
                  setDetailComp(null);
                }}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] disabled:bg-[#E5E7EB] disabled:text-[#4B5565] text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <ShoppingBag className="w-4 h-4" aria-hidden="true" />
                <span>{detailComp.available_stock > 0 ? "Add to Cart" : "Out of Stock"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
