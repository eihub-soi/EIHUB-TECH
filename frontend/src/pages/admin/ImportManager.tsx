import React, { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ComponentImport } from '../../components/import/ComponentImport';
import { PurchaseBillImport } from '../../components/import/PurchaseBillImport';
import { FileText, FileSpreadsheet, ScanText, History, RefreshCw } from 'lucide-react';
import { apiRequest } from '../../utils/api';

interface ImportHistoryEntry {
  id: string;
  action: string;
  import_type: string;
  filename?: string;
  po_number?: string;
  invoice_number?: string;
  supplier_name?: string;
  imported?: number;
  updated?: number;
  skipped?: number;
  items_count?: number;
  new_components?: number;
  updated_components?: number;
  created_at: string;
}

export const ImportManager: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialParam = searchParams.get('tab');
  const initialTab: 'ocr' | 'csv' | 'history' =
    initialParam === 'csv' ? 'csv' : initialParam === 'history' ? 'history' : 'ocr';
  const [activeTab, setActiveTab] = useState<'ocr' | 'csv' | 'history'>(initialTab);
  const [historyItems, setHistoryItems] = useState<ImportHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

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
      <div className="flex-1 overflow-auto">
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
                    <th className="px-4 py-3 text-left font-bold text-gray-500 uppercase">Date</th>
                    <th className="px-4 py-3 text-left font-bold text-gray-500 uppercase">Type</th>
                    <th className="px-4 py-3 text-left font-bold text-gray-500 uppercase">File / Invoice</th>
                    <th className="px-4 py-3 text-left font-bold text-gray-500 uppercase">Summary</th>
                    <th className="px-4 py-3 text-left font-bold text-gray-500 uppercase">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {historyItems.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-gray-500">
                        {historyLoading ? 'Loading import history...' : 'No committed imports recorded yet.'}
                      </td>
                    </tr>
                  ) : (
                    historyItems.map((item) => (
                      <tr key={item.id} className="hover:bg-gray-50/50">
                        <td className="px-4 py-3 whitespace-nowrap text-gray-600">
                          {new Date(item.created_at).toLocaleString()}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap font-semibold text-gray-800">
                          {item.import_type === 'purchase_ocr' ? 'Purchase Bill (OCR)' : 'Component Import'}
                        </td>
                        <td className="px-4 py-3 text-gray-800 font-medium">
                          {item.filename || item.invoice_number || item.po_number || 'Batch Import'}
                          {item.supplier_name ? ` (${item.supplier_name})` : ''}
                        </td>
                        <td className="px-4 py-3 text-gray-600">
                          New: {item.imported ?? item.new_components ?? 0}, Updated: {item.updated ?? item.updated_components ?? 0}, Skipped: {item.skipped ?? 0}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 font-bold text-[10px]">
                            Committed
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
