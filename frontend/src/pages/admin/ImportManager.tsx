import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { ComponentImport } from '../../components/import/ComponentImport';
import { PurchaseBillImport } from '../../components/import/PurchaseBillImport';
import { FileSpreadsheet, ScanText, History, RefreshCw, Eye, X, Search, Pencil, Trash2, Archive, AlertTriangle, ChevronLeft, ChevronRight, ArrowLeft } from 'lucide-react';
import { apiRequest } from '../../utils/api';
import { mockEngine } from '../../services/mockEngine';
import { useEscapeKey } from '../../hooks/useEscapeKey';
import { useRealtimeSubscription } from '../../hooks/useRealtimeSubscription';
import { toast } from 'sonner';

interface ImportHistoryEntry {
  id: string;
  action: string;
  import_type: string;
  import_type_label?: string;
  filename?: string;
  batch_ref?: string;
  actor_name?: string;
  po_number?: string;
  invoice_number?: string;
  supplier_name?: string;
  distinct_components?: number;
  total_uploaded_rows?: number;
  total_quantity?: number;
  imported?: number;
  updated?: number;
  skipped?: number;
  failed_rows?: number;
  items_count?: number;
  new_components?: number;
  updated_components?: number;
  stockUnitsAdded?: number;
  status?: string;
  created_at: string;
  prefetched_items?: ImportBatchChildItem[];
  legacy_items_unavailable?: boolean;
}

interface ImportBatchChildItem {
  id: string;
  row_number: number;
  component_id?: string | null;
  component_name: string;
  category?: string;
  description?: string;
  hsn_code?: string;
  quantity_added: number;
  unit?: string;
  unit_cost?: number | null;
  total_cost?: number | null;
  location?: string;
  image_url?: string | null;
  supplier_name?: string;
  previous_stock?: number;
  new_stock?: number;
  source_ref?: string;
  action_type?: string;
  status?: string;
}

