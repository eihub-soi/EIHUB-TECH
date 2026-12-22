import React, { useState } from "react";
import { mockEngine } from "../../services/mockEngine";
import { ConfirmDialog } from "../../components/common/ConfirmDialog";
import { CategoryDropdown } from "../../components/common/CategoryDropdown";
import { useAuth } from "../../contexts/AuthContext";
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

  React.useEffect(() => {
    setComponents(mockEngine.getComponents());
    mockEngine.syncWithD1(false);
    const unsub = mockEngine.subscribe(() => {
      setComponents(mockEngine.getComponents());
    });
    return unsub;
  }, []);
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string>("All");
  const [locationFilter, setLocationFilter] = useState<string>("All");
  const [statusFilter, setStatusFilter] = useState<"All" | "Enabled" | "Disabled">("All");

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

  // Form states for Add / Edit
  const [formData, setFormData] = useState({
    sku: "",
    name: "",
    category: "Microcontrollers" as ComponentCategory,
    description: "",
    total_stock: 10,
    cabinet: "Lab A, Cabinet 1",
    shelf: "Shelf 1",
    image_url:
      "https://images.unsplash.com/photo-1608564697071-ddf911d81370?w=400&auto=format&fit=crop&q=80",
    unit_cost: 15.0,
  });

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
      const matchesSearch =
        c.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        c.sku.toLowerCase().includes(searchQuery.toLowerCase()) ||
        c.cabinet.toLowerCase().includes(searchQuery.toLowerCase());
      return matchesCategory && matchesLocation && matchesStatus && matchesSearch;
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
  } = usePagination(filteredComponents, [categoryFilter, locationFilter, statusFilter, searchQuery]);

  const handleOpenAddModal = () => {
    setFormData({
      sku: "",
      name: "",
      category: "Microcontrollers",
      description: "",
      total_stock: 1,
      cabinet: "",
      shelf: "",
      image_url:
        "https://images.unsplash.com/photo-1608564697071-ddf911d81370?w=400&auto=format&fit=crop&q=80",
      unit_cost: 0,
    });
    setEditingComp(null);
    setShowAddModal(true);
  };

  const handleOpenEditModal = (comp: ComponentItem) => {
    setEditingComp(comp);
    setFormData({
      sku: comp.sku,
      name: comp.name,
      category: comp.category,
      description: comp.description,
      total_stock: comp.total_stock,
      cabinet: comp.cabinet,
      shelf: comp.shelf,
      image_url: comp.image_url,
      unit_cost: comp.unit_cost,
    });
    setShowAddModal(true);
  };

  const handleSaveComponent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingComp) return;
    setIsSavingComp(true);
    try {
      if (editingComp) {
        await mockEngine.updateComponent(editingComp.id, formData);
        toast.success(`Updated ${formData.name}`);
      } else {
        await mockEngine.addComponent(formData);
        toast.success(`Added new component: ${formData.name}`);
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

  const handleDeleteComponent = (id: string, name: string) => {
    if (deletingCompId) return;
    setDeleteTarget({ id, name });
  };

  const handleConfirmDeleteComponent = async () => {
    if (!deleteTarget || deletingCompId) return;
    setDeletingCompId(deleteTarget.id);
    try {
      await mockEngine.deleteComponent(deleteTarget.id);
      toast.success(`Deleted ${deleteTarget.name}`);
      setComponents(mockEngine.getComponents());
      setDeleteTarget(null);
    } catch (err: any) {
      toast.error(err.message || "Failed to delete component");
    } finally {
      setDeletingCompId(null);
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
            onClick={() => navigate(user?.role === 'admin' ? '/admin/stock-entry-history' : '/faculty/stock-entry-history')}
            className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-white border border-[#E5E7EB] hover:bg-gray-50 text-[#111827] font-bold text-xs transition-colors"
          >
            <History className="w-4 h-4 text-[#1D4ED8]" /> Stock Entry History
          </button>
          <button
            onClick={() => navigate(user?.role === 'admin' ? '/admin/imports' : '/faculty/imports')}
            className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-white border border-[#E5E7EB] hover:bg-gray-50 text-[#111827] font-bold text-xs transition-colors"
          >
            <UploadCloud className="w-4 h-4 text-blue-600" /> Import CSV
          </button>
          <button
            onClick={handleOpenAddModal}
            className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-bold text-xs transition-colors"
          >
            <Plus className="w-4 h-4" /> Add Component
          </button>
        </div>
      </div>

      {/* Filter Toolbar matching preview UI */}
      <div className="p-4 rounded-2xl glass-card border border-[#E5E7EB] flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-gray-700 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search components..."
            className="w-full pl-10 pr-4 py-2 rounded-2xl glass-input text-xs"
          />
        </div>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="px-3 py-2 rounded-2xl glass-input text-xs text-[#111827]"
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
          className="px-3 py-2 rounded-2xl glass-input text-xs text-[#111827]"
        >
          <option value="All">All Locations</option>
          <option value="Lab A">Lab A Cabinet</option>
          <option value="Lab B">Lab B Box</option>
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as "All" | "Enabled" | "Disabled")}
          aria-label="Filter by component status"
          className="px-3 py-2 rounded-2xl glass-input text-xs text-[#111827]"
        >
          <option value="All">All Statuses</option>
          <option value="Enabled">Enabled</option>
          <option value="Disabled">Disabled</option>
        </select>

        <button
          type="button"
          onClick={() => {
            setSearchQuery("");
            setCategoryFilter("All");
            setLocationFilter("All");
            setStatusFilter("All");
          }}
          disabled={!searchQuery && categoryFilter === "All" && locationFilter === "All" && statusFilter === "All"}
          className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-[#111827]/12 text-xs font-medium text-[#4B5565] hover:bg-[#ECEFF3] hover:text-[#111827] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          <Filter className="w-3.5 h-3.5" aria-hidden="true" /> Reset Filters
        </button>
      </div>

      {/* Inventory Table matching reference preview UI */}
      <div className="glass-card rounded-2xl border border-[#E5E7EB] overflow-hidden ">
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
              {filteredComponents.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-gray-600">
                    No inventory components found matching your filter.
                  </td>
                </tr>
              ) : (
              pagedComponents.map((comp) => {
                const isEnabled = comp.is_active !== false;
                return (
                <tr key={comp.id} className={`hover:bg-white transition-colors ${!isEnabled ? "opacity-75 bg-slate-50/70" : ""}`}>
                  <td className="py-4 px-6">
                    <div className="flex items-center gap-3">
                      {hasValidImageUrl(comp.image_url) ? (
                        <img
                          src={comp.image_url}
                          alt={comp.name}
                          className="w-9 h-9 rounded-xl object-cover"
                        />
                      ) : (
                        <div className="w-9 h-9 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB] flex items-center justify-center text-[10px] font-bold text-[#0B1F4A]">
                          {(comp.name || "C").slice(0, 2).toUpperCase()}
                        </div>
                      )}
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
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]">
          <div className="w-full max-w-lg bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-3">
              <h3 className="text-sm font-bold text-[#111827] flex items-center gap-2">
                <Boxes className="w-4 h-4 text-blue-900" />{" "}
                {editingComp ? "Edit Component" : "Add New Component"}
              </h3>
              <button
                onClick={() => setShowAddModal(false)}
                className="p-1 rounded-xl text-gray-700 hover:text-[#111827]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveComponent} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    SKU Code
                  </label>
                  <input
                    type="text"
                    value={formData.sku}
                    onChange={(e) =>
                      setFormData({ ...formData, sku: e.target.value })
                    }
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-mono"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Category
                  </label>
                  <CategoryDropdown
                    value={formData.category}
                    onChange={(nextCategory) =>
                      setFormData({ ...formData, category: nextCategory })
                    }
                    fallbackCategories={Array.from(
                      new Set(components.map((c) => c.category).filter(Boolean)),
                    )}
                  />
                </div>
              </div>

              <div>
                <label className="block text-[#111827] font-semibold mb-1">
                  Component Name
                </label>
                <input
                  type="text"
                  value={formData.name}
                  onChange={(e) =>
                    setFormData({ ...formData, name: e.target.value })
                  }
                  placeholder="E.g. Arduino Mega 2560"
                  className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                  required
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Total Stock
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={formData.total_stock}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        total_stock: parseInt(e.target.value) || 0,
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Unit Cost (₹ INR)
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    value={formData.unit_cost}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        unit_cost: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Cabinet Rack
                  </label>
                  <input
                    type="text"
                    value={formData.cabinet}
                    onChange={(e) =>
                      setFormData({ ...formData, cabinet: e.target.value })
                    }
                    placeholder="Lab A, Cabinet 3"
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                  />
                </div>
                <div>
                  <label className="block text-[#111827] font-semibold mb-1">
                    Shelf / Box
                  </label>
                  <input
                    type="text"
                    value={formData.shelf}
                    onChange={(e) =>
                      setFormData({ ...formData, shelf: e.target.value })
                    }
                    placeholder="Shelf 2"
                    className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[#111827] font-semibold mb-1">
                  Image URL
                </label>
                <input
                  type="text"
                  value={formData.image_url}
                  onChange={(e) =>
                    setFormData({ ...formData, image_url: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#E5E7EB]">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 text-gray-700 hover:text-[#111827]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingComp}
                  className="px-5 py-2.5 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSavingComp ? "Saving..." : editingComp ? "Update Component" : "Add Component"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {viewingComp && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm"
          onClick={() => setViewingComp(null)}
        >
          <div
            className="relative w-full max-w-2xl rounded-2xl bg-white border border-[#111827]/10 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E5E7EB]">
              <div className="flex items-center gap-3 min-w-0">
                <h2 className="text-lg font-bold text-[#111827] truncate">
                  {viewingComp.name}
                </h2>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-xs font-bold border shrink-0 ${
                    viewingComp.is_active !== false
                      ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                      : "bg-amber-50 text-amber-800 border-amber-200"
                  }`}
                >
                  {viewingComp.is_active !== false ? "Enabled" : "Disabled"}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setViewingComp(null)}
                aria-label="Close component details"
                className="p-1.5 rounded-lg text-gray-500 hover:text-[#111827] hover:bg-slate-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5 text-sm">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-5 items-start">
                <div className="relative h-40 rounded-xl bg-[#F6F7F9] border border-[#111827]/8 flex items-center justify-center p-4 overflow-hidden">
                  {hasValidImageUrl(viewingComp.image_url) && !detailImgBroken ? (
                    <img
                      src={viewingComp.image_url}
                      alt={viewingComp.name}
                      onError={() => setDetailImgBroken(true)}
                      className="h-full object-contain"
                    />
                  ) : (
                    <span className="text-sm font-bold text-[#0B1F4A] text-center break-words leading-snug">
                      {viewingComp.name}
                    </span>
                  )}
                  <span className="absolute top-2 left-2 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-white border border-[#E5E7EB] text-[#111827]">
                    {viewingComp.category}
                  </span>
                </div>

                <div className="sm:col-span-2 grid grid-cols-2 gap-3 text-xs">
                  <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                      Component Code / SKU
                    </p>
                    <p className="font-mono font-bold text-[#111827] mt-1 break-all">
                      {viewingComp.sku}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                      Component ID
                    </p>
                    <p className="font-mono font-bold text-[#111827] mt-1 break-all">
                      {viewingComp.id}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                      Category
                    </p>
                    <p className="font-semibold text-[#111827] mt-1">
                      {viewingComp.category}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                      Student Visibility
                    </p>
                    <p className="font-semibold text-[#111827] mt-1">
                      {viewingComp.is_active !== false
                        ? "Enabled (Visible & Requestable)"
                        : "Disabled (Hidden & Blocked)"}
                    </p>
                  </div>
                </div>
              </div>

              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-gray-500 mb-1">
                  Description
                </p>
                <p className="text-xs text-gray-700 leading-relaxed bg-[#F6F7F9] p-3 rounded-xl border border-[#E5E7EB]">
                  {viewingComp.description?.trim() || "No description provided."}
                </p>
              </div>

              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="p-3 rounded-xl bg-slate-50 border border-[#E5E7EB]">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                    Total Stock
                  </p>
                  <p className="text-lg font-bold text-[#111827] mt-0.5">
                    {viewingComp.total_stock}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-800">
                    Available Stock
                  </p>
                  <p className="text-lg font-bold text-emerald-900 mt-0.5">
                    {viewingComp.available_stock}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-indigo-800">
                    Outstanding
                  </p>
                  <p className="text-lg font-bold text-indigo-900 mt-0.5">
                    {viewingComp.borrowed_stock}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                    Location
                  </p>
                  <p className="font-semibold text-[#111827] mt-1">
                    {viewingComp.location || `${viewingComp.cabinet}, ${viewingComp.shelf}`}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                    Cabinet
                  </p>
                  <p className="font-semibold text-[#111827] mt-1">
                    {viewingComp.cabinet || "—"}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                    Shelf / Box
                  </p>
                  <p className="font-semibold text-[#111827] mt-1">
                    {viewingComp.shelf || "—"}
                  </p>
                </div>
              </div>

              {(viewingComp.created_at || viewingComp.updated_at) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-gray-600 pt-1">
                  <div>
                    <span className="font-semibold text-gray-700">Created: </span>
                    {viewingComp.created_at
                      ? new Date(viewingComp.created_at).toLocaleString()
                      : "—"}
                  </div>
                  <div>
                    <span className="font-semibold text-gray-700">Last Updated: </span>
                    {viewingComp.updated_at
                      ? new Date(viewingComp.updated_at).toLocaleString()
                      : "—"}
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-t border-[#E5E7EB] bg-[#F9FAFB]">
              <button
                type="button"
                onClick={() =>
                  setStatusConfirmTarget({
                    comp: viewingComp,
                    nextActive: viewingComp.is_active === false,
                  })
                }
                className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors ${
                  viewingComp.is_active !== false
                    ? "bg-amber-600 hover:bg-amber-700 text-white"
                    : "bg-emerald-600 hover:bg-emerald-700 text-white"
                }`}
              >
                <Power className="w-3.5 h-3.5" />
                <span>
                  {viewingComp.is_active !== false
                    ? "Disable Component"
                    : "Enable Component"}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setViewingComp(null)}
                className="px-4 py-2 rounded-xl border border-[#E5E7EB] bg-white hover:bg-slate-50 text-xs font-semibold text-[#111827] transition-colors"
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
    </div>
  );
};
