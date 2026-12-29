import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Loader2, Plus, Search } from "lucide-react";
import { apiRequest } from "../../utils/api";
import { mockEngine } from "../../services/mockEngine";
import { useEscapeKey } from "../../hooks/useEscapeKey";

interface CategoryDropdownProps {
  value: string;
  onChange: (nextCategory: string) => void;
  fallbackCategories?: string[];
}

export const CategoryDropdown: React.FC<CategoryDropdownProps> = ({
  value,
  onChange,
  fallbackCategories = [],
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [categories, setCategories] = useState<string[]>(() => {
    const preloaded = mockEngine.getCategories();
    return preloaded.length > 0 ? preloaded : fallbackCategories;
  });
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [showAddForm, setShowAddForm] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [savingNew, setSavingNew] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const newInputRef = useRef<HTMLInputElement>(null);

  const closeDropdown = useCallback(() => {
    setIsOpen(false);
    setShowAddForm(false);
    setNewCategoryName("");
    setAddError(null);
    setSearch("");
    setActiveIndex(-1);
  }, []);

  // LIFO Escape stack: closes add form or dropdown without closing the parent modal
  useEscapeKey(() => {
    if (showAddForm) {
      setShowAddForm(false);
      setNewCategoryName("");
      setAddError(null);
    } else {
      closeDropdown();
    }
  }, isOpen);

  useEffect(() => {
    const onOutsideClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeDropdown();
      }
    };
    if (isOpen) {
      document.addEventListener("mousedown", onOutsideClick);
    }
    return () => document.removeEventListener("mousedown", onOutsideClick);
  }, [isOpen, closeDropdown]);

  const fetchCategories = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiRequest("/api/categories?active_only=true");
      const list = Array.isArray(res?.categories)
        ? res.categories
        : Array.isArray(res?.items)
          ? res.items
          : Array.isArray(res)
            ? res
            : [];
      const merged = Array.from(
        new Set([
          ...list.map((v: unknown) => String(v || "").trim()).filter(Boolean),
          ...fallbackCategories.map((v) => v.trim()).filter(Boolean),
        ]),
      ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
      setCategories(merged);
    } catch (err: any) {
      setLoadError(err?.message || "Failed to load categories.");
      if (fallbackCategories.length > 0) {
        setCategories(
          Array.from(new Set(fallbackCategories.map((v) => v.trim()).filter(Boolean))).sort((a, b) =>
            a.localeCompare(b, undefined, { sensitivity: "base" }),
          ),
        );
      }
    } finally {
      setLoading(false);
    }
  }, [fallbackCategories]);

  const handleToggle = () => {
    if (isOpen) {
      closeDropdown();
      return;
    }
    setIsOpen(true);
    void fetchCategories();
    setTimeout(() => searchInputRef.current?.focus(), 0);
  };

  const filteredCategories = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter((c) => c.toLowerCase().includes(q));
  }, [categories, search]);

  const handleSelect = (cat: string) => {
    onChange(cat);
    closeDropdown();
  };

  const handleCreateCategory = async () => {
    if (savingNew) return;
    const trimmed = newCategoryName.trim();
    if (!trimmed) {
      setAddError("Category name cannot be empty.");
      return;
    }
    const existing = categories.find((c) => c.toLowerCase() === trimmed.toLowerCase());
    if (existing) {
      setAddError(`Category "${existing}" already exists.`);
      return;
    }

    setSavingNew(true);
    setAddError(null);
    try {
      const res = await apiRequest("/api/categories", {
        method: "POST",
        body: JSON.stringify({ name: trimmed }),
      });
      const createdName = String(res?.name || trimmed).trim();
      const updatedList = Array.isArray(res?.categories)
        ? res.categories.map((v: unknown) => String(v || "").trim()).filter(Boolean)
        : Array.from(new Set([...categories, createdName])).sort((a, b) =>
            a.localeCompare(b, undefined, { sensitivity: "base" }),
          );
      setCategories(updatedList);
      onChange(createdName);
      closeDropdown();
    } catch (err: any) {
      setAddError(err?.message || "Failed to add category.");
    } finally {
      setSavingNew(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        handleToggle();
      }
      return;
    }
    if (showAddForm) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) =>
        filteredCategories.length === 0 ? -1 : (prev + 1) % filteredCategories.length,
      );
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) =>
        filteredCategories.length === 0
          ? -1
          : prev <= 0
            ? filteredCategories.length - 1
            : prev - 1,
      );
    } else if (e.key === "Enter" && activeIndex >= 0 && activeIndex < filteredCategories.length) {
      e.preventDefault();
      handleSelect(filteredCategories[activeIndex]);
    }
  };

  return (
    <div ref={containerRef} className="relative" onKeyDown={handleKeyDown}>
      <button
        type="button"
        onClick={handleToggle}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-label="Category"
        className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] flex items-center justify-between gap-2 text-left text-xs focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30"
      >
        <span className={value ? "truncate text-[#111827]" : "truncate text-[#4B5565]"}>
          {value || "Select category..."}
        </span>
        <ChevronDown
          className={`w-4 h-4 text-[#4B5565] shrink-0 transition-transform ${isOpen ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>

      {isOpen && (
        <div className="absolute left-0 right-0 mt-1.5 z-50 bg-white rounded-xl border border-[#111827]/12 shadow-elevated overflow-hidden">
          {/* Search Input */}
          <div className="p-2 border-b border-[#E5E7EB] bg-[#F9FAFB]">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#4B5565] absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setActiveIndex(0);
                }}
                placeholder="Search categories..."
                className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-white border border-[#E5E7EB] text-xs text-[#111827] focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
          </div>

          {/* Options List */}
          <div role="listbox" className="max-h-44 overflow-y-auto py-1">
            {loading && categories.length === 0 ? (
              <div className="px-3 py-3 text-xs text-[#4B5565] flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading categories...
              </div>
            ) : loadError && categories.length === 0 ? (
              <div className="px-3 py-2.5 text-xs text-rose-600">{loadError}</div>
            ) : filteredCategories.length === 0 ? (
              <div className="px-3 py-2.5 text-xs text-[#4B5565]">
                No matching categories found.
              </div>
            ) : (
              filteredCategories.map((cat, idx) => {
                const isSelected = cat.toLowerCase() === (value || "").trim().toLowerCase();
                const isHighlighted = idx === activeIndex;
                return (
                  <button
                    key={cat}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => handleSelect(cat)}
                    className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors ${
                      isHighlighted
                        ? "bg-blue-50 text-[#0B1F4A]"
                        : isSelected
                          ? "bg-slate-50 text-[#0B1F4A] font-semibold"
                          : "text-[#111827] hover:bg-slate-50"
                    }`}
                  >
                    <span className="truncate">{cat}</span>
                    {isSelected && <Check className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" />}
                  </button>
                );
              })
            )}
          </div>

          {/* Add New Category Footer */}
          <div className="border-t border-[#E5E7EB] bg-[#F9FAFB] p-2">
            {!showAddForm ? (
              <button
                type="button"
                onClick={() => {
                  setShowAddForm(true);
                  setAddError(null);
                  setNewCategoryName("");
                  setTimeout(() => newInputRef.current?.focus(), 0);
                }}
                className="w-full px-2.5 py-1.5 rounded-lg text-left text-xs font-semibold text-[#1D4ED8] hover:bg-blue-50 flex items-center gap-1.5 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" /> + Add New Category
              </button>
            ) : (
              <div className="space-y-2 p-1">
                <input
                  ref={newInputRef}
                  type="text"
                  value={newCategoryName}
                  onChange={(e) => {
                    setNewCategoryName(e.target.value);
                    if (addError) setAddError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.stopPropagation();
                      void handleCreateCategory();
                    }
                  }}
                  placeholder="Enter new category name"
                  className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E7EB] text-xs text-[#111827] focus:outline-none focus:border-[#1D4ED8]"
                />
                {addError && (
                  <p className="text-[11px] text-rose-600 font-medium">{addError}</p>
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCreateCategory()}
                    disabled={savingNew}
                    className="flex-1 py-1.5 rounded-lg bg-[#0B1F4A] hover:bg-[#132F6E] disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-1"
                  >
                    {savingNew && <Loader2 className="w-3 h-3 animate-spin" />}
                    Add
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowAddForm(false);
                      setNewCategoryName("");
                      setAddError(null);
                    }}
                    disabled={savingNew}
                    className="flex-1 py-1.5 rounded-lg bg-white border border-[#E5E7EB] hover:bg-slate-100 text-gray-700 text-xs font-semibold"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
