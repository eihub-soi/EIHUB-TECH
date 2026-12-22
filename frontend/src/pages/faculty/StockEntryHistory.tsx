import React, { useCallback, useEffect, useState } from "react";
import { apiRequest } from "../../utils/api";
import { mockEngine } from "../../services/mockEngine";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { PaginationBar } from "../../components/common/PaginationBar";
import { hasValidImageUrl } from "../student/BrowseComponents";
import {
  History,
  Search,
  Eye,
  X,
  Filter,
  Calendar,
  PackagePlus,
  ShoppingBag,
  UploadCloud,
  RefreshCw,
} from "lucide-react";

export interface StockEntryRecord {
  id: string;
  tenant_id: string;
  entry_code: string;
  component_id: string;
  component_name: string;
  component_code: string;
  component_category: string;
  component_image_url: string;
  entry_type: "manual" | "purchase" | "import" | string;
  quantity_entered: number;
  previous_stock: number;
  updated_stock: number;
  supplier_name: string;
  purchase_order_id: string;
  purchase_reference: string;
  invoice_number: string;
  purchase_date: string;
  entered_by: string;
  entered_by_name: string;
  location: string;
  cabinet: string;
  shelf: string;
  remarks: string;
  created_at: string;
}

const ENTRY_TYPE_META: Record<
  string,
  { label: string; badgeClass: string; icon: React.ComponentType<{ className?: string }> }
> = {
  manual: {
    label: "Manual Entry",
    badgeClass: "bg-blue-50 text-blue-800 border-blue-200",
    icon: PackagePlus,
  },
  purchase: {
    label: "Stock Purchase",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
    icon: ShoppingBag,
  },
  import: {
    label: "Import",
    badgeClass: "bg-indigo-50 text-indigo-800 border-indigo-200",
    icon: UploadCloud,
  },
};

function getEntryTypeMeta(entryType: string) {
  const key = String(entryType || "manual").toLowerCase();
  return (
    ENTRY_TYPE_META[key] || {
      label: entryType || "Manual Entry",
      badgeClass: "bg-slate-100 text-slate-800 border-slate-200",
      icon: PackagePlus,
    }
  );
}

