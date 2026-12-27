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

export interface StockEntryComponentItem {
  id: string;
  entry_code: string;
  component_id: string;
  component_name: string;
  component_code: string;
  component_category: string;
  component_image_url: string;
  hsn_code?: string;
  unit?: string;
  quantity_entered: number;
  previous_stock: number;
  updated_stock: number;
  location: string;
  cabinet: string;
  shelf: string;
  unit_cost?: number | null;
  total_cost?: number | null;
  item_status?: string;
  remarks?: string;
  created_at: string;
}

export interface StockEntryTransaction {
  id: string;
  entry_code: string;
  entry_type: "manual" | "purchase" | "import" | string;
  reference: string;
  total_components: number;
  total_quantity: number;
  total_amount: number;
  entered_by: string;
  entered_by_name: string;
  entered_by_role?: string;
  supplier_name: string;
  purchase_reference: string;
  invoice_number: string;
  purchase_date: string;
  import_job_id?: string;
  import_filename?: string;
  total_rows?: number;
  imported_count?: number;
  updated_count?: number;
  skipped_count?: number;
  legacy_details_unavailable?: boolean;
  remarks: string;
  created_at: string;
  items: StockEntryComponentItem[];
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
    label: "Purchase",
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
      label: entryType || "Manual",
      badgeClass: "bg-slate-100 text-slate-800 border-slate-200",
      icon: PackagePlus,
    }
  );
}

