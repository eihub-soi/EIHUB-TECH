import React, { useState } from "react";
import { ComponentImage } from "../../components/common/ComponentImage";
import { mockEngine } from "../../services/mockEngine";
import { ConfirmDialog } from "../../components/common/ConfirmDialog";
import { AddComponentModal, ComponentFormPayload } from "../../components/inventory/AddComponentModal";
import { useAuth } from "../../contexts/AuthContext";
import { useD1SyncState } from "../../hooks/useD1SyncState";
import { PageErrorBanner } from "../../components/common/PageDataStatus";
import { useNavigate } from "react-router-dom";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { usePagination } from "../../hooks/usePagination";
import { PaginationBar } from "../../components/common/PaginationBar";
import { ComponentItem, ComponentCategory } from "../../types";
import { hasValidImageUrl } from "../student/BrowseComponents";
import { toast } from "sonner";
import {
  Search,
  Plus,
  Eye,
  Power,
  Edit3,
  Trash2,
  TrendingUp,
  Filter,
  X,
  Boxes,
  Download,
  CheckCircle2,
  UploadCloud,
  AlertCircle,
  History,
} from "lucide-react";

export const InventoryManagement: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [components, setComponents] = useState<ComponentItem[]>(
    mockEngine.getComponents(),
  );
  const { isLoading: isSyncLoading, error: syncError, retry: retrySync } = useD1SyncState(() => {
    setComponents(mockEngine.getComponents());
  });
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string>("All");
  const [locationFilter, setLocationFilter] = useState<string>("All");
  const [statusFilter, setStatusFilter] = useState<"All" | "Enabled" | "Disabled">("Enabled");
  const [availabilityFilter, setAvailabilityFilter] = useState<"All" | "Available" | "Out of Stock">("All");

  // Modal states
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingComp, setEditingComp] = useState<ComponentItem | null>(null);
  const [viewingComp, setViewingComp] = useState<ComponentItem | null>(null);
  const [detailImgBroken, setDetailImgBroken] = useState(false);
  const [statusConfirmTarget, setStatusConfirmTarget] = useState<{
    comp: ComponentItem;
    nextActive: boolean;
  } | null>(null);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [restockComp, setRestockComp] = useState<ComponentItem | null>(null);
  const [restockQty, setRestockQty] = useState(5);
  const [isSavingComp, setIsSavingComp] = useState(false);
  const [deletingCompId, setDeletingCompId] = useState<string | null>(null);
  const [isRestocking, setIsRestocking] = useState(false);

  useEscapeKey(() => setShowAddModal(false), showAddModal);
  useEscapeKey(() => setRestockComp(null), !!restockComp);
  useEscapeKey(() => setViewingComp(null), !!viewingComp && !statusConfirmTarget);

  React.useEffect(() => {
    if (!viewingComp) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [viewingComp]);

  const handleOpenViewModal = (comp: ComponentItem) => {
    setDetailImgBroken(false);
    setViewingComp(comp);
  };

  const handleConfirmStatusChange = async () => {
    if (!statusConfirmTarget || isUpdatingStatus) return;
    const { comp, nextActive } = statusConfirmTarget;
    setIsUpdatingStatus(true);
    try {
      const updated = await mockEngine.setComponentStatus(comp.id, nextActive);
      setComponents(mockEngine.getComponents());
      if (viewingComp && viewingComp.id === comp.id) {
        setViewingComp(updated || { ...viewingComp, is_active: nextActive });
      }
      toast.success(
        nextActive
          ? `${comp.name} is now enabled and visible to students.`
          : `${comp.name} is now disabled and hidden from students.`,
      );
      setStatusConfirmTarget(null);
    } catch (err: any) {
      toast.error(err?.message || "Failed to update component status");
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const filteredComponents = components
    .filter((c) => {
      const matchesCategory =
        categoryFilter === "All" || c.category === categoryFilter;
      const matchesLocation =
        locationFilter === "All" || c.cabinet.includes(locationFilter);
      const matchesStatus =
        statusFilter === "All" ||
        (statusFilter === "Enabled" && c.is_active !== false) ||
        (statusFilter === "Disabled" && c.is_active === false);
      const availStock = Number(c.available_stock ?? 0);
      const matchesAvailability =
        availabilityFilter === "All" ||
        (availabilityFilter === "Available" && availStock > 0) ||
        (availabilityFilter === "Out of Stock" && availStock <= 0);
      const matchesSearch =
        c.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        c.sku.toLowerCase().includes(searchQuery.toLowerCase()) ||
        c.cabinet.toLowerCase().includes(searchQuery.toLowerCase());
      return matchesCategory && matchesLocation && matchesStatus && matchesAvailability && matchesSearch;
    })
    .sort((a, b) => {
      const nameCmp = (a.name || "")
        .trim()
        .localeCompare((b.name || "").trim(), undefined, {
          sensitivity: "base",
          numeric: true,
        });
      if (nameCmp !== 0) return nameCmp;
      return (a.sku || a.id || "")
        .trim()
        .localeCompare((b.sku || b.id || "").trim(), undefined, {
          sensitivity: "base",
          numeric: true,
        });
    });

  const {
    currentPage,
    totalPages,
    totalItems,
    pageSize,
    pageItems: pagedComponents,
    goPrev,
    goNext,
  } = usePagination(filteredComponents, [categoryFilter, locationFilter, statusFilter, availabilityFilter, searchQuery]);

  const handleOpenAddModal = () => {
    setEditingComp(null);
    setShowAddModal(true);
  };

  const handleOpenEditModal = (comp: ComponentItem) => {
    setEditingComp(comp);
    setShowAddModal(true);
  };

  const handleSaveComponent = async (payload: ComponentFormPayload) => {
    if (isSavingComp) return;
    setIsSavingComp(true);
    try {
      if (editingComp) {
        await mockEngine.updateComponent(editingComp.id, payload as any);
        toast.success(`Updated ${payload.name}`);
      } else {
        await mockEngine.addComponent(payload as any);
        toast.success(`Added new component: ${payload.name}`);
      }
      setComponents(mockEngine.getComponents());
      setShowAddModal(false);
    } catch (err: any) {
      toast.error(err.message || "Error saving component");
    } finally {
      setIsSavingComp(false);
    }
  };

  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [archiveFallbackTarget, setArchiveFallbackTarget] = useState<{ id: string; name: string; reason: string } | null>(null);

  const handleDeleteComponent = (id: string, name: string) => {
    if (deletingCompId) return;
    setDeleteTarget({ id, name });
  };

  const handleConfirmDeleteComponent = async () => {
    if (!deleteTarget || deletingCompId) return;
    const target = deleteTarget;
    setDeletingCompId(target.id);
    setDeleteTarget(null);
    try {
      await mockEngine.deleteComponent(target.id);
      toast.success(`Deleted ${target.name}`);
      setComponents(mockEngine.getComponents());
      void mockEngine.syncWithD1(true).then(() => setComponents(mockEngine.getComponents())).catch(() => {});
    } catch (err: any) {
      setComponents(mockEngine.getComponents());
      const canArchive = Boolean(err?.data?.can_archive) || err?.status === 409;
      if (canArchive) {
        setArchiveFallbackTarget({
          id: target.id,
          name: target.name,
          reason: err?.data?.detail || err?.message || "Component has historical transaction records.",
        });
      } else {
        toast.error(err?.data?.detail || err.message || "Failed to delete component");
      }
    } finally {
      setDeletingCompId(null);
    }
  };

  const handleArchiveFallbackComponent = async () => {
    if (!archiveFallbackTarget || isUpdatingStatus) return;
    const target = archiveFallbackTarget;
    setIsUpdatingStatus(true);
    try {
      await mockEngine.setComponentStatus(target.id, false);
      toast.success(`${target.name} archived and hidden from active inventory.`);
      setArchiveFallbackTarget(null);
      setComponents(mockEngine.getComponents());
      void mockEngine.syncWithD1(true).then(() => setComponents(mockEngine.getComponents())).catch(() => {});
    } catch (err: any) {
      toast.error(err?.message || "Failed to archive component");
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleConfirmRestock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restockComp || isRestocking) return;
    setIsRestocking(true);
    try {
      await mockEngine.restockComponent(
        restockComp.id,
        restockQty,
        user?.id || "usr-faculty-1",
      );
      toast.success(`Restocked ${restockQty} units of ${restockComp.name}`);
      setComponents(mockEngine.getComponents());
      setRestockComp(null);
    } catch (err: any) {
      toast.error(err.message || "Restock failed");
    } finally {
      setIsRestocking(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageErrorBanner error={syncError} onRetry={retrySync} isRetrying={isSyncLoading} />

      {/* Header & Controls */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#111827] tracking-tight">
            Inventory Management
          </h1>
          <p className="text-xs text-gray-700 mt-0.5">
            Manage hardware stock, cabinet shelf allocations, and restock levels
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => navigate(user?.role === 'admin' ? '/admin/imports' : '/faculty/imports')}
            className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-white border border-[#E5E7EB] hover:bg-gray-50 text-[#111827] font-bold text-xs transition-colors"
          >
            <History className="w-4 h-4 text-[#1D4ED8]" /> Data Imports
          </button>
          <button
            type="button"
            onClick={() => navigate(user?.role === 'admin' ? '/admin/imports?tab=csv' : '/faculty/imports?tab=csv')}
            className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-white border border-[#E5E7EB] hover:bg-gray-50 text-[#111827] font-bold text-xs transition-colors"
          >
            <UploadCloud className="w-4 h-4 text-blue-600" /> Import CSV
          </button>
          <button
            type="button"
            onClick={handleOpenAddModal}
            className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-bold text-xs transition-colors"
          >
            <Plus className="w-4 h-4" /> Add Component
          </button>
        </div>
      </div>

      {/* Filter Toolbar matching preview UI */}
      <div className="p-3.5 sm:p-4 rounded-2xl bg-white border border-[#111827]/8 shadow-card flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 sm:gap-3">
        <div className="relative flex-1 min-w-0 sm:min-w-[200px]">
          <Search className="w-4 h-4 text-gray-700 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search components"
            aria-label="Search components"
            className="w-full min-h-[42px] sm:min-h-0 pl-10 pr-4 py-2 rounded-xl glass-input text-xs"
          />
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 sm:gap-3">
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            aria-label="Filter by category"
            className="w-full sm:w-auto min-h-[42px] sm:min-h-0 px-3 py-2 rounded-xl glass-input text-xs text-[#111827]"
          >
            <option value="All">All Categories</option>
            {Array.from(new Set(components.map((c) => c.category))).map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>

          <select
            value={locationFilter}
            onChange={(e) => setLocationFilter(e.target.value)}
            aria-label="Filter by location"
            className="w-full sm:w-auto min-h-[42px] sm:min-h-0 px-3 py-2 rounded-xl glass-input text-xs text-[#111827]"
          >
            <option value="All">All Locations</option>
            <option value="Lab A">Lab A Cabinet</option>
            <option value="Lab B">Lab B Box</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as "All" | "Enabled" | "Disabled")}
            aria-label="Filter by component status"
            className="w-full sm:w-auto min-h-[42px] sm:min-h-0 px-3 py-2 rounded-xl glass-input text-xs text-[#111827]"
          >
            <option value="Enabled">Active (Enabled)</option>
            <option value="Disabled">Archived (Disabled)</option>
            <option value="All">All Statuses</option>
          </select>

          <select
            value={availabilityFilter}
            onChange={(e) => setAvailabilityFilter(e.target.value as "All" | "Available" | "Out of Stock")}
            aria-label="Stock Availability"
            className="w-full sm:w-auto min-h-[42px] sm:min-h-0 px-3 py-2 rounded-xl glass-input text-xs text-[#111827]"
          >
            <option value="All">All Stock</option>
            <option value="Available">Available</option>
            <option value="Out of Stock">Out of Stock</option>
          </select>
        </div>

        <button
          type="button"
          onClick={() => {
            setSearchQuery("");
            setCategoryFilter("All");
            setLocationFilter("All");
            setStatusFilter("Enabled");
            setAvailabilityFilter("All");
          }}
          disabled={!searchQuery && categoryFilter === "All" && locationFilter === "All" && statusFilter === "Enabled" && availabilityFilter === "All"}
          className="min-h-[44px] sm:min-h-0 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-[#111827]/12 text-xs font-medium text-[#4B5565] hover:bg-[#ECEFF3] hover:text-[#111827] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          <Filter className="w-3.5 h-3.5" aria-hidden="true" /> Reset Filters
        </button>
      </div>

      {/* Mobile Inventory Card List (< md) */}
      <div className="md:hidden space-y-3">
        {isSyncLoading && components.length === 0 ? (
          <div className="bg-white rounded-xl border border-[#111827]/8 p-8 text-center text-xs text-[#4B5565]">
            Loading inventory components...
          </div>
        ) : filteredComponents.length === 0 ? (
          <div className="bg-white rounded-xl border border-[#111827]/8 p-6 text-center text-xs text-[#4B5565]">
            {syncError ? "Unable to load inventory components." : "No inventory components found matching your filter."}
          </div>
        ) : (
          <>
            {pagedComponents.map((comp) => {
              const isEnabled = comp.is_active !== false;
              return (
                <div
                  key={comp.id}
                  className={`bg-white rounded-xl border border-[#111827]/8 p-3.5 shadow-card space-y-3 ${!isEnabled ? "opacity-75" : ""}`}
                >
                  <div className="flex items-start gap-3">
                    <ComponentImage
                      src={comp.image_url}
                      name={comp.name}
                      className="w-11 h-11 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB] shrink-0"
                      imgClassName="w-full h-full object-contain"
                      textClassName="text-[9px] font-semibold text-[#0B1F4A] line-clamp-2"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-semibold text-[#111827] leading-snug">{comp.name}</p>
                        <span
                          className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border shrink-0 ${
                            isEnabled
                              ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                              : "bg-amber-50 text-amber-800 border-amber-200"
                          }`}
                        >
                          {isEnabled ? "Enabled" : "Disabled"}
                        </span>
                      </div>
                      <p className="text-[11px] font-mono text-[#4B5565] truncate mt-0.5">
                        {comp.sku} · {comp.category}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#111827]/6 text-xs">
                    <div>
                      <p className="text-[10px] text-[#4B5565]">Total</p>
                      <p className="font-semibold text-[#111827] tabular-nums">{comp.total_stock}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-[#4B5565]">Available</p>
                      <p className={`font-semibold tabular-nums ${comp.available_stock > 0 ? "text-[#16A34A]" : "text-[#DC2626]"}`}>
                        {comp.available_stock}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] text-[#4B5565]">Issued</p>
                      <p className="font-semibold text-[#0B1F4A] tabular-nums">{comp.borrowed_stock}</p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => handleOpenViewModal(comp)}
                      className="flex-1 min-h-[44px] px-2.5 py-1.5 rounded-lg bg-[#F6F7F9] hover:bg-[#EFF6FF] text-[#0B1F4A] text-xs font-semibold flex items-center justify-center gap-1"
                    >
                      <Eye className="w-3.5 h-3.5" /> View
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRestockComp(comp);
                        setRestockQty(5);
                      }}
                      className="flex-1 min-h-[44px] px-2.5 py-1.5 rounded-lg bg-emerald-50 text-[#16A34A] border border-emerald-200 text-xs font-semibold flex items-center justify-center gap-1"
                    >
                      <TrendingUp className="w-3.5 h-3.5" /> Restock
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenEditModal(comp)}
                      aria-label={`Edit ${comp.name}`}
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-[#E5E7EB] bg-white text-[#111827]"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setStatusConfirmTarget({ comp, nextActive: !isEnabled })}
                      aria-label={isEnabled ? `Disable ${comp.name}` : `Enable ${comp.name}`}
                      className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border ${
                        isEnabled
                          ? "bg-amber-50 text-amber-800 border-amber-200"
                          : "bg-emerald-50 text-emerald-800 border-emerald-200"
                      }`}
                    >
                      <Power className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteComponent(comp.id, comp.name)}
                      disabled={deletingCompId === comp.id}
                      aria-label={`Delete ${comp.name}`}
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg bg-red-50 text-[#DC2626] border border-red-200 disabled:opacity-50"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
            <div className="rounded-xl bg-white border border-[#111827]/8 shadow-card overflow-hidden">
              <PaginationBar
                currentPage={currentPage}
                totalPages={totalPages}
                totalItems={totalItems}
                pageSize={pageSize}
                onPrev={goPrev}
                onNext={goNext}
                itemLabel="components"
              />
            </div>
          </>
        )}
      </div>

      {/* Inventory Table matching reference preview UI (>= md) */}
      <div className="hidden md:block glass-card rounded-2xl border border-[#E5E7EB] overflow-hidden ">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-white text-[10px] font-bold uppercase tracking-wider text-gray-700">
                <th className="py-3.5 px-6">Component</th>
                <th className="py-3.5 px-6">Category</th>
                <th className="py-3.5 px-6">Total Stock</th>
                <th className="py-3.5 px-6">Available</th>
                <th className="py-3.5 px-6">Outstanding</th>
                <th className="py-3.5 px-6">Location</th>
                <th className="py-3.5 px-6 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-xs">
              {isSyncLoading && components.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-[#4B5565]">
                    Loading inventory components...
                  </td>
                </tr>
              ) : filteredComponents.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-gray-600">
                    {syncError ? "Unable to load inventory components." : "No inventory components found matching your filter."}
                  </td>
                </tr>
              ) : (
              pagedComponents.map((comp) => {
                const isEnabled = comp.is_active !== false;
                return (
                <tr key={comp.id} className={`hover:bg-white transition-colors ${!isEnabled ? "opacity-75 bg-slate-50/70" : ""}`}>
                  <td className="py-4 px-6">
                    <div className="flex items-center gap-3">
                      <ComponentImage
                        src={comp.image_url}
                        name={comp.name}
                        className="w-9 h-9 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB] shrink-0"
                        imgClassName="w-full h-full object-contain"
                        textClassName="text-[8px] font-semibold text-[#0B1F4A] line-clamp-2"
                      />
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="font-bold text-[#111827]">{comp.name}</p>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                              isEnabled
                                ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                                : "bg-amber-50 text-amber-800 border-amber-200"
                            }`}
                          >
                            {isEnabled ? "Enabled" : "Disabled"}
                          </span>
                        </div>
                        <p className="text-[10px] font-mono text-gray-700">
                          {comp.sku}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="py-4 px-6 text-[#111827] font-medium">
                    {comp.category}
                  </td>
                  <td className="py-4 px-6 font-bold text-[#111827]">
                    {comp.total_stock}
                  </td>
                  <td className="py-4 px-6">
                    {comp.available_stock > 0 ? (
                      <span className="font-bold text-emerald-900">
                        {comp.available_stock}
                      </span>
                    ) : (
                      <span className="font-bold text-rose-900">
                        0 (Out of Stock)
                      </span>
                    )}
                  </td>
                  <td className="py-4 px-6 font-bold text-indigo-900">
                    {comp.borrowed_stock}
                  </td>
                  <td className="py-4 px-6 text-gray-700">
                    {comp.cabinet}, {comp.shelf}
                  </td>
                  <td className="py-4 px-6 text-right">
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => handleOpenViewModal(comp)}
                        className="p-1.5 rounded-xl bg-slate-100 hover:bg-[#E6F0FF] text-[#0B1F4A] border border-slate-200 transition-colors"
                        title="View Details"
                        aria-label={`View details for ${comp.name}`}
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRestockComp(comp);
                          setRestockQty(5);
                        }}
                        className="p-1.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500 text-emerald-900 hover:text-[#111827] border border-emerald-500/30 transition-colors"
                        title="Restock Component"
                      >
                        <TrendingUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleOpenEditModal(comp)}
                        className="p-1.5 rounded-xl bg-white hover:bg-[#E6F0FF] text-[#111827] hover:text-[#111827] border border-[#E5E7EB] transition-colors"
                        title="Edit Component"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setStatusConfirmTarget({ comp, nextActive: !isEnabled })
                        }
                        className={`p-1.5 rounded-xl border transition-colors ${
                          isEnabled
                            ? "bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-200"
                            : "bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-200"
                        }`}
                        title={isEnabled ? "Disable Component" : "Enable Component"}
                        aria-label={isEnabled ? `Disable ${comp.name}` : `Enable ${comp.name}`}
                      >
                        <Power className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleDeleteComponent(comp.id, comp.name)
                        }
                        disabled={deletingCompId === comp.id}
                        className="p-1.5 rounded-xl bg-rose-500/20 hover:bg-rose-500 text-rose-900 hover:text-[#111827] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        title="Delete Component"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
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
          currentPage={currentPage}
          totalPages={totalPages}
          totalItems={totalItems}
          pageSize={pageSize}
          onPrev={goPrev}
          onNext={goNext}
          itemLabel="components"
        />
      </div>

      {/* Restock Modal */}
      {restockComp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]">
          <div className="w-full max-w-sm bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-sm font-bold text-[#111827] flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-emerald-900" /> Restock
              Component ({restockComp.name})
            </h3>

            <form onSubmit={handleConfirmRestock} className="space-y-4 text-xs">
              <div>
                <label className="block text-[#111827] font-semibold mb-1">
                  Units to Add to Stock
                </label>
                <input
                  type="number"
                  min={1}
                  value={restockQty}
                  onChange={(e) => setRestockQty(parseInt(e.target.value) || 1)}
                  className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-bold"
                  required
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setRestockComp(null)}
                  className="px-4 py-2 text-gray-700 hover:text-[#111827]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isRestocking}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-[#111827] font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isRestocking ? "Restocking..." : "Confirm Restock"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add / Edit Component Modal */}
      <AddComponentModal
        isOpen={showAddModal}
        editingComp={editingComp}
        existingComponents={components}
        isSaving={isSavingComp}
        onClose={() => setShowAddModal(false)}
        onSave={handleSaveComponent}
      />

      {viewingComp && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm"
          onClick={() => setViewingComp(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Component Details"
        >
          <div
            className="relative w-full max-w-3xl rounded-2xl bg-white border border-gray-200 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 bg-white shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-[#EFF6FF] border border-blue-200 flex items-center justify-center overflow-hidden shrink-0">
                  {hasValidImageUrl(viewingComp.image_url) && !detailImgBroken ? (
                    <img
                      src={viewingComp.image_url}
                      alt={viewingComp.name}
                      onError={() => setDetailImgBroken(true)}
                      className="w-full h-full object-contain p-1"
                    />
                  ) : (
                    <Boxes className="w-5 h-5 text-[#1D4ED8]" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base sm:text-lg font-bold text-[#0B1F4A] truncate">
                      {viewingComp.name}
                    </h2>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border shrink-0 ${
                        viewingComp.is_active !== false
                          ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                          : "bg-amber-50 text-amber-800 border-amber-200"
                      }`}
                    >
                      {viewingComp.is_active !== false ? "Enabled" : "Disabled"}
                    </span>
                  </div>
                  <p className="text-xs text-[#4B5565] font-mono truncate">
                    {viewingComp.sku || viewingComp.id}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setViewingComp(null)}
                aria-label="Close component details"
                className="p-1.5 rounded-lg text-[#4B5565] hover:text-[#111827] hover:bg-gray-100 transition-colors shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="p-6 overflow-y-auto space-y-5 text-sm flex-1">
              {/* Top Section: Image + Basic Information */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-5 items-start">
                {/* Component Image */}
                <ComponentImage
                  src={viewingComp.image_url}
                  name={viewingComp.name}
                  className="rounded-xl bg-[#F8FAFC] border border-gray-200 p-4 min-h-[180px] w-full"
                  imgClassName="max-h-40 w-full object-contain rounded-lg"
                  textClassName="text-sm font-bold text-[#0B1F4A] line-clamp-4"
                />

                {/* Basic Information */}
                <div className="md:col-span-2 rounded-xl border border-gray-200 overflow-hidden">
                  <div className="px-4 py-2 bg-[#EFF6FF] border-b border-blue-100">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[#0B1F4A]">
                      Basic Information
                    </h3>
                  </div>
                  <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-white">
                    <div>
                      <span className="text-[11px] text-[#4B5565] block">Component Name</span>
                      <span className="font-semibold text-[#111827] break-words">{viewingComp.name}</span>
                    </div>
                    <div>
                      <span className="text-[11px] text-[#4B5565] block">Component ID</span>
                      <span className="font-mono font-medium text-[#111827] break-all">{viewingComp.id}</span>
                    </div>
                    <div>
                      <span className="text-[11px] text-[#4B5565] block">Component Code / SKU</span>
                      <span className="font-mono font-medium text-[#111827] break-all">{viewingComp.sku || "—"}</span>
                    </div>
                    <div>
                      <span className="text-[11px] text-[#4B5565] block">Category</span>
                      <span className="font-medium text-[#111827]">{viewingComp.category || "—"}</span>
                    </div>
                    <div>
                      <span className="text-[11px] text-[#4B5565] block">HSN / SAC</span>
                      <span className="font-mono text-[#111827]">{(viewingComp as any).hsn_code || "—"}</span>
                    </div>
                    <div>
                      <span className="text-[11px] text-[#4B5565] block">Student Visibility</span>
                      <span className="font-medium text-[#111827]">
                        {viewingComp.is_active !== false
                          ? "Enabled (Visible & Requestable)"
                          : "Disabled (Hidden & Blocked)"}
                      </span>
                    </div>
                    <div className="sm:col-span-2 pt-1 border-t border-gray-100">
                      <span className="text-[11px] text-[#4B5565] block mb-0.5">Description</span>
                      <p className="text-xs text-gray-700 leading-relaxed break-words">
                        {viewingComp.description?.trim() || "No description provided."}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Inventory Details */}
              <div className="rounded-xl border border-gray-200 overflow-hidden">
                <div className="px-4 py-2 bg-[#EFF6FF] border-b border-blue-100">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[#0B1F4A]">
                    Inventory Details
                  </h3>
                </div>
                <div className="p-4 space-y-4 bg-white">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-center">
                    <div className="p-3 rounded-xl bg-gray-50 border border-gray-200">
                      <p className="text-[11px] font-medium text-[#4B5565]">Total Stock</p>
                      <p className="text-lg font-bold font-mono text-[#111827] tabular-nums mt-0.5">
                        {viewingComp.total_stock}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200">
                      <p className="text-[11px] font-medium text-emerald-800">Available Stock</p>
                      <p className="text-lg font-bold font-mono text-emerald-700 tabular-nums mt-0.5">
                        {viewingComp.available_stock}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-blue-50/70 border border-blue-200">
                      <p className="text-[11px] font-medium text-[#1D4ED8]">Outstanding Stock</p>
                      <p className="text-lg font-bold font-mono text-[#0B1F4A] tabular-nums mt-0.5">
                        {viewingComp.borrowed_stock}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs pt-2 border-t border-gray-100">
                    <div>
                      <span className="text-[11px] text-[#4B5565] block">Location</span>
                      <span className="font-medium text-[#111827] break-words">
                        {viewingComp.location || [viewingComp.cabinet, viewingComp.shelf].filter(Boolean).join(", ") || "—"}
                      </span>
                    </div>
                    <div>
                      <span className="text-[11px] text-[#4B5565] block">Cabinet</span>
                      <span className="font-medium text-[#111827]">{viewingComp.cabinet || "—"}</span>
                    </div>
                    <div>
                      <span className="text-[11px] text-[#4B5565] block">Shelf / Box</span>
                      <span className="font-medium text-[#111827]">{viewingComp.shelf || "—"}</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Timestamps */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-gray-600 px-1">
                <div>
                  <span className="font-semibold text-gray-700">Created At: </span>
                  <span className="font-mono">
                    {viewingComp.created_at ? new Date(viewingComp.created_at).toLocaleString() : "—"}
                  </span>
                </div>
                <div>
                  <span className="font-semibold text-gray-700">Last Updated: </span>
                  <span className="font-mono">
                    {viewingComp.updated_at ? new Date(viewingComp.updated_at).toLocaleString() : "—"}
                  </span>
                </div>
              </div>
            </div>

            {/* Footer Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-6 py-3.5 border-t border-gray-200 bg-[#F9FAFB] shrink-0">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery(viewingComp.sku || viewingComp.name);
                    setViewingComp(null);
                  }}
                  className="px-3.5 py-2 rounded-xl border border-blue-200 bg-[#EFF6FF] hover:bg-blue-100 text-[#1D4ED8] text-xs font-semibold transition-colors"
                >
                  View in Inventory
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = viewingComp;
                    setViewingComp(null);
                    setEditingComp(target);
                    setShowAddModal(true);
                  }}
                  className="px-3.5 py-2 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>Edit Component</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setStatusConfirmTarget({
                      comp: viewingComp,
                      nextActive: viewingComp.is_active === false,
                    })
                  }
                  className={`px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                    viewingComp.is_active !== false
                      ? "bg-amber-600 hover:bg-amber-700 text-white"
                      : "bg-emerald-600 hover:bg-emerald-700 text-white"
                  }`}
                >
                  <Power className="w-3.5 h-3.5" />
                  <span>{viewingComp.is_active !== false ? "Disable" : "Enable"}</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => setViewingComp(null)}
                className="px-4 py-2 rounded-xl border border-gray-300 bg-white hover:bg-gray-100 text-xs font-semibold text-[#111827] transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={statusConfirmTarget !== null}
        title={
          statusConfirmTarget?.nextActive
            ? "Enable Component"
            : "Disable Component"
        }
        description={
          statusConfirmTarget?.nextActive
            ? `Enable "${statusConfirmTarget?.comp.name || ""}"? It will become visible to students on Browse Components and available for new requests.`
            : `Disable "${statusConfirmTarget?.comp.name || ""}"? It will be hidden from students and blocked from new cart additions and requests. Existing stock and history will be preserved.`
        }
        confirmLabel={
          statusConfirmTarget?.nextActive ? "Enable Component" : "Disable Component"
        }
        variant={statusConfirmTarget?.nextActive ? "primary" : "danger"}
        isSubmitting={isUpdatingStatus}
        onCancel={() => setStatusConfirmTarget(null)}
        onConfirm={handleConfirmStatusChange}
      />

      <ConfirmDialog
        isOpen={deleteTarget !== null}
        title="Delete Inventory Component"
        description={`Are you sure you want to remove "${deleteTarget?.name || ""}" from lab inventory? This action cannot be undone.`}
        confirmLabel="Delete Component"
        variant="danger"
        isSubmitting={Boolean(deletingCompId)}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDeleteComponent}
      />

      <ConfirmDialog
        isOpen={archiveFallbackTarget !== null}
        title="Archive Component Instead?"
        description={`${archiveFallbackTarget?.reason || ""} Archiving "${archiveFallbackTarget?.name || ""}" hides it from active inventory and students while preserving all historical purchase, borrow, and return records.`}
        confirmLabel="Archive Component"
        variant="danger"
        isSubmitting={isUpdatingStatus}
        onCancel={() => setArchiveFallbackTarget(null)}
        onConfirm={handleArchiveFallbackComponent}
      />
    </div>
  );
};
