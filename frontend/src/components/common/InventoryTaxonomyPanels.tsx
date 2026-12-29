import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  CheckCircle2,
  Edit2,
  Layers,
  Plus,
  Ruler,
  Search,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { apiRequest } from "../../utils/api";
import { ConfirmDialog } from "./ConfirmDialog";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";
import { useRealtimeSubscription } from "../../hooks/useRealtimeSubscription";

export interface InventoryCategoryRecord {
  id: string;
  name: string;
  code: string;
  description: string;
  is_active: boolean;
  component_count: number;
  created_at: string;
  updated_at: string;
}

export interface InventoryUnitRecord {
  id: string;
  name: string;
  symbol: string;
  description: string;
  is_active: boolean;
  component_count: number;
  created_at: string;
  updated_at: string;
}

interface InventoryTaxonomyPanelsProps {
  activeSection?: "categories" | "units";
}

export const InventoryTaxonomyPanels: React.FC<InventoryTaxonomyPanelsProps> = ({
  activeSection,
}) => {
  // Category state
  const [categories, setCategories] = useState<InventoryCategoryRecord[]>([]);
  const [catLoading, setCatLoading] = useState(false);
  const [catSearch, setCatSearch] = useState("");
  const [catStatusFilter, setCatStatusFilter] = useState<"all" | "active" | "inactive">("all");
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [editingCat, setEditingCat] = useState<InventoryCategoryRecord | null>(null);
  const [catName, setCatName] = useState("");
  const [catCode, setCatCode] = useState("");
  const [catDesc, setCatDesc] = useState("");
  const [catActive, setCatActive] = useState(true);
  const [catSaving, setCatSaving] = useState(false);
  const [deleteCatTarget, setDeleteCatTarget] = useState<InventoryCategoryRecord | null>(null);
  const [catDeleting, setCatDeleting] = useState(false);

  // Unit state
  const [units, setUnits] = useState<InventoryUnitRecord[]>([]);
  const [unitLoading, setUnitLoading] = useState(false);
  const [unitSearch, setUnitSearch] = useState("");
  const [unitStatusFilter, setUnitStatusFilter] = useState<"all" | "active" | "inactive">("all");
  const [unitModalOpen, setUnitModalOpen] = useState(false);
  const [editingUnit, setEditingUnit] = useState<InventoryUnitRecord | null>(null);
  const [unitName, setUnitName] = useState("");
  const [unitSymbol, setUnitSymbol] = useState("");
  const [unitDesc, setUnitDesc] = useState("");
  const [unitActive, setUnitActive] = useState(true);
  const [unitSaving, setUnitSaving] = useState(false);
  const [deleteUnitTarget, setDeleteUnitTarget] = useState<InventoryUnitRecord | null>(null);
  const [unitDeleting, setUnitDeleting] = useState(false);

  const catDialogRef = useRef<HTMLDivElement>(null);
  const unitDialogRef = useRef<HTMLDivElement>(null);
  useEscapeKey(() => { if (!catSaving) setCatModalOpen(false); }, catModalOpen);
  useEscapeKey(() => { if (!unitSaving) setUnitModalOpen(false); }, unitModalOpen);
  useDialogFocusTrap(catModalOpen, catDialogRef);
  useDialogFocusTrap(unitModalOpen, unitDialogRef);

  const loadCategories = useCallback(async (silent = false) => {
    if (!silent) setCatLoading(true);
    try {
      const res = await apiRequest("/api/categories");
      setCategories(Array.isArray(res?.records) ? res.records : []);
    } catch (err: any) {
      if (!silent) toast.error(err?.message || "Failed to load categories");
    } finally {
      if (!silent) setCatLoading(false);
    }
  }, []);

  const loadUnits = useCallback(async (silent = false) => {
    if (!silent) setUnitLoading(true);
    try {
      const res = await apiRequest("/api/units");
      setUnits(Array.isArray(res?.records) ? res.records : []);
    } catch (err: any) {
      if (!silent) toast.error(err?.message || "Failed to load units");
    } finally {
      if (!silent) setUnitLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCategories();
    void loadUnits();
  }, [loadCategories, loadUnits]);

  useRealtimeSubscription(["inventory"], () => {
    void loadCategories(true);
    void loadUnits(true);
  });

  const filteredCategories = useMemo(() => {
    const q = catSearch.trim().toLowerCase();
    return categories.filter((c) => {
      if (catStatusFilter === "active" && !c.is_active) return false;
      if (catStatusFilter === "inactive" && c.is_active) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.code.toLowerCase().includes(q) ||
        (c.description || "").toLowerCase().includes(q)
      );
    });
  }, [categories, catSearch, catStatusFilter]);

  const filteredUnits = useMemo(() => {
    const q = unitSearch.trim().toLowerCase();
    return units.filter((u) => {
      if (unitStatusFilter === "active" && !u.is_active) return false;
      if (unitStatusFilter === "inactive" && u.is_active) return false;
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.symbol.toLowerCase().includes(q) ||
        (u.description || "").toLowerCase().includes(q)
      );
    });
  }, [units, unitSearch, unitStatusFilter]);

  // Category handlers
  const openAddCategory = () => {
    setEditingCat(null);
    setCatName("");
    setCatCode("");
    setCatDesc("");
    setCatActive(true);
    setCatModalOpen(true);
  };

  const openEditCategory = (cat: InventoryCategoryRecord) => {
    setEditingCat(cat);
    setCatName(cat.name);
    setCatCode(cat.code);
    setCatDesc(cat.description || "");
    setCatActive(cat.is_active);
    setCatModalOpen(true);
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (catSaving) return;
    if (!catName.trim() || catName.trim().length < 2) {
      toast.error("Category name must be at least 2 characters.");
      return;
    }
    setCatSaving(true);
    try {
      const payload = {
        name: catName.trim(),
        ...(catCode.trim() ? { code: catCode.trim().toUpperCase() } : {}),
        description: catDesc.trim(),
        is_active: catActive,
      };
      if (editingCat) {
        await apiRequest(`/api/categories/${encodeURIComponent(editingCat.id)}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        toast.success(`Category "${catName.trim()}" updated.`);
      } else {
        await apiRequest("/api/categories", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        toast.success(`Category "${catName.trim()}" created.`);
      }
      setCatModalOpen(false);
      await loadCategories();
    } catch (err: any) {
      toast.error(err?.data?.detail || err?.message || "Failed to save category");
    } finally {
      setCatSaving(false);
    }
  };

  const handleToggleCategory = async (cat: InventoryCategoryRecord) => {
    try {
      await apiRequest(`/api/categories/${encodeURIComponent(cat.id)}`, {
        method: "PUT",
        body: JSON.stringify({ is_active: !cat.is_active }),
      });
      toast.success(`Category "${cat.name}" ${!cat.is_active ? "activated" : "deactivated"}.`);
      await loadCategories();
    } catch (err: any) {
      toast.error(err?.data?.detail || err?.message || "Failed to update category status");
    }
  };

  const handleConfirmDeleteCategory = async () => {
    if (!deleteCatTarget || catDeleting) return;
    setCatDeleting(true);
    try {
      await apiRequest(`/api/categories/${encodeURIComponent(deleteCatTarget.id)}`, {
        method: "DELETE",
      });
      toast.success(`Category "${deleteCatTarget.name}" deleted.`);
      setDeleteCatTarget(null);
      await loadCategories();
    } catch (err: any) {
      toast.error(err?.data?.detail || err?.message || "Cannot delete category");
    } finally {
      setCatDeleting(false);
    }
  };

  // Unit handlers
  const openAddUnit = () => {
    setEditingUnit(null);
    setUnitName("");
    setUnitSymbol("");
    setUnitDesc("");
    setUnitActive(true);
    setUnitModalOpen(true);
  };

  const openEditUnit = (unit: InventoryUnitRecord) => {
    setEditingUnit(unit);
    setUnitName(unit.name);
    setUnitSymbol(unit.symbol);
    setUnitDesc(unit.description || "");
    setUnitActive(unit.is_active);
    setUnitModalOpen(true);
  };

  const handleSaveUnit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (unitSaving) return;
    if (!unitName.trim() || !unitSymbol.trim()) {
      toast.error("Unit name and symbol are required.");
      return;
    }
    setUnitSaving(true);
    try {
      const payload = {
        name: unitName.trim(),
        symbol: unitSymbol.trim(),
        description: unitDesc.trim(),
        is_active: unitActive,
      };
      if (editingUnit) {
        await apiRequest(`/api/units/${encodeURIComponent(editingUnit.id)}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        toast.success(`Unit "${unitName.trim()} (${unitSymbol.trim()})" updated.`);
      } else {
        await apiRequest("/api/units", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        toast.success(`Unit "${unitName.trim()} (${unitSymbol.trim()})" created.`);
      }
      setUnitModalOpen(false);
      await loadUnits();
    } catch (err: any) {
      toast.error(err?.data?.detail || err?.message || "Failed to save unit");
    } finally {
      setUnitSaving(false);
    }
  };

  const handleToggleUnit = async (unit: InventoryUnitRecord) => {
    try {
      await apiRequest(`/api/units/${encodeURIComponent(unit.id)}`, {
        method: "PUT",
        body: JSON.stringify({ is_active: !unit.is_active }),
      });
      toast.success(`Unit "${unit.name}" ${!unit.is_active ? "activated" : "deactivated"}.`);
      await loadUnits();
    } catch (err: any) {
      toast.error(err?.data?.detail || err?.message || "Failed to update unit status");
    }
  };

  const handleConfirmDeleteUnit = async () => {
    if (!deleteUnitTarget || unitDeleting) return;
    setUnitDeleting(true);
    try {
      await apiRequest(`/api/units/${encodeURIComponent(deleteUnitTarget.id)}`, {
        method: "DELETE",
      });
      toast.success(`Unit "${deleteUnitTarget.name}" deleted.`);
      setDeleteUnitTarget(null);
      await loadUnits();
    } catch (err: any) {
      toast.error(err?.data?.detail || err?.message || "Cannot delete unit");
    } finally {
      setUnitDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {activeSection === "categories" && (
        <div className="glass-card rounded-2xl border border-[#111827]/10 overflow-hidden">
          <div className="p-5 border-b border-[#111827]/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-[#111827] flex items-center gap-2">
                <Layers className="w-4 h-4 text-[#0B1F4A]" /> Category Management
              </h2>
              <p className="text-xs text-[#4B5565] mt-0.5">
                Manage component categories used across inventory, purchases, imports, and reports.
              </p>
            </div>
            <button
              type="button"
              onClick={openAddCategory}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-semibold shrink-0"
            >
              <Plus className="w-3.5 h-3.5" /> Add Category
            </button>
          </div>

          <div className="p-4 border-b border-[#111827]/10 flex flex-col sm:flex-row gap-3 bg-[#F8FAFC]">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#4B5565] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={catSearch}
                onChange={(e) => setCatSearch(e.target.value)}
                placeholder="Search category name, code, or description..."
                className="w-full pl-9 pr-3 py-2 rounded-xl glass-input text-xs text-[#111827]"
              />
            </div>
            <select
              value={catStatusFilter}
              onChange={(e) => setCatStatusFilter(e.target.value as "all" | "active" | "inactive")}
              className="px-3 py-2 rounded-xl glass-input text-xs text-[#111827]"
            >
              <option value="all">All Statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#111827]/10 bg-[#F6F7F9] text-[#4B5565] font-semibold">
                  <th className="py-3 px-4">Category Name</th>
                  <th className="py-3 px-4">Code</th>
                  <th className="py-3 px-4">Description</th>
                  <th className="py-3 px-4 text-center">Components</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#111827]/8">
                {catLoading ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-[#4B5565]">
                      Loading categories...
                    </td>
                  </tr>
                ) : filteredCategories.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-[#4B5565]">
                      No categories match your filter.
                    </td>
                  </tr>
                ) : (
                  filteredCategories.map((cat) => (
                    <tr key={cat.id} className="hover:bg-[#F9FAFB]">
                      <td className="py-3 px-4 font-semibold text-[#111827]">{cat.name}</td>
                      <td className="py-3 px-4 font-mono text-[#0B1F4A]">{cat.code}</td>
                      <td className="py-3 px-4 text-[#4B5565] max-w-xs truncate">{cat.description || "—"}</td>
                      <td className="py-3 px-4 text-center font-mono">{cat.component_count}</td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                            cat.is_active
                              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                              : "bg-slate-100 text-slate-600 border-slate-200"
                          }`}
                        >
                          {cat.is_active ? "Active" : "Inactive"}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditCategory(cat)}
                            className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-[#0B1F4A]"
                            title="Edit Category"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleCategory(cat)}
                            className={`p-1.5 rounded-lg ${
                              cat.is_active
                                ? "bg-amber-50 hover:bg-amber-100 text-amber-700"
                                : "bg-emerald-50 hover:bg-emerald-100 text-emerald-700"
                            }`}
                            title={cat.is_active ? "Deactivate Category" : "Activate Category"}
                          >
                            {cat.is_active ? <XCircle className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteCatTarget(cat)}
                            className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700"
                            title="Delete Category"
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
      )}

      {activeSection === "units" && (
        <div className="glass-card rounded-2xl border border-[#111827]/10 overflow-hidden">
          <div className="p-5 border-b border-[#111827]/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-[#111827] flex items-center gap-2">
                <Ruler className="w-4 h-4 text-[#0B1F4A]" /> Unit of Measurement Management
              </h2>
              <p className="text-xs text-[#4B5565] mt-0.5">
                Configure standardized units used across components, purchases, imports, and stock reports.
              </p>
            </div>
            <button
              type="button"
              onClick={openAddUnit}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-semibold shrink-0"
            >
              <Plus className="w-3.5 h-3.5" /> Add Unit
            </button>
          </div>

          <div className="p-4 border-b border-[#111827]/10 flex flex-col sm:flex-row gap-3 bg-[#F8FAFC]">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#4B5565] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={unitSearch}
                onChange={(e) => setUnitSearch(e.target.value)}
                placeholder="Search unit name, symbol, or description..."
                className="w-full pl-9 pr-3 py-2 rounded-xl glass-input text-xs text-[#111827]"
              />
            </div>
            <select
              value={unitStatusFilter}
              onChange={(e) => setUnitStatusFilter(e.target.value as "all" | "active" | "inactive")}
              className="px-3 py-2 rounded-xl glass-input text-xs text-[#111827]"
            >
              <option value="all">All Statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#111827]/10 bg-[#F6F7F9] text-[#4B5565] font-semibold">
                  <th className="py-3 px-4">Unit Name</th>
                  <th className="py-3 px-4">Symbol</th>
                  <th className="py-3 px-4">Description</th>
                  <th className="py-3 px-4 text-center">Components</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#111827]/8">
                {unitLoading ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-[#4B5565]">
                      Loading units...
                    </td>
                  </tr>
                ) : filteredUnits.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-[#4B5565]">
                      No units match your filter.
                    </td>
                  </tr>
                ) : (
                  filteredUnits.map((unit) => (
                    <tr key={unit.id} className="hover:bg-[#F9FAFB]">
                      <td className="py-3 px-4 font-semibold text-[#111827]">{unit.name}</td>
                      <td className="py-3 px-4 font-mono font-semibold text-[#0B1F4A]">{unit.symbol}</td>
                      <td className="py-3 px-4 text-[#4B5565] max-w-xs truncate">{unit.description || "—"}</td>
                      <td className="py-3 px-4 text-center font-mono">{unit.component_count}</td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                            unit.is_active
                              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                              : "bg-slate-100 text-slate-600 border-slate-200"
                          }`}
                        >
                          {unit.is_active ? "Active" : "Inactive"}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditUnit(unit)}
                            className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-[#0B1F4A]"
                            title="Edit Unit"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleUnit(unit)}
                            className={`p-1.5 rounded-lg ${
                              unit.is_active
                                ? "bg-amber-50 hover:bg-amber-100 text-amber-700"
                                : "bg-emerald-50 hover:bg-emerald-100 text-emerald-700"
                            }`}
                            title={unit.is_active ? "Deactivate Unit" : "Activate Unit"}
                          >
                            {unit.is_active ? <XCircle className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteUnitTarget(unit)}
                            className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700"
                            title="Delete Unit"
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
      )}

      {/* Add/Edit Category Modal */}
      {catModalOpen && (
        <div
          ref={catDialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="cat-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs"
        >
          <div className="bg-white rounded-2xl border border-[#111827]/10 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E5E7EB] flex items-center justify-between">
              <h3 id="cat-modal-title" className="text-sm font-bold text-[#111827]">
                {editingCat ? "Edit Category" : "Add Category"}
              </h3>
              <button
                type="button"
                disabled={catSaving}
                onClick={() => setCatModalOpen(false)}
                aria-label="Close category modal"
                className="p-1 text-[#4B5565] hover:text-gray-700"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={handleSaveCategory} className="p-5 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-[#111827] mb-1">Category Name *</label>
                <input
                  type="text"
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  placeholder="E.g. Robotics Actuators"
                  className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                  required
                />
              </div>
              <div>
                <label className="block font-semibold text-[#111827] mb-1">
                  Category Code (auto-generated if blank)
                </label>
                <input
                  type="text"
                  value={catCode}
                  onChange={(e) => setCatCode(e.target.value.toUpperCase())}
                  placeholder="E.g. CAT-ACT-01"
                  className="w-full px-3 py-2 rounded-xl glass-input font-mono text-[#111827]"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#111827] mb-1">Description</label>
                <textarea
                  rows={2}
                  value={catDesc}
                  onChange={(e) => setCatDesc(e.target.value)}
                  placeholder="Optional description..."
                  className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                />
              </div>
              <div className="flex items-center justify-between pt-1">
                <label className="font-semibold text-[#111827]">Status</label>
                <select
                  value={catActive ? "active" : "inactive"}
                  onChange={(e) => setCatActive(e.target.value === "active")}
                  className="px-3 py-1.5 rounded-xl glass-input text-[#111827]"
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
                <button
                  type="button"
                  disabled={catSaving}
                  onClick={() => setCatModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-[#E5E7EB] bg-white font-semibold text-[#111827]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={catSaving}
                  className="px-4 py-2 rounded-xl bg-[#0B1F4A] text-white font-semibold disabled:opacity-50"
                >
                  {catSaving ? "Saving..." : "Save Category"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add/Edit Unit Modal */}
      {unitModalOpen && (
        <div
          ref={unitDialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="unit-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs"
        >
          <div className="bg-white rounded-2xl border border-[#111827]/10 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E5E7EB] flex items-center justify-between">
              <h3 id="unit-modal-title" className="text-sm font-bold text-[#111827]">
                {editingUnit ? "Edit Unit of Measurement" : "Add Unit of Measurement"}
              </h3>
              <button
                type="button"
                disabled={unitSaving}
                onClick={() => setUnitModalOpen(false)}
                aria-label="Close unit modal"
                className="p-1 text-[#4B5565] hover:text-gray-700"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={handleSaveUnit} className="p-5 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-[#111827] mb-1">Unit Name *</label>
                <input
                  type="text"
                  value={unitName}
                  onChange={(e) => setUnitName(e.target.value)}
                  placeholder="E.g. Pieces"
                  className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                  required
                />
              </div>
              <div>
                <label className="block font-semibold text-[#111827] mb-1">Unit Symbol / Abbreviation *</label>
                <input
                  type="text"
                  value={unitSymbol}
                  onChange={(e) => setUnitSymbol(e.target.value)}
                  placeholder="E.g. pcs"
                  className="w-full px-3 py-2 rounded-xl glass-input font-mono text-[#111827]"
                  required
                />
              </div>
              <div>
                <label className="block font-semibold text-[#111827] mb-1">Description</label>
                <textarea
                  rows={2}
                  value={unitDesc}
                  onChange={(e) => setUnitDesc(e.target.value)}
                  placeholder="Optional description..."
                  className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                />
              </div>
              <div className="flex items-center justify-between pt-1">
                <label className="font-semibold text-[#111827]">Status</label>
                <select
                  value={unitActive ? "active" : "inactive"}
                  onChange={(e) => setUnitActive(e.target.value === "active")}
                  className="px-3 py-1.5 rounded-xl glass-input text-[#111827]"
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
                <button
                  type="button"
                  disabled={unitSaving}
                  onClick={() => setUnitModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-[#E5E7EB] bg-white font-semibold text-[#111827]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={unitSaving}
                  className="px-4 py-2 rounded-xl bg-[#0B1F4A] text-white font-semibold disabled:opacity-50"
                >
                  {unitSaving ? "Saving..." : "Save Unit"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={deleteCatTarget !== null}
        title="Delete Category"
        description={`Are you sure you want to delete category "${deleteCatTarget?.name || ""}"? Categories referenced by components or transactions cannot be deleted.`}
        confirmLabel="Delete Category"
        variant="danger"
        isSubmitting={catDeleting}
        onCancel={() => setDeleteCatTarget(null)}
        onConfirm={handleConfirmDeleteCategory}
      />

      <ConfirmDialog
        isOpen={deleteUnitTarget !== null}
        title="Delete Unit of Measurement"
        description={`Are you sure you want to delete unit "${deleteUnitTarget?.name || ""} (${deleteUnitTarget?.symbol || ""})"? Units referenced by components or transactions cannot be deleted.`}
        confirmLabel="Delete Unit"
        variant="danger"
        isSubmitting={unitDeleting}
        onCancel={() => setDeleteUnitTarget(null)}
        onConfirm={handleConfirmDeleteUnit}
      />
    </div>
  );
};