export const StockEntryHistory: React.FC = () => {
  const cachedPreview = mockEngine.getStockEntriesPreview();
  const initialCachedItems: StockEntryTransaction[] = Array.isArray(cachedPreview?.items)
    ? (cachedPreview.items as StockEntryTransaction[]).slice(0, 10)
    : [];
  const [cachedAllItems, setCachedAllItems] = useState<StockEntryTransaction[]>(
    Array.isArray(cachedPreview?.items) ? (cachedPreview.items as StockEntryTransaction[]) : [],
  );
  const [isFullyCached, setIsFullyCached] = useState<boolean>(Boolean(cachedPreview?.fullyLoaded));
  const [entries, setEntries] = useState<StockEntryTransaction[]>(initialCachedItems);
  const [loading, setLoading] = useState(!cachedPreview?.fullyLoaded && initialCachedItems.length === 0);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isEngineSyncing, setIsEngineSyncing] = useState<boolean>(mockEngine.getSyncState().isSyncing);

  const [searchQuery, setSearchQuery] = useState("");
  const [entryTypeFilter, setEntryTypeFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(
    cachedPreview?.total ? Math.max(1, Math.ceil(Number(cachedPreview.total) / 10)) : 1,
  );
  const [totalItems, setTotalItems] = useState(Number(cachedPreview?.total ?? initialCachedItems.length));
  const pageSize = 10;

  const [selectedEntry, setSelectedEntry] = useState<StockEntryTransaction | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const fetchSeqRef = React.useRef(0);
  const abortRef = React.useRef<AbortController | null>(null);
  const entriesCountRef = React.useRef(initialCachedItems.length);

  useEscapeKey(() => setSelectedEntry(null), !!selectedEntry);

  const categories = Array.from(
    new Set(mockEngine.getComponents().map((c) => c.category).filter(Boolean)),
  ).sort();

  const applyLocalFilterAndPaginate = useCallback(
    (source: StockEntryTransaction[]) => {
      const q = searchQuery.trim().toLowerCase();
      const filtered = source.filter((tx) => {
        if (entryTypeFilter !== "all" && String(tx.entry_type || "").toLowerCase() !== entryTypeFilter) {
          return false;
        }
        if (categoryFilter !== "all") {
          const catLower = categoryFilter.toLowerCase();
          if (!(tx.items || []).some((it) => String(it.component_category || "").toLowerCase() === catLower)) {
            return false;
          }
        }
        const dateStr = String(tx.created_at || "").slice(0, 10);
        if (fromDate && (!dateStr || dateStr < fromDate)) return false;
        if (toDate && (!dateStr || dateStr > toDate)) return false;
        if (q) {
          const hay = [
            tx.entry_code,
            tx.reference,
            tx.supplier_name,
            tx.purchase_reference,
            tx.invoice_number,
            tx.import_filename,
            tx.import_job_id,
            tx.entered_by_name,
            ...(tx.items || []).flatMap((it) => [it.component_name, it.component_code, it.component_category, it.hsn_code]),
          ]
            .map((v) => String(v || "").toLowerCase())
            .join(" ");
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      const nextTotal = filtered.length;
      const nextTotalPages = Math.max(1, Math.ceil(nextTotal / pageSize));
      const safePage = Math.min(page, nextTotalPages);
      const slice = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);
      entriesCountRef.current = slice.length;
      setEntries(slice);
      setTotalItems(nextTotal);
      setTotalPages(nextTotalPages);
    },
    [page, searchQuery, entryTypeFilter, categoryFilter, fromDate, toDate],
  );

  const fetchEntries = useCallback(async (isBackground = false) => {
    const seq = ++fetchSeqRef.current;
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;

    if (!isBackground) {
      setLoading(true);
      if (entriesCountRef.current > 0) {
        setRefreshing(true);
      }
    }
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

      const res = await apiRequest(`/api/stock-entries?${qs.toString()}`, {
        signal: controller.signal,
      });
      if (seq !== fetchSeqRef.current) return;
      const nextItems = Array.isArray(res?.items) ? res.items : [];
      entriesCountRef.current = nextItems.length;
      setEntries(nextItems);
      setTotalPages(Math.max(1, Number(res?.total_pages ?? 1)));
      setTotalItems(Number(res?.total ?? nextItems.length));
    } catch (err: any) {
      if (err?.name === "AbortError" || seq !== fetchSeqRef.current) return;
      setError(err?.message || "Failed to load stock entry history.");
      if (entriesCountRef.current === 0) {
        setEntries([]);
      }
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [page, searchQuery, entryTypeFilter, categoryFilter, fromDate, toDate]);

  useEffect(() => {
    if (isFullyCached) {
      applyLocalFilterAndPaginate(cachedAllItems);
      setLoading(false);
      return;
    }
    // Avoid duplicate /api/stock-entries calls while login-time syncWithD1 is already fetching it
    if (mockEngine.getSyncState().isSyncing) {
      setLoading(true);
      return;
    }
    const isUnfilteredFirstPage =
      page === 1 &&
      !searchQuery.trim() &&
      entryTypeFilter === "all" &&
      categoryFilter === "all" &&
      !fromDate &&
      !toDate;
    fetchEntries(isUnfilteredFirstPage && entriesCountRef.current > 0);
    return () => {
      abortRef.current?.abort();
    };
  }, [isFullyCached, cachedAllItems, applyLocalFilterAndPaginate, fetchEntries, page, searchQuery, entryTypeFilter, categoryFilter, fromDate, toDate]);

  useEffect(() => {
    return mockEngine.subscribe(() => {
      const syncState = mockEngine.getSyncState();
      setIsEngineSyncing(syncState.isSyncing);
      const latest = mockEngine.getStockEntriesPreview();
      if (latest?.fullyLoaded && Array.isArray(latest.items)) {
        setCachedAllItems(latest.items as StockEntryTransaction[]);
        setIsFullyCached(true);
        setLoading(false);
        setRefreshing(false);
      } else if (!syncState.isSyncing) {
        void fetchEntries(entriesCountRef.current > 0);
      }
    });
  }, [fetchEntries]);

  useEffect(() => {
    setPage(1);
  }, [searchQuery, entryTypeFilter, categoryFilter, fromDate, toDate]);

  const handleOpenDetails = async (entry: StockEntryTransaction) => {
    setSelectedEntry(entry);
    setDetailLoading(true);
    try {
      const fresh = await apiRequest(`/api/stock-entries/${encodeURIComponent(entry.id)}`);
      if (fresh && fresh.id) {
        setSelectedEntry(fresh as StockEntryTransaction);
      }
    } catch {
      // Keep row snapshot if single-transaction refresh fails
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

  const hasActiveFilters = Boolean(
    searchQuery || entryTypeFilter !== "all" || categoryFilter !== "all" || fromDate || toDate,
  );

  return (
    <div className="space-y-6 min-w-0">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-[#111827] tracking-tight flex items-center gap-2.5">
            <History className="w-6 h-6 text-[#1D4ED8] shrink-0" aria-hidden="true" />
            <span>History – Stock Entry</span>
          </h1>
          <p className="text-xs text-gray-700 mt-1">
            Transaction-level audit trail for stock purchases, manual inventory entries, and CSV/Excel imports.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setError(null);
            if (isFullyCached) {
              setLoading(true);
              setRefreshing(true);
              void mockEngine.syncWithD1(true).finally(() => {
                setLoading(false);
                setRefreshing(false);
              });
            } else {
              void fetchEntries(false);
            }
          }}
          disabled={loading || refreshing}
          className="px-4 py-2 rounded-xl bg-white hover:bg-slate-50 border border-[#E5E7EB] text-xs font-semibold text-[#111827] flex items-center gap-2 self-start sm:self-auto shrink-0 transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading || refreshing ? "animate-spin" : ""}`} />
          <span>{loading || refreshing ? "Refreshing..." : "Refresh"}</span>
        </button>
      </div>

      {/* Filters */}
      <div className="p-4 rounded-xl bg-white border border-[#111827]/8 shadow-card space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3">
          <div className="relative sm:col-span-2 lg:col-span-4 min-w-0">
            <Search className="w-4 h-4 text-gray-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search entry ID, component, code, supplier, reference, or user..."
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-[#E5E7EB] text-xs text-[#111827] focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>

          <div className="relative lg:col-span-2 min-w-0">
            <Filter className="w-3.5 h-3.5 text-gray-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <select
              value={entryTypeFilter}
              onChange={(e) => setEntryTypeFilter(e.target.value)}
              aria-label="Filter by entry type"
              className="w-full pl-8 pr-3 py-2 rounded-xl border border-[#E5E7EB] text-xs text-[#111827] bg-white focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="all">All Entry Types</option>
              <option value="purchase">Purchase</option>
              <option value="manual">Manual Entry</option>
            </select>
          </div>

          <div className="lg:col-span-2 min-w-0">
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

          <div className="sm:col-span-2 lg:col-span-4 grid grid-cols-1 sm:grid-cols-2 gap-2 min-w-0">
            <div className="relative min-w-0">
              <Calendar className="w-3.5 h-3.5 text-gray-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                aria-label="From date"
                title="From date"
                className="w-full min-w-0 pl-8 pr-2 py-2 rounded-xl border border-[#E5E7EB] text-xs text-[#111827] focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
            <div className="relative min-w-0">
              <Calendar className="w-3.5 h-3.5 text-gray-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                aria-label="To date"
                title="To date"
                className="w-full min-w-0 pl-8 pr-2 py-2 rounded-xl border border-[#E5E7EB] text-xs text-[#111827] focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
          </div>
        </div>

        {hasActiveFilters && (
          <div className="flex items-center justify-between pt-1">
            <p className="text-[11px] text-gray-600">
              Showing {totalItems} matching {totalItems === 1 ? "transaction" : "transactions"}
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

      {/* Grouped Transaction Table */}
      <div className="rounded-xl bg-white border border-[#111827]/8 shadow-card overflow-hidden">
        {(loading || refreshing || (!isFullyCached && isEngineSyncing)) && (
          <div className="px-4 py-2 bg-[#F8FAFC] border-b border-[#E5E7EB] flex items-center gap-2 text-[11px] font-medium text-[#1D4ED8]">
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>Loading stock entry records...</span>
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F9FAFB] text-[10px] font-bold uppercase tracking-wider text-gray-700">
                <th className="py-3.5 px-4">Entry ID</th>
                <th className="py-3.5 px-4">Entry Type</th>
                <th className="py-3.5 px-4">Reference</th>
                <th className="py-3.5 px-4 text-right">Total Components</th>
                <th className="py-3.5 px-4 text-right">Total Quantity</th>
                <th className="py-3.5 px-4">Entered By</th>
                <th className="py-3.5 px-4">Entry Date</th>
                <th className="py-3.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB] text-xs">
              {loading || refreshing || (!isFullyCached && isEngineSyncing && entries.length === 0) ? (
                Array.from({ length: 6 }).map((_, idx) => (
                  <tr key={`skeleton-${idx}`} className="animate-pulse" aria-hidden="true">
                    <td className="py-3.5 px-4">
                      <div className="h-4 w-24 rounded bg-slate-200" />
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="h-5 w-20 rounded-full bg-slate-200" />
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="h-4 w-28 rounded bg-slate-200" />
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="h-4 w-8 rounded bg-slate-200 ml-auto" />
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="h-4 w-12 rounded bg-slate-200 ml-auto" />
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="h-4 w-24 rounded bg-slate-200" />
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="h-4 w-32 rounded bg-slate-200" />
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="h-7 w-7 rounded-xl bg-slate-200 ml-auto" />
                    </td>
                  </tr>
                ))
              ) : error && entries.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center space-y-2">
                    <p className="text-rose-700 font-semibold">{error}</p>
                    <button
                      type="button"
                      onClick={() => fetchEntries(false)}
                      className="px-4 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 text-xs font-semibold transition-colors"
                    >
                      Retry
                    </button>
                  </td>
                </tr>
              ) : entries.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-gray-600 space-y-2">
                    {hasActiveFilters ? (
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
                      <p>No stock entry records found</p>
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
                        {entry.entry_code}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${meta.badgeClass}`}
                        >
                          <TypeIcon className="w-3 h-3" />
                          <span>{meta.label}</span>
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-gray-700 whitespace-nowrap">
                        {entry.reference || "—"}
                      </td>
                      <td className="py-3.5 px-4 text-right font-bold text-[#111827] whitespace-nowrap">
                        {entry.total_components}
                      </td>
                      <td className="py-3.5 px-4 text-right font-bold text-emerald-800 whitespace-nowrap">
                        +{entry.total_quantity}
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
                          aria-label={`View details for ${entry.entry_code}`}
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
          itemLabel="transactions"
        />
      </div>

      {/* Transaction Details Modal */}
      {selectedEntry && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm"
          onClick={() => setSelectedEntry(null)}
        >
          <div
            className="relative w-full max-w-4xl rounded-2xl bg-white border border-[#111827]/10 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E5E7EB]">
              <div className="flex items-center gap-3 min-w-0">
                <h2 className="text-lg font-bold text-[#111827] truncate">
                  Stock Entry {selectedEntry.entry_code}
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

            <div className="p-6 overflow-y-auto space-y-6 text-xs">
              {detailLoading && (
                <p className="text-xs text-gray-500">Refreshing transaction details...</p>
              )}

              {/* Organized Details by Entry Type */}
              {selectedEntry.entry_type === "purchase" && (
                <div>
                  <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#0B1F4A] mb-3">
                    Purchase Entry Details
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Entry ID</p>
                      <p className="font-mono font-bold text-[#111827] mt-1">{selectedEntry.entry_code}</p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Purchase Order Number</p>
                      <p className="font-mono font-bold text-[#0B1F4A] mt-1">{selectedEntry.purchase_reference || selectedEntry.reference || "—"}</p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Supplier Name</p>
                      <p className="font-semibold text-[#111827] mt-1">{selectedEntry.supplier_name || "—"}</p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Invoice Number / Ref</p>
                      <p className="font-mono font-semibold text-[#111827] mt-1">{selectedEntry.invoice_number || "—"}</p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Purchase Date</p>
                      <p className="font-mono font-semibold text-[#111827] mt-1">
                        {selectedEntry.purchase_date ? new Date(selectedEntry.purchase_date).toLocaleDateString() : "—"}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Entered By</p>
                      <p className="font-semibold text-[#111827] mt-1">
                        {selectedEntry.entered_by_name || selectedEntry.entered_by}
                        {selectedEntry.entered_by_role ? ` (${selectedEntry.entered_by_role})` : ""}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Entry Date &amp; Time</p>
                      <p className="font-mono text-[#111827] mt-1">
                        {selectedEntry.created_at ? new Date(selectedEntry.created_at).toLocaleString() : "—"}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Total Components / Qty</p>
                      <p className="font-mono font-bold text-[#111827] mt-1">
                        {selectedEntry.items?.length || selectedEntry.total_components} items (+{selectedEntry.total_quantity} units)
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#EFF6FF] border border-blue-200">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#1D4ED8]">Total Purchase Amount</p>
                      <p className="font-mono font-bold text-[#0B1F4A] text-sm mt-1">
                        ₹{Number(selectedEntry.total_amount || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {selectedEntry.entry_type === "manual" && (
                <div>
                  <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#0B1F4A] mb-3">
                    Manual Entry Details
                  </h3>
                  {(() => {
                    const m = selectedEntry.items?.[0];
                    return (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Entry ID</p>
                          <p className="font-mono font-bold text-[#111827] mt-1">{selectedEntry.entry_code}</p>
                        </div>
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Component Name</p>
                          <p className="font-semibold text-[#111827] mt-1">{m?.component_name || "—"}</p>
                        </div>
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Component Code / SKU</p>
                          <p className="font-mono font-semibold text-[#111827] mt-1">{m?.component_code || selectedEntry.reference || "—"}</p>
                        </div>
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Category / HSN</p>
                          <p className="font-medium text-[#111827] mt-1">
                            {m?.component_category || "—"} · HSN: <span className="font-mono">{m?.hsn_code || "—"}</span>
                          </p>
                        </div>
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Quantity Added</p>
                          <p className="font-mono font-bold text-emerald-700 mt-1">
                            +{m?.quantity_entered ?? selectedEntry.total_quantity} {m?.unit || "pcs"}
                          </p>
                        </div>
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Unit Cost</p>
                          <p className="font-mono font-semibold text-[#111827] mt-1">
                            {m?.unit_cost !== null && m?.unit_cost !== undefined ? `₹${Number(m.unit_cost).toFixed(2)}` : "—"}
                          </p>
                        </div>
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Cabinet / Shelf / Location</p>
                          <p className="text-[#111827] mt-1">
                            {[m?.cabinet, m?.shelf].filter(Boolean).join(" / ") || m?.location || "—"}
                          </p>
                        </div>
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Entered By</p>
                          <p className="font-semibold text-[#111827] mt-1">{selectedEntry.entered_by_name || selectedEntry.entered_by}</p>
                        </div>
                        <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Entry Date &amp; Time</p>
                          <p className="font-mono text-[#111827] mt-1">
                            {selectedEntry.created_at ? new Date(selectedEntry.created_at).toLocaleString() : "—"}
                          </p>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}

              {selectedEntry.entry_type === "import" && (
                <div>
                  <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#0B1F4A] mb-3">
                    CSV / Excel Import Details
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Import Ref / Job ID</p>
                      <p className="font-mono font-bold text-[#111827] mt-1 break-all">{selectedEntry.import_job_id || selectedEntry.entry_code}</p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Original Filename</p>
                      <p className="font-mono font-semibold text-[#111827] mt-1 break-all">{selectedEntry.import_filename || selectedEntry.reference || "—"}</p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Import Date &amp; Time</p>
                      <p className="font-mono text-[#111827] mt-1">
                        {selectedEntry.created_at ? new Date(selectedEntry.created_at).toLocaleString() : "—"}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Imported By</p>
                      <p className="font-semibold text-[#111827] mt-1">{selectedEntry.entered_by_name || selectedEntry.entered_by}</p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB]">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Row Breakdown (Total / New / Upd / Skip)</p>
                      <p className="font-mono font-semibold text-[#111827] mt-1">
                        {selectedEntry.total_rows ?? selectedEntry.total_components} /{" "}
                        <span className="text-emerald-700">{selectedEntry.imported_count ?? 0}</span> /{" "}
                        <span className="text-blue-700">{selectedEntry.updated_count ?? 0}</span> /{" "}
                        <span className="text-gray-500">{selectedEntry.skipped_count ?? 0}</span>
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-800">Total Stock Added</p>
                      <p className="font-mono font-bold text-emerald-900 mt-1">+{selectedEntry.total_quantity} units</p>
                    </div>
                  </div>
                </div>
              )}

              {/* Component Details Table */}
              <div>
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-gray-500 mb-3">
                  Component Details ({selectedEntry.items?.length || selectedEntry.total_components})
                </h3>
                {selectedEntry.legacy_details_unavailable || (selectedEntry.items || []).length === 0 ? (
                  <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                    Details not available in historical records.
                  </div>
                ) : (
                  <div className="rounded-xl border border-[#E5E7EB] overflow-x-auto max-h-[320px] overflow-y-auto">
                    <table className="min-w-[820px] w-full text-left border-collapse">
                      <thead className="sticky top-0 z-10 bg-[#F9FAFB]">
                        <tr className="border-b border-[#E5E7EB] text-[10px] font-bold uppercase tracking-wider text-gray-700">
                          <th className="py-2.5 px-3">Component Name</th>
                          <th className="py-2.5 px-3">Code / SKU</th>
                          <th className="py-2.5 px-3">Category</th>
                          <th className="py-2.5 px-3">HSN</th>
                          <th className="py-2.5 px-3 text-right">Qty</th>
                          <th className="py-2.5 px-3">Unit</th>
                          <th className="py-2.5 px-3 text-right">Unit Price</th>
                          <th className="py-2.5 px-3 text-right">Total Price</th>
                          <th className="py-2.5 px-3 text-right">Prev Stock</th>
                          <th className="py-2.5 px-3 text-right">Updated Stock</th>
                          <th className="py-2.5 px-3">Storage</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E5E7EB] text-xs bg-white">
                        {(selectedEntry.items || []).map((item) => (
                          <tr key={item.id} className="hover:bg-slate-50/70">
                            <td className="py-2.5 px-3">
                              <div className="flex items-center gap-2">
                                {hasValidImageUrl(item.component_image_url) ? (
                                  <img
                                    src={item.component_image_url}
                                    alt={item.component_name}
                                    className="w-7 h-7 rounded-lg object-cover border border-[#E5E7EB] shrink-0"
                                  />
                                ) : (
                                  <div className="w-7 h-7 rounded-lg bg-[#F6F7F9] border border-[#E5E7EB] flex items-center justify-center text-[9px] font-bold text-[#0B1F4A] shrink-0">
                                    {(item.component_name || "C").slice(0, 2).toUpperCase()}
                                  </div>
                                )}
                                <div>
                                  <p className="font-semibold text-[#111827]">{item.component_name}</p>
                                  {selectedEntry.entry_type === "import" && item.item_status && (
                                    <span
                                      className={`inline-block mt-0.5 px-1.5 py-0.2 rounded text-[9px] font-bold uppercase ${
                                        item.item_status === "created"
                                          ? "bg-emerald-50 text-emerald-700"
                                          : "bg-blue-50 text-blue-700"
                                      }`}
                                    >
                                      {item.item_status}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-gray-700 whitespace-nowrap">{item.component_code || "—"}</td>
                            <td className="py-2.5 px-3 text-gray-700">{item.component_category || "—"}</td>
                            <td className="py-2.5 px-3 font-mono text-gray-600">{item.hsn_code || "—"}</td>
                            <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-800 whitespace-nowrap">+{item.quantity_entered}</td>
                            <td className="py-2.5 px-3 text-gray-600">{item.unit || "pcs"}</td>
                            <td className="py-2.5 px-3 text-right font-mono text-gray-800 whitespace-nowrap">
                              {item.unit_cost !== null && item.unit_cost !== undefined ? `₹${Number(item.unit_cost).toFixed(2)}` : "—"}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-semibold text-[#111827] whitespace-nowrap">
                              {item.total_cost !== null && item.total_cost !== undefined ? `₹${Number(item.total_cost).toFixed(2)}` : "—"}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono text-gray-700 whitespace-nowrap">{item.previous_stock}</td>
                            <td className="py-2.5 px-3 text-right font-mono font-bold text-[#111827] whitespace-nowrap">{item.updated_stock}</td>
                            <td className="py-2.5 px-3 text-gray-700">
                              {item.location || [item.cabinet, item.shelf].filter(Boolean).join(", ") || "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Summary Footer */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="p-3 rounded-xl bg-slate-50 border border-[#E5E7EB]">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                    Total Components
                  </p>
                  <p className="text-base font-bold font-mono text-[#111827] mt-0.5">
                    {selectedEntry.items?.length || selectedEntry.total_components}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-800">
                    Total Quantity Added
                  </p>
                  <p className="text-base font-bold font-mono text-emerald-900 mt-0.5">
                    +{selectedEntry.total_quantity}
                  </p>
                </div>
                {selectedEntry.total_amount > 0 && (
                  <div className="p-3 rounded-xl bg-blue-50/70 border border-blue-200">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-blue-800">
                      Total Amount
                    </p>
                    <p className="text-base font-bold font-mono text-blue-900 mt-0.5">
                      ₹{selectedEntry.total_amount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                    </p>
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