export const ImportManager: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialParam = searchParams.get('tab');
  const initialTab: 'ocr' | 'csv' | 'history' =
    initialParam === 'csv' ? 'csv' : initialParam === 'history' ? 'history' : 'ocr';
  const [activeTab, setActiveTab] = useState<'ocr' | 'csv' | 'history'>(initialTab);
  const cachedHist = mockEngine.getImportHistoryCache();
  const [historyItems, setHistoryItems] = useState<ImportHistoryEntry[]>(
    Array.isArray(cachedHist?.items) ? cachedHist.items : [],
  );
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const historyAbortRef = React.useRef<AbortController | null>(null);
  const [historySearch, setHistorySearch] = useState('');
  const [historyTypeFilter, setHistoryTypeFilter] = useState('all');
  const [historyStatusFilter, setHistoryStatusFilter] = useState('all');
  const [historySort, setHistorySort] = useState('date_desc');
  const [historyPage, setHistoryPage] = useState(1);
  const [historyTotalPages, setHistoryTotalPages] = useState(Math.max(1, Number(cachedHist?.total_pages ?? 1)));
  const [historyTotal, setHistoryTotal] = useState(Number(cachedHist?.total ?? (Array.isArray(cachedHist?.items) ? cachedHist.items.length : 0)));

  const [selectedBatch, setSelectedBatch] = useState<{
    batch: ImportHistoryEntry;
    items: ImportBatchChildItem[];
    legacy_items_unavailable?: boolean;
  } | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [batchSearch, setBatchSearch] = useState('');
  const batchDetailsCacheRef = React.useRef<
    Map<string, { batch: ImportHistoryEntry; items: ImportBatchChildItem[]; legacy_items_unavailable: boolean }>
  >(new Map());
  const selectedBatchIdRef = React.useRef<string | null>(null);
  selectedBatchIdRef.current = selectedBatch?.batch?.id ?? null;
  const batchRevalidateAbortRef = React.useRef<AbortController | null>(null);
  const lastViewTriggerRef = React.useRef<HTMLElement | null>(null);

  // Seed cache from login-preloaded import history on mount
  React.useEffect(() => {
    const preloaded = mockEngine.getImportHistoryCache();
    if (Array.isArray(preloaded?.items)) {
      for (const entry of preloaded.items as ImportHistoryEntry[]) {
        if (entry?.id && Array.isArray(entry.prefetched_items)) {
          batchDetailsCacheRef.current.set(entry.id, {
            batch: entry,
            items: entry.prefetched_items,
            legacy_items_unavailable: Boolean(entry.legacy_items_unavailable),
          });
        }
      }
    }
  }, []);

  // Edit imported item modal state
  const [editingItem, setEditingItem] = useState<ImportBatchChildItem | null>(null);
  const [editForm, setEditForm] = useState({
    component_name: '',
    category: '',
    description: '',
    hsn_code: '',
    quantity_added: 1,
    unit: 'pcs',
    unit_cost: '',
    location: '',
  });
  const [editSaving, setEditSaving] = useState(false);

  // Safe Delete / Archive / Permanent Delete confirmation modal state
  const [deleteTarget, setDeleteTarget] = useState<{
    mode: 'batch' | 'item' | 'permanent';
    batch: ImportHistoryEntry;
    item?: ImportBatchChildItem;
    affectedCount: number;
    stockToReverse: number;
  } | null>(null);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [deleteBlockers, setDeleteBlockers] = useState<Array<{ component_name: string; reason: string }> | null>(null);
  const [deleteErrorMsg, setDeleteErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const tabParam = searchParams.get('tab');
    if (tabParam === 'csv' || tabParam === 'ocr' || tabParam === 'history') {
      setActiveTab(tabParam);
    }
  }, [searchParams]);

  const loadHistory = useCallback(async (silent = false) => {
    historyAbortRef.current?.abort();
    const controller = new AbortController();
    historyAbortRef.current = controller;
    if (!silent) {
      setHistoryLoading(true);
    }
    setHistoryError(null);
    try {
      const qs = new URLSearchParams({
        search: historySearch,
        type: historyTypeFilter,
        status: historyStatusFilter,
        sort: historySort,
        page: String(historyPage),
        limit: '15',
      });
      const res = await apiRequest(`/api/imports/history?${qs.toString()}`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const list: ImportHistoryEntry[] = Array.isArray(res?.items) ? res.items : [];
      for (const entry of list) {
        if (entry?.id && Array.isArray(entry.prefetched_items)) {
          batchDetailsCacheRef.current.set(entry.id, {
            batch: entry,
            items: entry.prefetched_items,
            legacy_items_unavailable: Boolean(entry.legacy_items_unavailable),
          });
        }
      }
      setHistoryItems(list);
      setHistoryTotal(Number(res?.total ?? list.length));
      setHistoryTotalPages(Math.max(1, Number(res?.total_pages ?? 1)));
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      if (!silent) {
        setHistoryError(err?.message || 'Failed to load import history from database.');
      }
    } finally {
      if (!controller.signal.aborted && !silent) {
        setHistoryLoading(false);
      }
    }
  }, [historySearch, historyTypeFilter, historyStatusFilter, historySort, historyPage]);

  const closeBatchModal = useCallback(() => {
    batchRevalidateAbortRef.current?.abort();
    setSelectedBatch(null);
    setBatchError(null);
    const triggerEl = lastViewTriggerRef.current;
    lastViewTriggerRef.current = null;
    if (triggerEl && typeof triggerEl.focus === 'function') {
      requestAnimationFrame(() => triggerEl.focus());
    }
  }, []);

  const handleViewBatch = async (entry: ImportHistoryEntry, triggerEl?: HTMLElement | null) => {
    if (triggerEl) {
      lastViewTriggerRef.current = triggerEl;
    } else if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      lastViewTriggerRef.current = document.activeElement;
    }
    batchRevalidateAbortRef.current?.abort();
    const controller = new AbortController();
    batchRevalidateAbortRef.current = controller;
    setBatchError(null);
    setBatchSearch('');

    const cached = batchDetailsCacheRef.current.get(entry.id);
    const initialItems = cached?.items ?? (Array.isArray(entry.prefetched_items) ? entry.prefetched_items : []);
    const initialLegacy = cached?.legacy_items_unavailable ?? Boolean(entry.legacy_items_unavailable);
    setSelectedBatch({
      batch: { ...(cached?.batch || {}), ...entry },
      items: initialItems,
      legacy_items_unavailable: initialLegacy,
    });

    // Silently revalidate in the background without showing a loading screen or interrupting scroll
    try {
      const res = await apiRequest(`/api/imports/history/${encodeURIComponent(entry.id)}`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const freshBatch = { ...entry, ...(res?.batch || {}) };
      const freshItems = Array.isArray(res?.items) ? res.items : [];
      const freshLegacy = Boolean(res?.legacy_items_unavailable);
      batchDetailsCacheRef.current.set(entry.id, {
        batch: freshBatch,
        items: freshItems,
        legacy_items_unavailable: freshLegacy,
      });
      if (selectedBatchIdRef.current === entry.id) {
        setSelectedBatch({
          batch: freshBatch,
          items: freshItems,
          legacy_items_unavailable: freshLegacy,
        });
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      if (initialItems.length === 0 && !initialLegacy && selectedBatchIdRef.current === entry.id) {
        setBatchError(err?.message || 'Failed to load batch details');
      }
    }
  };

  // Register Escape handlers in outermost-to-topmost order (LIFO stack closes topmost first)
  useEscapeKey(closeBatchModal, !!selectedBatch);
  useEscapeKey(() => {
    if (!editSaving) setEditingItem(null);
  }, !!editingItem);
  useEscapeKey(() => {
    if (!deleteSubmitting) setDeleteTarget(null);
  }, !!deleteTarget);

  useEffect(() => {
    if (!selectedBatch) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [!!selectedBatch]);

  useEffect(() => {
    return () => {
      batchRevalidateAbortRef.current?.abort();
    };
  }, []);

  const openEditItem = (it: ImportBatchChildItem) => {
    setEditingItem(it);
    setEditForm({
      component_name: it.component_name || '',
      category: it.category || 'General',
      description: it.description || '',
      hsn_code: it.hsn_code || '',
      quantity_added: Number(it.quantity_added || 1),
      unit: it.unit || 'pcs',
      unit_cost: it.unit_cost !== null && it.unit_cost !== undefined ? String(it.unit_cost) : '',
      location: it.location || '',
    });
  };

  const handleSaveEditItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBatch || !editingItem || editSaving) return;
    setEditSaving(true);
    try {
      await apiRequest(
        `/api/imports/history/${encodeURIComponent(selectedBatch.batch.id)}/items/${encodeURIComponent(editingItem.id)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            component_name: editForm.component_name,
            category: editForm.category,
            description: editForm.description,
            hsn_code: editForm.hsn_code,
            quantity_added: Number(editForm.quantity_added),
            unit: editForm.unit,
            unit_cost: editForm.unit_cost.trim() === '' ? null : Number(editForm.unit_cost),
            location: editForm.location,
          }),
        },
      );
      toast.success('Imported component updated and synchronized.');
      batchDetailsCacheRef.current.delete(selectedBatch.batch.id);
      setEditingItem(null);
      await handleViewBatch(selectedBatch.batch);
      await loadHistory();
      void mockEngine.syncWithD1(true).catch(() => {});
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update imported item');
    } finally {
      setEditSaving(false);
    }
  };

  const openDeletePrompt = (mode: 'batch' | 'item' | 'permanent', batch: ImportHistoryEntry, item?: ImportBatchChildItem) => {
    setDeleteBlockers(null);
    setDeleteErrorMsg(null);
    const affectedCount =
      mode === 'item'
        ? 1
        : Number(batch.distinct_components ?? ((batch.imported ?? 0) + (batch.updated ?? 0) || 1));
    const stockToReverse =
      mode === 'item'
        ? Number(item?.quantity_added ?? 0)
        : mode === 'permanent'
          ? 0
          : Number(batch.total_quantity ?? batch.stockUnitsAdded ?? 0);
    setDeleteTarget({ mode, batch, item, affectedCount, stockToReverse });
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleteSubmitting) return;
    setDeleteSubmitting(true);
    setDeleteBlockers(null);
    setDeleteErrorMsg(null);
    try {
      const url =
        deleteTarget.mode === 'permanent'
          ? `/api/imports/history/${encodeURIComponent(deleteTarget.batch.id)}?permanent=true`
          : deleteTarget.mode === 'item' && deleteTarget.item
            ? `/api/imports/history/${encodeURIComponent(deleteTarget.batch.id)}/items/${encodeURIComponent(deleteTarget.item.id)}`
            : `/api/imports/history/${encodeURIComponent(deleteTarget.batch.id)}`;
      const res = await apiRequest(url, { method: 'DELETE', timeout: 60000 });
      toast.success(
        deleteTarget.mode === 'permanent'
          ? 'Import record permanently deleted.'
          : res?.already_deleted
            ? 'Already deleted previously.'
            : `Deleted safely (${res?.stock_reversed ?? deleteTarget.stockToReverse} stock units reversed).`,
      );
      const wasBatchOrPermanent = deleteTarget.mode === 'batch' || deleteTarget.mode === 'permanent';
      batchDetailsCacheRef.current.delete(deleteTarget.batch.id);
      setDeleteTarget(null);
      if (wasBatchOrPermanent) {
        closeBatchModal();
      } else if (selectedBatch) {
        await handleViewBatch(selectedBatch.batch);
      }
      await loadHistory();
      void mockEngine.syncWithD1(true).catch(() => {});
    } catch (err: any) {
      if (err?.status === 409 && Array.isArray(err?.data?.blockers)) {
        setDeleteBlockers(err.data.blockers);
        setDeleteErrorMsg(err?.data?.detail || err?.message);
      } else {
        setDeleteErrorMsg(err?.message || 'Delete failed');
      }
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const handleArchiveBatch = async (batch: ImportHistoryEntry) => {
    setDeleteSubmitting(true);
    try {
      await apiRequest(`/api/imports/history/${encodeURIComponent(batch.id)}/archive`, { method: 'POST' });
      toast.success('Import batch archived without altering dependent history.');
      batchDetailsCacheRef.current.delete(batch.id);
      setDeleteTarget(null);
      closeBatchModal();
      await loadHistory();
      void mockEngine.syncWithD1(true).catch(() => {});
    } catch (err: any) {
      toast.error(err?.message || 'Failed to archive batch');
    } finally {
      setDeleteSubmitting(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'history') {
      void loadHistory(false);
    }
    return () => {
      historyAbortRef.current?.abort();
    };
  }, [activeTab, loadHistory]);

  useRealtimeSubscription(['imports'], () => {
    if (activeTab === 'history') {
      void loadHistory(true);
    }
  });

  const handleTabChange = (tab: 'ocr' | 'csv' | 'history') => {
    setActiveTab(tab);
    setSearchParams({ tab });
  };

  return (
    <div className="flex flex-col min-h-full bg-[#F8FAFC]">
      {/* Unslop Landing Header & Workflow Switcher */}
      <div className="bg-white border-b border-[#E5E7EB] px-4 sm:px-8 py-5">
        <div className="max-w-7xl mx-auto space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-semibold text-[#111827] tracking-tight">
                Data Imports
              </h1>
              <p className="text-xs text-gray-600 mt-0.5">
                Import supplier purchase bills via PDF/image OCR or bulk-update component inventory from CSV and Excel workbooks
              </p>
            </div>
            <div className="flex items-center gap-2 self-start sm:self-auto">
              <button
                type="button"
                onClick={() => navigate(user?.role === 'admin' ? '/admin/inventory' : '/faculty/inventory')}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border bg-white text-[#374151] border-[#E5E7EB] hover:bg-[#F3F4F6] transition-colors"
              >
                <ArrowLeft className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>Back to Inventory</span>
              </button>
              <button
                type="button"
                onClick={() => handleTabChange('history')}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium border transition-colors ${
                  activeTab === 'history'
                    ? 'bg-[#0B1F4A] text-white border-[#0B1F4A]'
                    : 'bg-white text-[#374151] border-[#E5E7EB] hover:bg-[#F3F4F6]'
                }`}
              >
                <History className="w-4 h-4" strokeWidth={1.5} />
                <span>Import History</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => handleTabChange('ocr')}
              className={`text-left p-4 rounded-xl border transition-colors flex items-start gap-3.5 ${
                activeTab === 'ocr'
                  ? 'bg-[#F8FAFC] border-[#0B1F4A] ring-1 ring-[#0B1F4A]'
                  : 'bg-white border-[#E5E7EB] hover:border-gray-300'
              }`}
            >
              <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                activeTab === 'ocr' ? 'bg-[#0B1F4A] text-white' : 'bg-[#F3F4F6] text-[#374151]'
              }`}>
                <ScanText className="w-4 h-4" strokeWidth={1.5} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[#111827]">
                    Smart Purchase Bill (OCR)
                  </span>
                  <span className="text-[11px] font-mono text-[#4B5565] shrink-0">
                    PDF · JPG · PNG · WEBP · TIFF
                  </span>
                </div>
                <p className="text-xs text-gray-600 mt-1 leading-relaxed">
                  Extract supplier details, invoice numbers, line items, GST, and totals side-by-side, match against catalog, and confirm stock additions.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleTabChange('csv')}
              className={`text-left p-4 rounded-xl border transition-colors flex items-start gap-3.5 ${
                activeTab === 'csv'
                  ? 'bg-[#F8FAFC] border-[#0B1F4A] ring-1 ring-[#0B1F4A]'
                  : 'bg-white border-[#E5E7EB] hover:border-gray-300'
              }`}
            >
              <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                activeTab === 'csv' ? 'bg-[#0B1F4A] text-white' : 'bg-[#F3F4F6] text-[#374151]'
              }`}>
                <FileSpreadsheet className="w-4 h-4" strokeWidth={1.5} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[#111827]">
                    Bulk Components (CSV / Excel / OCR)
                  </span>
                  <span className="text-[11px] font-mono text-[#4B5565] shrink-0">
                    CSV · XLSX · XLS · XLSM
                  </span>
                </div>
                <p className="text-xs text-gray-600 mt-1 leading-relaxed">
                  Select worksheets, map columns, preview and validate rows, merge duplicates, and commit batch stock updates.
                </p>
              </div>
            </button>
          </div>
        </div>
      </div>

      {/* Tab Content */}
      <div className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden">
        {activeTab === 'ocr' && <PurchaseBillImport />}
        {activeTab === 'csv' && <ComponentImport />}
        {activeTab === 'history' && (
          <div className="p-4 sm:p-8 max-w-7xl mx-auto space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-gray-900">Import Audit History</h2>
                <p className="text-xs text-[#4B5565]">Centralized register of CSV, Excel, PDF/OCR, and manual inventory imports.</p>
              </div>
              <button
                type="button"
                onClick={() => void loadHistory()}
                disabled={historyLoading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-gray-200 rounded-lg bg-white hover:bg-gray-50 disabled:opacity-50 self-start sm:self-auto"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${historyLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            {/* Search, Filters, Sorting */}
            <div className="bg-white p-3 rounded-xl border border-gray-200 flex flex-wrap items-center gap-2.5">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-[#4B5565] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => { setHistorySearch(e.target.value); setHistoryPage(1); }}
                  placeholder="Search ID, filename, or user..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-gray-200 bg-white"
                />
              </div>
              <select
                aria-label="Filter by import type"
                value={historyTypeFilter}
                onChange={(e) => { setHistoryTypeFilter(e.target.value); setHistoryPage(1); }}
                className="px-2.5 py-1.5 text-xs rounded-lg border border-gray-200 bg-white text-gray-700"
              >
                <option value="all">All Types</option>
                <option value="csv">CSV</option>
                <option value="excel">Excel</option>
                <option value="pdf">PDF</option>
                <option value="ocr">OCR</option>
                <option value="manual">Manual</option>
              </select>
              <select
                aria-label="Filter by status"
                value={historyStatusFilter}
                onChange={(e) => { setHistoryStatusFilter(e.target.value); setHistoryPage(1); }}
                className="px-2.5 py-1.5 text-xs rounded-lg border border-gray-200 bg-white text-gray-700"
              >
                <option value="all">All Statuses</option>
                <option value="committed">Committed</option>
                <option value="archived">Archived</option>
                <option value="deleted">Deleted</option>
              </select>
              <select
                aria-label="Sort import history"
                value={historySort}
                onChange={(e) => { setHistorySort(e.target.value); setHistoryPage(1); }}
                className="px-2.5 py-1.5 text-xs rounded-lg border border-gray-200 bg-white text-gray-700"
              >
                <option value="date_desc">Newest First</option>
                <option value="date_asc">Oldest First</option>
                <option value="name_asc">Filename A–Z</option>
                <option value="qty_desc">Quantity High–Low</option>
              </select>
            </div>

            {historyError && (
              <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3 text-xs text-red-700">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
                  <span>{historyError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void loadHistory()}
                  className="px-3 py-1 rounded-lg bg-white border border-red-300 text-red-700 hover:bg-red-100 font-medium shrink-0"
                >
                  Retry
                </button>
              </div>
            )}

            <div className="bg-white rounded-xl border border-gray-200 overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200 text-xs">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left font-semibold text-gray-600">Import ID / File</th>
                    <th className="px-3 py-3 text-left font-semibold text-gray-600">Type</th>
                    <th className="px-3 py-3 text-left font-semibold text-gray-600">Imported By &amp; Date</th>
                    <th className="px-3 py-3 text-right font-semibold text-gray-600">Uploaded</th>
                    <th className="px-3 py-3 text-right font-semibold text-gray-600">New / Upd / Skip / Fail</th>
                    <th className="px-3 py-3 text-right font-semibold text-gray-600">Stock Added</th>
                    <th className="px-3 py-3 text-left font-semibold text-gray-600">Status</th>
                    <th className="px-4 py-3 text-right font-semibold text-gray-600">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {historyLoading && historyItems.length === 0 ? (
                    Array.from({ length: 5 }).map((_, idx) => (
                      <tr key={`skel-${idx}`} className="animate-pulse">
                        <td className="px-4 py-3"><div className="h-3.5 w-36 bg-gray-200 rounded mb-1" /><div className="h-2.5 w-24 bg-gray-100 rounded" /></td>
                        <td className="px-3 py-3"><div className="h-3.5 w-12 bg-gray-200 rounded" /></td>
                        <td className="px-3 py-3"><div className="h-3.5 w-24 bg-gray-200 rounded mb-1" /><div className="h-2.5 w-28 bg-gray-100 rounded" /></td>
                        <td className="px-3 py-3 text-right"><div className="h-3.5 w-8 bg-gray-200 rounded ml-auto" /></td>
                        <td className="px-3 py-3 text-right"><div className="h-3.5 w-20 bg-gray-200 rounded ml-auto" /></td>
                        <td className="px-3 py-3 text-right"><div className="h-3.5 w-10 bg-gray-200 rounded ml-auto" /></td>
                        <td className="px-3 py-3"><div className="h-4 w-16 bg-gray-200 rounded-full" /></td>
                        <td className="px-4 py-3 text-right"><div className="h-6 w-20 bg-gray-200 rounded ml-auto" /></td>
                      </tr>
                    ))
                  ) : historyItems.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-[#4B5565]">
                        {historyError ? 'Unable to load import records.' : 'No import records match the current filters.'}
                      </td>
                    </tr>
                  ) : (
                    historyItems.map((item) => {
                      const totalUploaded = item.total_uploaded_rows ?? item.distinct_components ?? 0;
                      const impCount = item.imported ?? item.new_components ?? 0;
                      const updCount = item.updated ?? item.updated_components ?? 0;
                      const skipCount = item.skipped ?? 0;
                      const failCount = item.failed_rows ?? 0;
                      const totalQty = item.total_quantity ?? item.stockUnitsAdded ?? 0;
                      const st = (item.status || 'committed').toLowerCase();
                      return (
                        <tr key={item.id} className="hover:bg-gray-50/50">
                          <td className="px-4 py-3 text-gray-900">
                            <div className="font-medium">
                              {item.filename || item.invoice_number || item.po_number || 'Batch Import'}
                              {item.supplier_name ? ` (${item.supplier_name})` : ''}
                            </div>
                            <div className="text-[11px] font-mono text-[#4B5565]">
                              {item.batch_ref || item.id}
                            </div>
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap font-medium text-gray-700">
                            {item.import_type_label || (item.import_type === 'purchase_ocr' ? 'OCR' : 'CSV')}
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap text-gray-600">
                            <div className="font-medium text-gray-800">{item.actor_name || 'System'}</div>
                            <div className="text-[11px] text-[#4B5565]">{new Date(item.created_at).toLocaleString()}</div>
                          </td>
                          <td className="px-3 py-3 text-right font-mono text-gray-700 tabular-nums">{totalUploaded}</td>
                          <td className="px-3 py-3 text-right font-mono text-gray-700 tabular-nums whitespace-nowrap">
                            <span className="text-emerald-700">{impCount}</span> / <span>{updCount}</span> / <span className="text-[#4B5565]">{skipCount}</span> / <span className="text-red-600">{failCount}</span>
                          </td>
                          <td className="px-3 py-3 text-right font-mono font-semibold text-gray-900 tabular-nums">
                            {totalQty > 0 ? `+${totalQty}` : '—'}
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap">
                            <span className={`px-2 py-0.5 rounded-full border font-medium text-[11px] ${
                              st === 'deleted'
                                ? 'bg-red-50 text-red-700 border-red-200'
                                : st === 'archived'
                                  ? 'bg-gray-100 text-gray-700 border-gray-300'
                                  : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            }`}>
                              {st.charAt(0).toUpperCase() + st.slice(1)}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={(e) => void handleViewBatch(item, e.currentTarget)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 font-medium text-xs"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                View
                              </button>
                              {st !== 'deleted' ? (
                                <button
                                  type="button"
                                  onClick={() => openDeletePrompt('batch', item)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-700 font-medium text-xs"
                                  title="Delete or archive import batch"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  Delete
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => openDeletePrompt('permanent', item)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-red-300 bg-red-50 hover:bg-red-100 text-red-700 font-medium text-xs"
                                  title="Permanently delete import record"
                                  aria-label={`Permanently delete ${item.filename}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5 text-red-600" />
                                  Delete
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {historyTotalPages > 1 && (
              <div className="flex items-center justify-between text-xs text-gray-600 px-1">
                <span>Showing page {historyPage} of {historyTotalPages} ({historyTotal} total records)</span>
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={historyPage <= 1}
                    onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-gray-200 bg-white disabled:opacity-40"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" /> Prev
                  </button>
                  <button
                    type="button"
                    disabled={historyPage >= historyTotalPages}
                    onClick={() => setHistoryPage((p) => Math.min(historyTotalPages, p + 1))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-gray-200 bg-white disabled:opacity-40"
                  >
                    Next <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {selectedBatch && (
              <div
                className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
                role="dialog"
                aria-modal="true"
                aria-label="Import Batch Details"
                onClick={(e) => {
                  if (e.target === e.currentTarget && !editingItem && !deleteTarget && !editSaving && !deleteSubmitting) {
                    closeBatchModal();
                  }
                }}
              >
                <div className="bg-white rounded-2xl border border-gray-200 shadow-xl w-full max-w-6xl max-h-[90vh] flex flex-col overflow-hidden">
                  <div className="px-5 py-4 border-b border-gray-200 flex items-start justify-between gap-4 shrink-0">
                    <div>
                      <h3 className="text-base font-semibold text-gray-900">
                        {selectedBatch.batch.filename || selectedBatch.batch.invoice_number || 'Import Batch Details'}
                      </h3>
                      <p className="text-xs text-[#4B5565] mt-0.5">
                        {selectedBatch.batch.import_type_label || selectedBatch.batch.import_type} · Batch{' '}
                        <span className="font-mono">{selectedBatch.batch.batch_ref || selectedBatch.batch.id}</span> · Imported by{' '}
                        {selectedBatch.batch.actor_name || 'System'} on {new Date(selectedBatch.batch.created_at).toLocaleString()}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={closeBatchModal}
                      className="p-1.5 rounded-lg text-[#4B5565] hover:text-gray-700 hover:bg-gray-100"
                      aria-label="Close modal"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="px-5 py-3 bg-gray-50 border-b border-gray-200 space-y-3 shrink-0">
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
                      <div className="bg-white rounded-lg border border-gray-200 px-3 py-2">
                        <div className="text-[10px] uppercase tracking-wide text-[#4B5565]">Import ID</div>
                        <div className="font-mono font-semibold text-gray-900 truncate" title={selectedBatch.batch.batch_ref || selectedBatch.batch.id}>
                          {selectedBatch.batch.batch_ref || selectedBatch.batch.id}
                        </div>
                      </div>
                      <div className="bg-white rounded-lg border border-gray-200 px-3 py-2">
                        <div className="text-[10px] uppercase tracking-wide text-[#4B5565]">Document / File</div>
                        <div className="font-medium text-gray-900 truncate" title={selectedBatch.batch.filename || selectedBatch.batch.invoice_number || 'Not available'}>
                          {selectedBatch.batch.filename || selectedBatch.batch.invoice_number || 'Not available'}
                        </div>
                      </div>
                      <div className="bg-white rounded-lg border border-gray-200 px-3 py-2">
                        <div className="text-[10px] uppercase tracking-wide text-[#4B5565]">Type / Status</div>
                        <div className="font-medium text-gray-900">
                          {selectedBatch.batch.import_type_label || selectedBatch.batch.import_type || 'Not available'} ·{' '}
                          <span className="text-emerald-700 capitalize">{selectedBatch.batch.status || 'Committed'}</span>
                        </div>
                      </div>
                      <div className="bg-white rounded-lg border border-gray-200 px-3 py-2">
                        <div className="text-[10px] uppercase tracking-wide text-[#4B5565]">Uploaded Rows</div>
                        <div className="font-mono font-semibold text-gray-900">
                          {selectedBatch.batch.total_uploaded_rows ?? selectedBatch.batch.distinct_components ?? selectedBatch.items.length}
                        </div>
                      </div>
                      <div className="bg-white rounded-lg border border-gray-200 px-3 py-2">
                        <div className="text-[10px] uppercase tracking-wide text-[#4B5565]">New / Upd / Skip / Fail</div>
                        <div className="font-mono font-semibold text-gray-900">
                          <span className="text-emerald-700">{selectedBatch.batch.imported ?? selectedBatch.batch.new_components ?? 0}</span> /{' '}
                          <span>{selectedBatch.batch.updated ?? selectedBatch.batch.updated_components ?? 0}</span> /{' '}
                          <span className="text-[#4B5565]">{selectedBatch.batch.skipped ?? 0}</span> /{' '}
                          <span className="text-red-600">{selectedBatch.batch.failed_rows ?? 0}</span>
                        </div>
                      </div>
                      <div className="bg-white rounded-lg border border-gray-200 px-3 py-2">
                        <div className="text-[10px] uppercase tracking-wide text-[#4B5565]">Total Qty Added</div>
                        <div className="font-mono font-semibold text-emerald-700">
                          {(() => {
                            const qty = selectedBatch.batch.total_quantity ?? selectedBatch.items.reduce((s, i) => s + Number(i.quantity_added || 0), 0);
                            return qty > 0 ? `+${qty}` : '0';
                          })()}
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="text-xs text-gray-600">
                        Imported by <strong className="text-gray-900">{selectedBatch.batch.actor_name || 'System'}</strong> on{' '}
                        <strong className="text-gray-900">{new Date(selectedBatch.batch.created_at).toLocaleString()}</strong>
                        {selectedBatch.batch.supplier_name ? ` · Supplier: ${selectedBatch.batch.supplier_name}` : ''}
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 text-[#4B5565] absolute left-2.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={batchSearch}
                            onChange={(e) => setBatchSearch(e.target.value)}
                            placeholder="Search components..."
                            className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-gray-300 bg-white w-52"
                          />
                        </div>
                        {selectedBatch.batch.status !== 'deleted' ? (
                          <button
                            type="button"
                            onClick={() => openDeletePrompt('batch', selectedBatch.batch)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-700 text-xs font-medium"
                          >
                            <Trash2 className="w-3.5 h-3.5" /> Delete Batch
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openDeletePrompt('permanent', selectedBatch.batch)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-300 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-medium"
                          >
                            <Trash2 className="w-3.5 h-3.5 text-red-600" /> Permanently Delete
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex-1 overflow-auto p-5">
                    {batchError && selectedBatch.items.length === 0 ? (
                      <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">{batchError}</div>
                    ) : selectedBatch.legacy_items_unavailable ? (
                      <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">
                        This historical import predates item-level batch tracking. Summary counts are preserved above without fabricating missing row details.
                      </div>
                    ) : (
                      <div className="border border-gray-200 rounded-xl overflow-x-auto">
                        <table className="min-w-full divide-y divide-gray-200 text-xs">
                          <thead className="bg-gray-50 sticky top-0">
                            <tr className="text-gray-600 font-semibold">
                              <th className="px-3 py-2.5 text-left">Source / ID</th>
                              <th className="px-3 py-2.5 text-left">Component &amp; Description</th>
                              <th className="px-3 py-2.5 text-left">Category</th>
                              <th className="px-3 py-2.5 text-left">HSN</th>
                              <th className="px-3 py-2.5 text-right">Qty</th>
                              <th className="px-3 py-2.5 text-center">Unit</th>
                              <th className="px-3 py-2.5 text-right">Unit Price</th>
                              <th className="px-3 py-2.5 text-right">Total Price</th>
                              <th className="px-3 py-2.5 text-left">Location</th>
                              <th className="px-3 py-2.5 text-left">Supplier</th>
                              <th className="px-3 py-2.5 text-left">Image</th>
                              <th className="px-3 py-2.5 text-left">Type / Status</th>
                              <th className="px-3 py-2.5 text-right">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-100 bg-white">
                            {selectedBatch.items
                              .filter((it) => {
                                if (!batchSearch.trim()) return true;
                                const q = batchSearch.toLowerCase();
                                return (
                                  it.component_name.toLowerCase().includes(q) ||
                                  (it.component_id || '').toLowerCase().includes(q) ||
                                  (it.category || '').toLowerCase().includes(q) ||
                                  (it.description || '').toLowerCase().includes(q) ||
                                  (it.hsn_code || '').toLowerCase().includes(q) ||
                                  (it.source_ref || '').toLowerCase().includes(q)
                                );
                              })
                              .map((it) => {
                                const isDeleted = it.status === 'deleted';
                                const canMutateItem = selectedBatch.batch.import_type === 'components' && !isDeleted;
                                const supplierText = it.supplier_name || selectedBatch.batch.supplier_name || 'Not available';
                                return (
                                  <tr key={it.id} className={`hover:bg-gray-50/70 ${isDeleted ? 'opacity-50' : ''}`}>
                                    <td className="px-3 py-2 font-mono text-[#4B5565] whitespace-nowrap">
                                      <div>{it.source_ref || `Row #${it.row_number}`}</div>
                                      <div className="text-[10px] text-[#4B5565]">{it.component_id || 'Not available'}</div>
                                    </td>
                                    <td className="px-3 py-2">
                                      <div className="font-medium text-gray-900">{it.component_name}</div>
                                      <div className="text-[11px] text-[#4B5565]">{it.description || 'Not available'}</div>
                                    </td>
                                    <td className="px-3 py-2 text-gray-600">{it.category || 'General'}</td>
                                    <td className="px-3 py-2 font-mono text-[#4B5565]">{it.hsn_code || 'Not available'}</td>
                                    <td className="px-3 py-2 text-right font-mono font-semibold text-emerald-700 tabular-nums">
                                      +{it.quantity_added}
                                    </td>
                                    <td className="px-3 py-2 text-center text-gray-600">{it.unit || 'pcs'}</td>
                                    <td className="px-3 py-2 text-right font-mono text-gray-700 tabular-nums">
                                      {it.unit_cost !== null && it.unit_cost !== undefined ? `₹${Number(it.unit_cost).toFixed(2)}` : 'Not available'}
                                    </td>
                                    <td className="px-3 py-2 text-right font-mono text-gray-900 tabular-nums">
                                      {it.total_cost !== null && it.total_cost !== undefined ? `₹${Number(it.total_cost).toFixed(2)}` : 'Not available'}
                                    </td>
                                    <td className="px-3 py-2 text-gray-600">{it.location || 'Not available'}</td>
                                    <td className="px-3 py-2 text-gray-600">{supplierText}</td>
                                    <td className="px-3 py-2 whitespace-nowrap">
                                      {it.image_url ? (
                                        <a href={it.image_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-blue-600 hover:underline">
                                          <img src={it.image_url} alt={it.component_name} className="w-6 h-6 rounded object-cover border border-gray-200" />
                                          <span>View</span>
                                        </a>
                                      ) : (
                                        <span className="text-[#4B5565]">Not available</span>
                                      )}
                                    </td>
                                    <td className="px-3 py-2 whitespace-nowrap">
                                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                                        isDeleted
                                          ? 'bg-red-50 text-red-700 border-red-200'
                                          : it.action_type === 'updated'
                                            ? 'bg-purple-50 text-purple-700 border-purple-200'
                                            : 'bg-sky-50 text-sky-700 border-sky-200'
                                      }`}>
                                        {isDeleted ? 'Deleted' : it.action_type === 'updated' ? 'Existing' : 'New'}
                                      </span>
                                    </td>
                                    <td className="px-3 py-2 text-right whitespace-nowrap">
                                      {canMutateItem ? (
                                        <div className="inline-flex items-center gap-1">
                                          <button
                                            type="button"
                                            onClick={() => openEditItem(it)}
                                            className="p-1 rounded border border-gray-200 bg-white hover:bg-gray-50 text-gray-700"
                                            title="Edit item"
                                          >
                                            <Pencil className="w-3 h-3" />
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => openDeletePrompt('item', selectedBatch.batch, it)}
                                            className="p-1 rounded border border-red-200 bg-white hover:bg-red-50 text-red-600"
                                            title="Delete item"
                                          >
                                            <Trash2 className="w-3 h-3" />
                                          </button>
                                        </div>
                                      ) : (
                                        <span className="text-[10px] text-[#4B5565]">—</span>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  <div className="px-5 py-3 border-t border-gray-200 bg-gray-50 flex justify-end shrink-0">
                    <button
                      type="button"
                      onClick={closeBatchModal}
                      className="px-4 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-100 text-xs font-medium text-gray-700"
                    >
                      Close
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Edit Imported Item Modal */}
            {editingItem && (
              <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-4" role="dialog" aria-modal="true" aria-label="Edit Imported Component">
                <form onSubmit={(e) => void handleSaveEditItem(e)} className="bg-white rounded-2xl border border-gray-200 shadow-xl w-full max-w-lg overflow-hidden">
                  <div className="px-5 py-4 border-b border-gray-200 flex items-center justify-between">
                    <h4 className="text-sm font-semibold text-gray-900">Edit Imported Component</h4>
                    <button type="button" onClick={() => setEditingItem(null)} className="p-1 text-[#4B5565] hover:text-gray-700">
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="sm:col-span-2">
                      <label className="block text-gray-600 font-medium mb-1">Component Name *</label>
                      <input
                        type="text"
                        required
                        value={editForm.component_name}
                        onChange={(e) => setEditForm((f) => ({ ...f, component_name: e.target.value }))}
                        className="w-full px-3 py-1.5 rounded-lg border border-gray-300"
                      />
                    </div>
                    <div>
                      <label className="block text-gray-600 font-medium mb-1">Category</label>
                      <input
                        type="text"
                        value={editForm.category}
                        onChange={(e) => setEditForm((f) => ({ ...f, category: e.target.value }))}
                        className="w-full px-3 py-1.5 rounded-lg border border-gray-300"
                      />
                    </div>
                    <div>
                      <label className="block text-gray-600 font-medium mb-1">HSN / SAC</label>
                      <input
                        type="text"
                        value={editForm.hsn_code}
                        onChange={(e) => setEditForm((f) => ({ ...f, hsn_code: e.target.value }))}
                        className="w-full px-3 py-1.5 rounded-lg border border-gray-300 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-gray-600 font-medium mb-1">Quantity Added *</label>
                      <input
                        type="number"
                        min={1}
                        required
                        value={editForm.quantity_added}
                        onChange={(e) => setEditForm((f) => ({ ...f, quantity_added: Number(e.target.value) }))}
                        className="w-full px-3 py-1.5 rounded-lg border border-gray-300 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-gray-600 font-medium mb-1">Unit</label>
                      <input
                        type="text"
                        value={editForm.unit}
                        onChange={(e) => setEditForm((f) => ({ ...f, unit: e.target.value }))}
                        className="w-full px-3 py-1.5 rounded-lg border border-gray-300"
                      />
                    </div>
                    <div>
                      <label className="block text-gray-600 font-medium mb-1">Unit Price (₹)</label>
                      <input
                        type="number"
                        step="0.01"
                        min={0}
                        placeholder="Optional"
                        value={editForm.unit_cost}
                        onChange={(e) => setEditForm((f) => ({ ...f, unit_cost: e.target.value }))}
                        className="w-full px-3 py-1.5 rounded-lg border border-gray-300 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-gray-600 font-medium mb-1">Storage Location</label>
                      <input
                        type="text"
                        value={editForm.location}
                        onChange={(e) => setEditForm((f) => ({ ...f, location: e.target.value }))}
                        className="w-full px-3 py-1.5 rounded-lg border border-gray-300"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-gray-600 font-medium mb-1">Description</label>
                      <input
                        type="text"
                        value={editForm.description}
                        onChange={(e) => setEditForm((f) => ({ ...f, description: e.target.value }))}
                        className="w-full px-3 py-1.5 rounded-lg border border-gray-300"
                      />
                    </div>
                  </div>
                  <div className="px-5 py-3 bg-gray-50 border-t border-gray-200 flex justify-end gap-2">
                    <button type="button" onClick={() => setEditingItem(null)} className="px-3 py-1.5 rounded-lg border border-gray-300 bg-white text-xs">
                      Cancel
                    </button>
                    <button type="submit" disabled={editSaving} className="px-4 py-1.5 rounded-lg bg-[#0B1F4A] text-white text-xs font-medium disabled:opacity-50">
                      {editSaving ? 'Saving...' : 'Save Changes'}
                    </button>
                  </div>
                </form>
              </div>
            )}

            {/* Safe Delete / Archive Confirmation Modal */}
            {deleteTarget && (
              <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label="Confirm Import Deletion">
                <div className="bg-white rounded-2xl border border-gray-200 shadow-xl w-full max-w-md overflow-hidden">
                  <div className="px-5 py-4 border-b border-gray-200 flex items-center justify-between">
                    <h4 className="text-sm font-semibold text-gray-900 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-red-600" />
                      {deleteTarget.mode === 'permanent'
                        ? 'Permanently Delete Import Record?'
                        : deleteTarget.mode === 'batch'
                          ? 'Delete Import Batch?'
                          : 'Delete Imported Item?'}
                    </h4>
                    <button type="button" onClick={() => setDeleteTarget(null)} className="p-1 text-[#4B5565] hover:text-gray-700">
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="p-5 space-y-3 text-xs text-gray-700">
                    {deleteTarget.mode === 'permanent' ? (
                      <>
                        <p>
                          Are you sure you want to permanently delete this import record? This action cannot be undone.
                        </p>
                        <div className="p-3 rounded-xl bg-gray-50 border border-gray-200 space-y-1">
                          <div className="flex justify-between gap-2">
                            <span className="text-[#4B5565]">File / Reference</span>
                            <span className="font-mono font-semibold text-gray-900 truncate">
                              {deleteTarget.batch.filename || deleteTarget.batch.batch_ref}
                            </span>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span className="text-[#4B5565]">Status</span>
                            <span className="font-semibold text-red-700">Deleted</span>
                          </div>
                        </div>
                      </>
                    ) : (
                      <>
                        <p>
                          {deleteTarget.mode === 'batch'
                            ? `This will reverse the stock added by "${deleteTarget.batch.filename || deleteTarget.batch.batch_ref}".`
                            : `This will reverse the stock added for "${deleteTarget.item?.component_name}".`}
                        </p>
                        <div className="p-3 rounded-xl bg-gray-50 border border-gray-200 space-y-1">
                          <div className="flex justify-between">
                            <span className="text-[#4B5565]">Records affected</span>
                            <span className="font-mono font-semibold text-gray-900">{deleteTarget.affectedCount}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-[#4B5565]">Stock to be reversed</span>
                            <span className="font-mono font-semibold text-red-700">-{deleteTarget.stockToReverse} units</span>
                          </div>
                        </div>
                        <p className="text-[11px] text-[#4B5565]">
                          Pre-existing components are preserved with only this import&apos;s stock removed. Newly created components are deleted only if they have no borrow, return, or stock history.
                        </p>
                      </>
                    )}

                    {deleteErrorMsg && (
                      <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 space-y-1.5">
                        <div className="font-semibold">Destructive deletion blocked</div>
                        <p>{deleteErrorMsg}</p>
                        {deleteBlockers && deleteBlockers.length > 0 && (
                          <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                            {deleteBlockers.slice(0, 5).map((b, idx) => (
                              <li key={idx}><strong>{b.component_name}:</strong> {b.reason}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="px-5 py-3 bg-gray-50 border-t border-gray-200 flex flex-wrap justify-end gap-2">
                    <button type="button" onClick={() => setDeleteTarget(null)} className="px-3 py-1.5 rounded-lg border border-gray-300 bg-white text-xs">
                      Cancel
                    </button>
                    {deleteBlockers ? (
                      <button
                        type="button"
                        disabled={deleteSubmitting}
                        onClick={() => void handleArchiveBatch(deleteTarget.batch)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#0B1F4A] text-white text-xs font-medium disabled:opacity-50"
                      >
                        <Archive className="w-3.5 h-3.5" /> Archive Batch Instead
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={deleteSubmitting}
                        onClick={() => void handleConfirmDelete()}
                        className="px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium disabled:opacity-50"
                      >
                        {deleteSubmitting
                          ? deleteTarget.mode === 'permanent'
                            ? 'Deleting...'
                            : 'Reversing...'
                          : deleteTarget.mode === 'permanent'
                            ? 'Permanently Delete'
                            : 'Confirm Delete'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
