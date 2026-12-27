import React, { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ComponentImport } from '../../components/import/ComponentImport';
import { PurchaseBillImport } from '../../components/import/PurchaseBillImport';
import { FileText, FileSpreadsheet, ScanText, History, RefreshCw, Eye, X, Search } from 'lucide-react';
import { apiRequest } from '../../utils/api';

interface ImportHistoryEntry {
  id: string;
  action: string;
  import_type: string;
  filename?: string;
  batch_ref?: string;
  actor_name?: string;
  po_number?: string;
  invoice_number?: string;
  supplier_name?: string;
  distinct_components?: number;
  total_quantity?: number;
  imported?: number;
  updated?: number;
  skipped?: number;
  items_count?: number;
  new_components?: number;
  updated_components?: number;
  stockUnitsAdded?: number;
  status?: string;
  created_at: string;
}

interface ImportBatchChildItem {
  id: string;
  row_number: number;
  component_id?: string | null;
  component_name: string;
  category?: string;
  hsn_code?: string;
  quantity_added: number;
  unit?: string;
  unit_cost?: number | null;
  total_cost?: number | null;
  previous_stock?: number;
  new_stock?: number;
  source_ref?: string;
  action_type?: string;
}

export const ImportManager: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialParam = searchParams.get('tab');
  const initialTab: 'ocr' | 'csv' | 'history' =
    initialParam === 'csv' ? 'csv' : initialParam === 'history' ? 'history' : 'ocr';
  const [activeTab, setActiveTab] = useState<'ocr' | 'csv' | 'history'>(initialTab);
  const [historyItems, setHistoryItems] = useState<ImportHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [selectedBatch, setSelectedBatch] = useState<{
    batch: ImportHistoryEntry;
    items: ImportBatchChildItem[];
    legacy_items_unavailable?: boolean;
  } | null>(null);
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [batchSearch, setBatchSearch] = useState('');

  useEffect(() => {
    const tabParam = searchParams.get('tab');
    if (tabParam === 'csv' || tabParam === 'ocr' || tabParam === 'history') {
      setActiveTab(tabParam);
    }
  }, [searchParams]);

  const loadHistory = async () => {
    setHistoryLoading(true);
    try {
      const res = await apiRequest('/api/imports/history');
      setHistoryItems(Array.isArray(res?.items) ? res.items : []);
    } catch {
      setHistoryItems([]);
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleViewBatch = async (entry: ImportHistoryEntry) => {
    setBatchLoading(true);
    setBatchError(null);
    setBatchSearch('');
    setSelectedBatch({ batch: entry, items: [] });
    try {
      const res = await apiRequest(`/api/imports/history/${encodeURIComponent(entry.id)}`);
      setSelectedBatch({
        batch: { ...entry, ...(res?.batch || {}) },
        items: Array.isArray(res?.items) ? res.items : [],
        legacy_items_unavailable: Boolean(res?.legacy_items_unavailable),
      });
    } catch (err: any) {
      setBatchError(err?.message || 'Failed to load batch details');
    } finally {
      setBatchLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'history') {
      void loadHistory();
    }
  }, [activeTab]);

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
            <button
              type="button"
              onClick={() => handleTabChange('history')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium border transition-colors self-start sm:self-auto ${
                activeTab === 'history'
                  ? 'bg-[#0B1F4A] text-white border-[#0B1F4A]'
                  : 'bg-white text-[#374151] border-[#E5E7EB] hover:bg-[#F3F4F6]'
              }`}
            >
              <History className="w-4 h-4" strokeWidth={1.5} />
              <span>Import History</span>
            </button>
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
                  <span className="text-[11px] font-mono text-gray-500 shrink-0">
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
                  <span className="text-[11px] font-mono text-gray-500 shrink-0">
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
          <div className="p-4 sm:p-8 max-w-6xl mx-auto space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-gray-900">Import Audit History</h2>
                <p className="text-xs text-gray-500">Recent committed component and purchase bill imports.</p>
              </div>
              <button
                type="button"
                onClick={() => void loadHistory()}
                disabled={historyLoading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold border border-gray-200 rounded-xl bg-white hover:bg-gray-50 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${historyLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>
            <div className="bg-white rounded-2xl border border-gray-200 overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200 text-xs">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left font-bold text-gray-500">Batch / File</th>
                    <th className="px-4 py-3 text-left font-bold text-gray-500">Type</th>
                    <th className="px-4 py-3 text-left font-bold text-gray-500">Date &amp; Imported By</th>
                    <th className="px-4 py-3 text-right font-bold text-gray-500">Components</th>
                    <th className="px-4 py-3 text-right font-bold text-gray-500">Total Qty</th>
                    <th className="px-4 py-3 text-left font-bold text-gray-500">Status</th>
                    <th className="px-4 py-3 text-right font-bold text-gray-500">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {historyItems.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-gray-500">
                        {historyLoading ? 'Loading import history...' : 'No committed imports recorded yet.'}
                      </td>
                    </tr>
                  ) : (
                    historyItems.map((item) => {
                      const distinctCount =
                        item.distinct_components ??
                        ((item.imported ?? item.new_components ?? 0) + (item.updated ?? item.updated_components ?? 0) || item.items_count || 0);
                      const totalQty = item.total_quantity ?? item.stockUnitsAdded ?? 0;
                      return (
                        <tr key={item.id} className="hover:bg-gray-50/50">
                          <td className="px-4 py-3 text-gray-900 font-medium">
                            <div className="font-semibold">
                              {item.filename || item.invoice_number || item.po_number || 'Batch Import'}
                              {item.supplier_name ? ` (${item.supplier_name})` : ''}
                            </div>
                            <div className="text-[11px] font-mono text-gray-500">
                              {item.batch_ref || item.id}
                            </div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap font-medium text-gray-700">
                            {item.import_type === 'purchase_ocr' ? 'Purchase Bill (OCR)' : 'Bulk Component Import'}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap text-gray-600">
                            <div>{new Date(item.created_at).toLocaleString()}</div>
                            <div className="text-[11px] text-gray-500">{item.actor_name || 'System'}</div>
                          </td>
                          <td className="px-4 py-3 text-right font-mono font-semibold text-gray-900 tabular-nums">
                            {distinctCount}
                          </td>
                          <td className="px-4 py-3 text-right font-mono font-semibold text-gray-900 tabular-nums">
                            {totalQty > 0 ? `+${totalQty}` : '—'}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold text-[11px]">
                              Committed
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => void handleViewBatch(item)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 font-medium text-xs"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              View
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {selectedBatch && (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label="Import Batch Details">
                <div className="bg-white rounded-2xl border border-gray-200 shadow-xl w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden">
                  <div className="px-5 py-4 border-b border-gray-200 flex items-start justify-between gap-4 shrink-0">
                    <div>
                      <h3 className="text-base font-semibold text-gray-900">
                        {selectedBatch.batch.filename || selectedBatch.batch.invoice_number || 'Import Batch Details'}
                      </h3>
                      <p className="text-xs text-gray-500 mt-0.5">
                        {selectedBatch.batch.import_type === 'purchase_ocr' ? 'Purchase Bill (OCR)' : 'Bulk Component Import'} · Batch{' '}
                        <span className="font-mono">{selectedBatch.batch.batch_ref || selectedBatch.batch.id}</span> · Imported by{' '}
                        {selectedBatch.batch.actor_name || 'System'} on {new Date(selectedBatch.batch.created_at).toLocaleString()}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedBatch(null)}
                      className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100"
                      aria-label="Close modal"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="px-5 py-3 bg-gray-50 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
                    <div className="flex flex-wrap items-center gap-4 text-xs">
                      <span>
                        Distinct Components:{' '}
                        <strong className="font-mono text-gray-900">
                          {selectedBatch.batch.distinct_components ?? selectedBatch.items.length}
                        </strong>
                      </span>
                      <span>
                        Total Quantity Added:{' '}
                        <strong className="font-mono text-emerald-700">
                          +{selectedBatch.batch.total_quantity ?? selectedBatch.items.reduce((s, i) => s + Number(i.quantity_added || 0), 0)}
                        </strong>
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold text-[11px]">
                        Committed
                      </span>
                    </div>
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={batchSearch}
                        onChange={(e) => setBatchSearch(e.target.value)}
                        placeholder="Search components..."
                        className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-gray-300 bg-white w-56"
                      />
                    </div>
                  </div>

                  <div className="flex-1 overflow-auto p-5">
                    {batchLoading ? (
                      <div className="py-12 text-center text-xs text-gray-500">Loading imported components...</div>
                    ) : batchError ? (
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
                              <th className="px-3 py-2.5 text-left">Row / Ref</th>
                              <th className="px-3 py-2.5 text-left">Component Name</th>
                              <th className="px-3 py-2.5 text-left">Category</th>
                              <th className="px-3 py-2.5 text-left">HSN/SAC</th>
                              <th className="px-3 py-2.5 text-right">Qty Added</th>
                              <th className="px-3 py-2.5 text-center">Unit</th>
                              <th className="px-3 py-2.5 text-right">Unit Cost</th>
                              <th className="px-3 py-2.5 text-right">Prev Stock</th>
                              <th className="px-3 py-2.5 text-right">New Stock</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-100 bg-white">
                            {selectedBatch.items
                              .filter((it) => {
                                if (!batchSearch.trim()) return true;
                                const q = batchSearch.toLowerCase();
                                return (
                                  it.component_name.toLowerCase().includes(q) ||
                                  (it.category || '').toLowerCase().includes(q) ||
                                  (it.hsn_code || '').toLowerCase().includes(q) ||
                                  (it.source_ref || '').toLowerCase().includes(q)
                                );
                              })
                              .map((it) => (
                                <tr key={it.id} className="hover:bg-gray-50/70">
                                  <td className="px-3 py-2 font-mono text-gray-500 whitespace-nowrap">
                                    {it.source_ref || `Row #${it.row_number}`}
                                  </td>
                                  <td className="px-3 py-2 font-medium text-gray-900">{it.component_name}</td>
                                  <td className="px-3 py-2 text-gray-600">{it.category || 'General'}</td>
                                  <td className="px-3 py-2 font-mono text-gray-500">{it.hsn_code || '—'}</td>
                                  <td className="px-3 py-2 text-right font-mono font-semibold text-emerald-700 tabular-nums">
                                    +{it.quantity_added}
                                  </td>
                                  <td className="px-3 py-2 text-center text-gray-600">{it.unit || 'pcs'}</td>
                                  <td className="px-3 py-2 text-right font-mono text-gray-700 tabular-nums">
                                    {it.unit_cost !== null && it.unit_cost !== undefined ? `₹${Number(it.unit_cost).toFixed(2)}` : '—'}
                                  </td>
                                  <td className="px-3 py-2 text-right font-mono text-gray-500 tabular-nums">
                                    {it.previous_stock !== undefined ? it.previous_stock : '—'}
                                  </td>
                                  <td className="px-3 py-2 text-right font-mono font-semibold text-gray-900 tabular-nums">
                                    {it.new_stock !== undefined ? it.new_stock : '—'}
                                  </td>
                                </tr>
                              ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  <div className="px-5 py-3 border-t border-gray-200 bg-gray-50 flex justify-end shrink-0">
                    <button
                      type="button"
                      onClick={() => setSelectedBatch(null)}
                      className="px-4 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-100 text-xs font-medium text-gray-700"
                    >
                      Close
                    </button>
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