export const StockEntryHistory: React.FC = () => {
  const [entries, setEntries] = useState<StockEntryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [entryTypeFilter, setEntryTypeFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);
  const pageSize = 10;

  const [selectedEntry, setSelectedEntry] = useState<StockEntryRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailImgBroken, setDetailImgBroken] = useState(false);

  useEscapeKey(() => setSelectedEntry(null), !!selectedEntry);

  const categories = Array.from(
    new Set(mockEngine.getComponents().map((c) => c.category).filter(Boolean)),
  ).sort();

  const fetchEntries = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        limit: String(pageSize),
      });
      if (searchQuery.trim()) qs.set("search", searchQuery.trim());
      if (entryTypeFilter !== "all") qs.set("entry_type", entryTypeFilter);
      if (categoryFilter !== "all") qs.set("category", categoryFilter);
      if (fromDate) qs.set("from_date", fromDate);
      if (toDate) qs.set("to_date", toDate);

      const res = await apiRequest(`/api/stock-entries?${qs.toString()}`);
      setEntries(Array.isArray(res?.items) ? res.items : []);
      setTotalPages(Math.max(1, Number(res?.total_pages ?? 1)));
      setTotalItems(Number(res?.total ?? 0));
    } catch (err: any) {
      setError(err?.message || "Failed to load stock entry history.");
      setEntries([]);
    } finally {
      setLoading(false);
    }
  }, [page, searchQuery, entryTypeFilter, categoryFilter, fromDate, toDate]);

  useEffect(() => {
    fetchEntries();
  }, [fetchEntries]);

  // Automatically refresh whenever inventory or purchase orders sync via mockEngine
  useEffect(() => {
    return mockEngine.subscribe(() => {
      fetchEntries();
    });
  }, [fetchEntries]);

  // Reset to page 1 when filters change
  useEffect(() => {
    setPage(1);
  }, [searchQuery, entryTypeFilter, categoryFilter, fromDate, toDate]);

  const handleOpenDetails = async (entry: StockEntryRecord) => {
    setDetailImgBroken(false);
    setSelectedEntry(entry);
    setDetailLoading(true);
    try {
      const fresh = await apiRequest(`/api/stock-entries/${encodeURIComponent(entry.id)}`);
      if (fresh && fresh.id) {
        setSelectedEntry(fresh as StockEntryRecord);
      }
    } catch {
      // Keep the row snapshot if single-record refresh fails
    } finally {
      setDetailLoading(false);
    }
  };

  const handleClearFilters = () => {
    setSearchQuery("");
    setEntryTypeFilter("all");
    setCategoryFilter("all");
    setFromDate("");
    setToDate("");
    setPage(1);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#111827] tracking-tight flex items-center gap-2.5">
            <History className="w-6 h-6 text-[#1D4ED8]" aria-hidden="true" />
            <span>History – Stock Entry</span>
          </h1>
          <p className="text-xs text-gray-700 mt-1">
            Audit trail of every manual addition, stock purchase, and CSV/Excel import into inventory.
          </p>
        </div>
        <button
          type="button"
          onClick={fetchEntries}
          disabled={loading}
          className="px-4 py-2 rounded-xl bg-white hover:bg-slate-50 border border-[#E5E7EB] text-xs font-semibold text-[#111827] flex items-center gap-2 self-start sm:self-auto transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Filters */}
      <div className="p-4 rounded-xl bg-white border border-[#111827]/8 shadow-card space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="relative lg:col-span-2">
            <Search className="w-4 h-4 text-gray-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search entry ID, component, code, supplier, PO ref, or user..."
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-[#E5E7EB] text-xs text-[#111827] focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>

          <div className="relative">
            <Filter className="w-3.5 h-3.5 text-gray-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <select
              value={entryTypeFilter}
              onChange={(e) => setEntryTypeFilter(e.target.value)}
              aria-label="Filter by entry type"
              className="w-full pl-8 pr-3 py-2 rounded-xl border border-[#E5E7EB] text-xs text-[#111827] bg-white focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="all">All Entry Types</option>
              <option value="manual">Manual Entry</option>
              <option value="purchase">Stock Purchase</option>
              <option value="import">Import</option>
            </select>
          </div>

          <div>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filter by category"
              className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] text-xs text-[#111827] bg-white focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="all">All Categories</option>
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Calendar className="w-3.5 h-3.5 text-gray-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                aria-label="From date"
                title="From date"
                className="w-full pl-8 pr-2 py-2 rounded-xl border border-[#E5E7EB] text-xs text-[#111827] focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
            <div className="relative flex-1">
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                aria-label="To date"
                title="To date"
                className="w-full px-2.5 py-2 rounded-xl border border-[#E5E7EB] text-xs text-[#111827] focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
          </div>
        </div>

        {(searchQuery || entryTypeFilter !== "all" || categoryFilter !== "all" || fromDate || toDate) && (
          <div className="flex items-center justify-between pt-1">
            <p className="text-[11px] text-gray-600">
              Showing {totalItems} matching stock {totalItems === 1 ? "entry" : "entries"}
            </p>
            <button
              type="button"
              onClick={handleClearFilters}
              className="text-xs font-semibold text-[#1D4ED8] hover:underline"
            >
              Clear Filters
            </button>
          </div>
        )}
      </div>

      {/* Table */}
      <div className="rounded-xl bg-white border border-[#111827]/8 shadow-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F9FAFB] text-[10px] font-bold uppercase tracking-wider text-gray-700">
                <th className="py-3.5 px-4">Entry ID</th>
                <th className="py-3.5 px-4">Component</th>
                <th className="py-3.5 px-4">Component Code</th>
                <th className="py-3.5 px-4">Entry Type</th>
                <th className="py-3.5 px-4 text-right">Qty Entered</th>
                <th className="py-3.5 px-4 text-right">Previous Stock</th>
                <th className="py-3.5 px-4 text-right">Updated Stock</th>
                <th className="py-3.5 px-4">Supplier</th>
                <th className="py-3.5 px-4">Purchase Reference</th>
                <th className="py-3.5 px-4">Entered By</th>
                <th className="py-3.5 px-4">Entry Date</th>
                <th className="py-3.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB] text-xs">
              {loading ? (
                <tr>
                  <td colSpan={12} className="py-12 text-center text-gray-500">
                    Loading stock entry history...
                  </td>
                </tr>
              ) : error ? (
                <tr>
                  <td colSpan={12} className="py-12 text-center space-y-2">
                    <p className="text-rose-700 font-semibold">{error}</p>
                    <button
                      type="button"
                      onClick={fetchEntries}
                      className="px-4 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 text-xs font-semibold transition-colors"
                    >
                      Retry
                    </button>
                  </td>
                </tr>
              ) : entries.length === 0 ? (
                <tr>
                  <td colSpan={12} className="py-12 text-center text-gray-600 space-y-2">
                    {searchQuery || entryTypeFilter !== "all" || categoryFilter !== "all" || fromDate || toDate ? (
                      <>
                        <p>No stock entries match your current search or filter criteria.</p>
                        <button
                          type="button"
                          onClick={handleClearFilters}
                          className="px-4 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#111827] text-xs font-semibold transition-colors"
                        >
                          Clear Filters
                        </button>
                      </>
                    ) : (
                      <p>No stock entry history records found.</p>
                    )}
                  </td>
                </tr>
              ) : (
                entries.map((entry) => {
                  const meta = getEntryTypeMeta(entry.entry_type);
                  const TypeIcon = meta.icon;
                  return (
                    <tr key={entry.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3.5 px-4 font-mono font-bold text-[#0B1F4A] whitespace-nowrap">
                        {entry.entry_code || entry.id}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2.5 min-w-[180px]">
                          {hasValidImageUrl(entry.component_image_url) ? (
                            <img
                              src={entry.component_image_url}
                              alt={entry.component_name}
                              className="w-8 h-8 rounded-lg object-cover border border-[#E5E7EB] shrink-0"
                            />
                          ) : (
                            <div className="w-8 h-8 rounded-lg bg-[#F6F7F9] border border-[#E5E7EB] flex items-center justify-center text-[10px] font-bold text-[#0B1F4A] shrink-0">
                              {(entry.component_name || "C").slice(0, 2).toUpperCase()}
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="font-bold text-[#111827] truncate">
                              {entry.component_name}
                            </p>
                            {entry.component_category && (
                              <p className="text-[10px] text-gray-500">
                                {entry.component_category}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-gray-700 whitespace-nowrap">
                        {entry.component_code || "—"}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${meta.badgeClass}`}
                        >
                          <TypeIcon className="w-3 h-3" />
                          <span>{meta.label}</span>
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right font-bold text-emerald-800 whitespace-nowrap">
                        +{entry.quantity_entered}
                      </td>
                      <td className="py-3.5 px-4 text-right font-medium text-gray-700 whitespace-nowrap">
                        {entry.previous_stock}
                      </td>
                      <td className="py-3.5 px-4 text-right font-bold text-[#111827] whitespace-nowrap">
                        {entry.updated_stock}
                      </td>
                      <td className="py-3.5 px-4 text-gray-700">
                        {entry.supplier_name || "—"}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-gray-700 whitespace-nowrap">
                        {entry.purchase_reference || "—"}
                      </td>
                      <td className="py-3.5 px-4 text-gray-700">
                        {entry.entered_by_name || entry.entered_by || "—"}
                      </td>
                      <td className="py-3.5 px-4 text-gray-700 whitespace-nowrap">
                        {entry.created_at
                          ? new Date(entry.created_at).toLocaleString()
                          : "—"}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => handleOpenDetails(entry)}
                          className="p-1.5 rounded-xl bg-slate-100 hover:bg-[#E6F0FF] text-[#0B1F4A] border border-slate-200 transition-colors"
                          title="View Details"
                          aria-label={`View details for ${entry.entry_code || entry.id}`}
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <PaginationBar
          currentPage={page}
          totalPages={totalPages}
          totalItems={totalItems}
          pageSize={pageSize}
          onPrev={() => setPage((p) => Math.max(1, p - 1))}
          onNext={() => setPage((p) => Math.min(totalPages, p + 1))}
          itemLabel="entries"
        />
      </div>

      {/* Single Stock Entry Details Modal */}
      {selectedEntry && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm"
          onClick={() => setSelectedEntry(null)}
        >
          <div
            className="relative w-full max-w-2xl rounded-2xl bg-white border border-[#111827]/10 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E5E7EB]">
              <div className="flex items-center gap-3 min-w-0">
                <h2 className="text-lg font-bold text-[#111827] truncate">
                  Stock Entry {selectedEntry.entry_code || selectedEntry.id}
                </h2>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-xs font-bold border shrink-0 ${
                    getEntryTypeMeta(selectedEntry.entry_type).badgeClass
                  }`}
                >
                  {getEntryTypeMeta(selectedEntry.entry_type).label}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEntry(null)}
                aria-label="Close stock entry details"
                className="p-1.5 rounded-lg text-gray-500 hover:text-[#111827] hover:bg-slate-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5 text-sm">
              {detailLoading && (
                <p className="text-xs text-gray-500">Refreshing entry details...</p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-5 items-start">
                <div className="relative h-36 rounded-xl bg-[#F6F7F9] border border-[#111827]/8 flex items-center justify-center p-3 overflow-hidden">
                  {hasValidImageUrl(selectedEntry.component_image_url) && !detailImgBroken ? (
                    <img
                      src={selectedEntry.component_image_url}
                      alt={selectedEntry.component_name}
                      onError={() => setDetailImgBroken(true)}
                      className="h-full object-contain"
                    />
                  ) : (
                    <span className="text-xs font-bold text-[#0B1F4A] text-center break-words">
                      {selectedEntry.component_name}
                    </span>
                  )}
                </div>

                <div className="sm:col-span-2 grid grid-cols-2 gap-3 text-xs">
                  <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                      Entry ID
                    </p>
                    <p className="font-mono font-bold text-[#111827] mt-1">
                      {selectedEntry.entry_code || selectedEntry.id}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                      Component Code
                    </p>
                    <p className="font-mono font-bold text-[#111827] mt-1">
                      {selectedEntry.component_code || "—"}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB] col-span-2">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                      Component Name
                    </p>
                    <p className="font-bold text-[#111827] mt-1">
                      {selectedEntry.component_name}
                      {selectedEntry.component_category
                        ? ` (${selectedEntry.component_category})`
                        : ""}
                    </p>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="p-3 rounded-xl bg-slate-50 border border-[#E5E7EB]">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                    Previous Stock
                  </p>
                  <p className="text-lg font-bold text-[#111827] mt-0.5">
                    {selectedEntry.previous_stock}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-800">
                    Quantity Entered
                  </p>
                  <p className="text-lg font-bold text-emerald-900 mt-0.5">
                    +{selectedEntry.quantity_entered}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-blue-50/70 border border-blue-200">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-blue-800">
                    Updated Stock
                  </p>
                  <p className="text-lg font-bold text-blue-900 mt-0.5">
                    {selectedEntry.updated_stock}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                    Entered By
                  </p>
                  <p className="font-semibold text-[#111827] mt-1">
                    {selectedEntry.entered_by_name || selectedEntry.entered_by}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                    Entry Date & Time
                  </p>
                  <p className="font-semibold text-[#111827] mt-1">
                    {selectedEntry.created_at
                      ? new Date(selectedEntry.created_at).toLocaleString()
                      : "—"}
                  </p>
                </div>

                {(selectedEntry.supplier_name ||
                  selectedEntry.purchase_reference ||
                  selectedEntry.invoice_number ||
                  selectedEntry.purchase_date) && (
                  <>
                    {selectedEntry.supplier_name && (
                      <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                          Supplier
                        </p>
                        <p className="font-semibold text-[#111827] mt-1">
                          {selectedEntry.supplier_name}
                        </p>
                      </div>
                    )}
                    {selectedEntry.purchase_reference && (
                      <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                          Purchase Reference
                        </p>
                        <p className="font-mono font-semibold text-[#111827] mt-1">
                          {selectedEntry.purchase_reference}
                        </p>
                      </div>
                    )}
                    {selectedEntry.invoice_number && (
                      <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                          Invoice Number
                        </p>
                        <p className="font-mono font-semibold text-[#111827] mt-1">
                          {selectedEntry.invoice_number}
                        </p>
                      </div>
                    )}
                    {selectedEntry.purchase_date && (
                      <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                          Purchase Date
                        </p>
                        <p className="font-semibold text-[#111827] mt-1">
                          {new Date(selectedEntry.purchase_date).toLocaleString()}
                        </p>
                      </div>
                    )}
                  </>
                )}

                {(selectedEntry.location || selectedEntry.cabinet || selectedEntry.shelf) && (
                  <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB] sm:col-span-2">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                      Location / Cabinet & Shelf
                    </p>
                    <p className="font-semibold text-[#111827] mt-1">
                      {[selectedEntry.location, selectedEntry.cabinet, selectedEntry.shelf]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                )}

                {selectedEntry.remarks && (
                  <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB] sm:col-span-2">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                      Remarks / Notes
                    </p>
                    <p className="text-gray-700 mt-1">{selectedEntry.remarks}</p>
                  </div>
                )}
              </div>
            </div>

            <div className="flex justify-end px-6 py-4 border-t border-[#E5E7EB] bg-[#F9FAFB]">
              <button
                type="button"
                onClick={() => setSelectedEntry(null)}
                className="px-4 py-2 rounded-xl border border-[#E5E7EB] bg-white hover:bg-slate-50 text-xs font-semibold text-[#111827] transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
