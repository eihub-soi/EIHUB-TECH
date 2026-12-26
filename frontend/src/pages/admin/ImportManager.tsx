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
  const [historyError, setHistoryError] = useState<string | null>(null);

  useEffect(() => {
    const tabParam = searchParams.get('tab');
    if (tabParam === 'csv' || tabParam === 'ocr' || tabParam === 'history') {
      setActiveTab(tabParam);
    }
  }, [searchParams]);

  const loadHistory = async () => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await apiRequest('/api/imports/history');
      setHistoryItems(Array.isArray(res?.items) ? res.items : []);
    } catch (err: any) {
      setHistoryItems([]);
      setHistoryError(err?.message || 'Failed to load import history.');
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
    <div className="flex flex-col min-h-full bg-gray-50/50">
      {/* Top Navigation Tabs */}
      <div className="bg-white border-b border-gray-200 px-4 sm:px-8 pt-4">
        <div className="flex items-center gap-2 overflow-x-auto">
          <button
            onClick={() => handleTabChange('ocr')}
            className={`flex items-center gap-2 px-4 py-2.5 font-bold text-xs rounded-t-xl border-b-2 transition-colors whitespace-nowrap ${
              activeTab === 'ocr'
                ? 'border-sky-600 text-sky-700 bg-sky-50/40'
                : 'border-transparent text-gray-500 hover:text-gray-900 hover:bg-gray-50'
            }`}
          >
            <FileText className="w-4 h-4 text-sky-600" />
            <span>Smart Purchase Bill (OCR)</span>
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded-md bg-[#EFF6FF] text-[#1D4ED8] border border-blue-200">
              <ScanText className="w-2.5 h-2.5" aria-hidden="true" /> OCR
            </span>
          </button>

          <button
            onClick={() => handleTabChange('csv')}
            className={`flex items-center gap-2 px-4 py-2.5 font-bold text-xs rounded-t-xl border-b-2 transition-colors whitespace-nowrap ${
              activeTab === 'csv'
                ? 'border-sky-600 text-sky-700 bg-sky-50/40'
                : 'border-transparent text-gray-500 hover:text-gray-900 hover:bg-gray-50'
            }`}
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
            <span>Bulk Components (CSV / Excel / OCR)</span>
          </button>

          <button
            onClick={() => handleTabChange('history')}
            className={`flex items-center gap-2 px-4 py-2.5 font-bold text-xs rounded-t-xl border-b-2 transition-colors whitespace-nowrap ${
              activeTab === 'history'
                ? 'border-sky-600 text-sky-700 bg-sky-50/40'
                : 'border-transparent text-gray-500 hover:text-gray-900 hover:bg-gray-50'
            }`}
          >
            <History className="w-4 h-4 text-indigo-600" />
            <span>Import History</span>
          </button>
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
            {historyError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-between gap-3 text-xs text-rose-800">
                <span>{historyError}</span>
                <button
                  type="button"
                  onClick={() => void loadHistory()}
                  className="px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-white font-semibold shrink-0"
                >
                  Retry
                </button>
              </div>
            )}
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
