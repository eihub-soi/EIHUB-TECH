import React, { useState } from "react";
import { ComponentImage } from "../../components/common/ComponentImage";
import { useNavigate } from "react-router-dom";
import { mockEngine } from "../../services/mockEngine";
import { useD1SyncState } from "../../hooks/useD1SyncState";
import { PageErrorBanner } from "../../components/common/PageDataStatus";
import { useAuth } from "../../contexts/AuthContext";
import {
  formatTimestamp,
  formatDateOnly,
  parseUTCDate,
} from "../../utils/timestamp";
import { extractDueDate } from "../../utils/purposeParser";

const extractFromDate = (req: BorrowRequest): string | null => {
  for (const raw of [req.purpose, req.notes]) {
    if (!raw) continue;
    const match = String(raw).match(/(?:^|\r?\n)\s*From Date:\s*(\d{4}-\d{2}-\d{2})\b/i);
    if (match) return match[1];
  }
  return null;
};
import {
  getActualReturnDate,
  getNormalizedStudentRequestStatus,
  getRequestQuantities,
  NormalizedStudentStatus,
} from "../../utils/studentRequestStatus";
import { BorrowRequest } from "../../types";
import { RequestDetailsModal } from "../../components/common/RequestDetailsModal";
import { PaginationBar } from "../../components/common/PaginationBar";
import { usePagination } from "../../hooks/usePagination";
import { generateStudentReceiptPdf } from "../../utils/pdfGenerator";
import { toast } from "sonner";
import {
  History,
  Download,
  Eye,
  CheckCircle2,
  Clock,
  AlertTriangle,
  RotateCcw,
  Search,
  X,
} from "lucide-react";

const STATUS_TABS: Array<{ value: NormalizedStudentStatus | "All"; label: string }> = [
  { value: "All", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "partially-returned", label: "Partially Returned" },
  { value: "return-pending", label: "Return Pending" },
  { value: "returned", label: "Fully Returned" },
  { value: "rejected", label: "Rejected" },
  { value: "cancelled", label: "Cancelled" },
];

export const StudentHistory: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [requests, setRequests] = useState<BorrowRequest[]>(
    mockEngine
      .getRequests()
      .filter((r) => (user?.id ? r.student_id === user.id : r.student_id === "usr-student-1")),
  );

  const { isLoading: isSyncLoading, error: syncError, retry: retrySync } = useD1SyncState(() => {
    setRequests(
      mockEngine
        .getRequests()
        .filter((r) => (user?.id ? r.student_id === user.id : r.student_id === "usr-student-1")),
    );
  });

  const [statusFilter, setStatusFilter] = useState<NormalizedStudentStatus | "All">("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [detailReq, setDetailReq] = useState<BorrowRequest | null>(null);

  const sortedRequests = [...requests].sort((a, b) => {
    const dateA = parseUTCDate(a.requested_at || a.created_at).getTime();
    const dateB = parseUTCDate(b.requested_at || b.created_at).getTime();
    return dateB - dateA;
  });

  const q = searchQuery.trim().toLowerCase();
  const filteredRequests = sortedRequests.filter((r) => {
    const normalizedStatus = getNormalizedStudentRequestStatus(r);
    if (statusFilter !== "All" && normalizedStatus !== statusFilter) return false;
    if (!q) return true;
    const statusAliases =
      normalizedStatus === "returned"
        ? "returned fully returned completed"
        : normalizedStatus === "return-pending"
          ? "return-pending return pending"
          : normalizedStatus;
    const haystack = [
      r.request_code,
      r.id,
      r.return_code,
      r.component_name,
      r.component_sku,
      r.component_category,
      statusAliases,
      r.approval_remarks,
      r.rejection_reason,
      r.return_remarks,
      r.approved_by_name,
      r.return_reviewed_by_name,
      ...(r.items || []).flatMap((it) => [
        it.component_name,
        it.component_sku,
        it.component_category,
        it.status,
      ]),
      ...(r.return_history || []).flatMap((ret) => [
        ret.return_code,
        ret.status,
        ret.reviewed_by_name,
        ret.faculty_remarks,
        ret.student_remarks,
        ...(ret.items || []).map((ri) => ri.component_name),
      ]),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });

  const {
    currentPage,
    totalPages,
    totalItems,
    pageSize,
    pageItems: pagedRequests,
    goPrev,
    goNext,
  } = usePagination(filteredRequests, [statusFilter, q]);

  const handleDownloadReceipt = async (req: BorrowRequest) => {
    toast.info("Generating official PDF receipt...");
    try {
      await generateStudentReceiptPdf(req);
      toast.success("Receipt downloaded successfully.");
    } catch (err) {
      console.error(err);
      toast.error("Failed to generate PDF receipt.");
    }
  };

  const renderStatusBadge = (req: BorrowRequest) => {
    const status = getNormalizedStudentRequestStatus(req);
    switch (status) {
      case "return-pending":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-amber-500/20 text-amber-900 border border-amber-500/30 flex items-center gap-1 w-fit whitespace-nowrap">
            <Clock className="w-3 h-3 text-amber-900" /> Return Pending
          </span>
        );
      case "partially-returned":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-indigo-50 text-indigo-800 border border-indigo-200 flex items-center gap-1 w-fit whitespace-nowrap">
            <RotateCcw className="w-3 h-3" /> Partially Returned
          </span>
        );
      case "return-rejected":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-red-50 text-[#DC2626] border border-red-200 flex items-center gap-1 w-fit whitespace-nowrap">
            <AlertTriangle className="w-3 h-3" /> Return Rejected
          </span>
        );
      case "overdue":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-red-50 text-[#DC2626] border border-red-200 flex items-center gap-1 w-fit whitespace-nowrap">
            <AlertTriangle className="w-3 h-3" /> Overdue
          </span>
        );
      case "approved":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-emerald-500/20 text-emerald-900 border border-emerald-500/30 flex items-center gap-1 w-fit whitespace-nowrap">
            <CheckCircle2 className="w-3 h-3" /> Approved
          </span>
        );
      case "pending":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-amber-500/20 text-amber-900 border border-amber-500/30 flex items-center gap-1 w-fit whitespace-nowrap">
            <Clock className="w-3 h-3" /> Pending
          </span>
        );
      case "rejected":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-rose-500/20 text-rose-900 border border-rose-500/30 flex items-center gap-1 w-fit whitespace-nowrap">
            <AlertTriangle className="w-3 h-3" /> Rejected
          </span>
        );
      case "cancelled":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-gray-100 text-gray-700 border border-gray-300 flex items-center gap-1 w-fit whitespace-nowrap">
            <X className="w-3 h-3" /> Cancelled
          </span>
        );
      case "returned":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-[#E6F0FF] text-indigo-900 border border-[#60A5FA] flex items-center gap-1 w-fit whitespace-nowrap">
            <CheckCircle2 className="w-3 h-3" /> Fully Returned
          </span>
        );
      default:
        return null;
    }
  };

  return (
    <div className="space-y-6">
      <PageErrorBanner error={syncError} onRetry={retrySync} isRetrying={isSyncLoading} />
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#111827] tracking-tight">
            Request &amp; Transaction History
          </h1>
          <p className="text-xs text-gray-700 mt-0.5">
            Complete permanent record of all borrowing requests, approvals, returns, and faculty remarks
          </p>
        </div>

        <button
          onClick={() => navigate("/student/requests")}
          className="flex items-center gap-2 px-4 py-2 rounded-2xl bg-white hover:bg-gray-50 text-[#0B1F4A] border border-gray-200 font-bold text-xs transition-colors shrink-0 w-fit"
        >
          View Active Requests
        </button>
      </div>

      {/* Status Filter Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.value}
            onClick={() => setStatusFilter(tab.value)}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors whitespace-nowrap ${
              statusFilter === tab.value
                ? "bg-[#0B1F4A] text-white shadow-sm"
                : "bg-white text-gray-700 hover:text-[#111827] border border-gray-200"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Search Bar */}
      <div className="p-3.5 rounded-xl bg-white border border-[#111827]/8 shadow-card">
        <div className="relative">
          <Search
            className="w-4 h-4 text-[#4B5565] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search history by request ID, return ID, component name, code, remarks or status..."
            aria-label="Search request and transaction history"
            className="w-full pl-10 pr-9 py-2 rounded-lg glass-input text-xs"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-[#4B5565] hover:text-[#111827] hover:bg-[#ECEFF3] transition-colors"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Mobile Card List (< md) */}
      <div className="md:hidden space-y-3">
        {filteredRequests.length === 0 && !mockEngine.getSyncState().hasSyncedOnce && mockEngine.getSyncState().isSyncing ? (
          <div className="bg-white rounded-xl border border-[#111827]/8 p-8 text-center">
            <div className="w-6 h-6 border-2 border-[#0B1F4A] border-t-transparent rounded-full animate-spin mx-auto" aria-hidden="true" />
            <p className="text-xs font-medium text-[#4B5565] mt-2">Loading transaction history...</p>
          </div>
        ) : filteredRequests.length === 0 ? (
          <div className="bg-white rounded-xl border border-[#111827]/8 p-6 text-center space-y-2">
            <History className="w-8 h-8 text-[#4B5565] mx-auto" aria-hidden="true" />
            <p className="text-sm font-semibold text-[#111827]">
              {q || statusFilter !== "All" ? "No matching history records found" : "No transaction history yet"}
            </p>
            <p className="text-xs text-[#4B5565]">
              {q || statusFilter !== "All"
                ? "Try clearing your search or selecting another status filter."
                : "Your submitted, approved, returned, and rejected component requests will appear here."}
            </p>
          </div>
        ) : (
          <>
            {pagedRequests.map((req) => {
              const qty = getRequestQuantities(req);
              const normStatus = getNormalizedStudentRequestStatus(req);
              const dueDate = req.expected_return_at || extractDueDate(req);
              const actualReturnDate = getActualReturnDate(req);
              const remarks = req.rejection_reason || req.approval_remarks || req.return_remarks || "";

              return (
                <div
                  key={req.id}
                  className="bg-white rounded-xl border border-[#111827]/8 p-3.5 shadow-card space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-[#0B1F4A]">
                      {req.request_code}
                    </span>
                    {renderStatusBadge(req)}
                  </div>

                  <div className="flex items-start gap-3">
                    <ComponentImage
                      src={req.component_image}
                      name={req.component_name || "Component"}
                      className="w-11 h-11 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB] shrink-0"
                      imgClassName="w-full h-full object-contain"
                      textClassName="text-[9px] font-semibold text-[#334155] line-clamp-2"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-[#111827] leading-snug">
                        {req.items && req.items.length > 1
                          ? `${req.items[0].component_name || req.component_name} (+${req.items.length - 1} more)`
                          : req.component_name}
                      </p>
                      <p className="text-xs font-mono text-[#4B5565] mt-0.5 tabular-nums">
                        Req: {qty.requested} · App: {qty.approved} · Ret: {qty.returned}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#111827]/6 text-xs">
                    <div>
                      <p className="text-[11px] text-[#4B5565]">Due Date</p>
                      <p className="font-medium text-[#111827]">
                        {dueDate ? formatDateOnly(dueDate) : "—"}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-[#4B5565]">Returned</p>
                      <p className="font-medium text-[#111827]">
                        {actualReturnDate ? formatDateOnly(actualReturnDate) : "—"}
                      </p>
                    </div>
                  </div>

                  {remarks && (
                    <p className="text-xs text-[#4B5565] bg-[#F6F7F9] rounded-lg px-2.5 py-1.5 line-clamp-2">
                      {remarks}
                    </p>
                  )}

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setDetailReq(req)}
                      className="flex-1 min-h-[42px] px-3 py-2 rounded-xl bg-white hover:bg-[#EFF6FF] text-[#111827] font-semibold text-xs flex items-center justify-center gap-1.5 border border-gray-200 transition-colors"
                    >
                      <Eye className="w-3.5 h-3.5" /> View Details
                    </button>
                    {(normStatus === "approved" ||
                      normStatus === "partially-returned" ||
                      normStatus === "return-pending" ||
                      normStatus === "returned" ||
                      normStatus === "overdue") && (
                      <button
                        type="button"
                        onClick={() => handleDownloadReceipt(req)}
                        className="flex-1 min-h-[42px] px-3 py-2 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-semibold text-xs flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <Download className="w-3.5 h-3.5" /> Receipt
                      </button>
                    )}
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
                itemLabel="history records"
              />
            </div>
          </>
        )}
      </div>

      {/* Complete Transaction History Table (>= md) */}
      <div className="hidden md:block bg-white rounded-xl border border-[#111827]/8 shadow-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[1040px]">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-white text-[11px] font-bold uppercase tracking-wider text-gray-700">
                <th className="py-3.5 px-4">Request ID</th>
                <th className="py-3.5 px-4">Component &amp; Code</th>
                <th className="py-3.5 px-4">Quantities (Req / App / Ret)</th>
                <th className="py-3.5 px-4">Request &amp; Decision Dates</th>
                <th className="py-3.5 px-4">Borrow / Due / Return</th>
                <th className="py-3.5 px-4">Status</th>
                <th className="py-3.5 px-4">Faculty Remarks</th>
                <th className="py-3.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-xs">
              {filteredRequests.length === 0 && !mockEngine.getSyncState().hasSyncedOnce && mockEngine.getSyncState().isSyncing ? (
                <tr>
                  <td colSpan={8} className="py-12 px-6 text-center text-gray-700">
                    <div className="flex flex-col items-center gap-2">
                      <div className="w-6 h-6 border-2 border-[#0B1F4A] border-t-transparent rounded-full animate-spin" aria-hidden="true" />
                      <p className="text-xs font-medium text-gray-600">Loading transaction history...</p>
                    </div>
                  </td>
                </tr>
              ) : filteredRequests.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 px-6 text-center text-gray-700">
                    <div className="flex flex-col items-center gap-2 max-w-md mx-auto">
                      <History className="w-8 h-8 text-[#4B5565]" aria-hidden="true" />
                      <p className="font-semibold text-[#111827]">
                        {q || statusFilter !== "All"
                          ? "No matching history records found"
                          : "No transaction history yet"}
                      </p>
                      <p className="text-xs text-gray-600">
                        {q || statusFilter !== "All"
                          ? "Try clearing your search or selecting another status filter."
                          : "Your submitted, approved, returned, and rejected component requests will appear here."}
                      </p>
                      {(q || statusFilter !== "All") && (
                        <button
                          type="button"
                          onClick={() => {
                            setSearchQuery("");
                            setStatusFilter("All");
                          }}
                          className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#EFF6FF] text-[#0B1F4A] text-xs font-semibold hover:bg-[#DBEAFE] transition-colors"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" /> Reset Filters
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                pagedRequests.map((req) => {
                  const qty = getRequestQuantities(req);
                  const normStatus = getNormalizedStudentRequestStatus(req);
                  const fromDate = extractFromDate(req);
                  const dueDate = req.expected_return_at || extractDueDate(req);
                  const actualReturnDate = getActualReturnDate(req);
                  const borrowedDate =
                    normStatus === "pending" || normStatus === "rejected" || normStatus === "cancelled"
                      ? null
                      : req.approved_at || fromDate || null;
                  const remarks =
                    req.rejection_reason ||
                    req.approval_remarks ||
                    req.return_remarks ||
                    "";
                  const primaryCode =
                    req.component_sku ||
                    req.items?.[0]?.component_sku ||
                    "—";

                  return (
                    <tr key={req.id} className="hover:bg-gray-50/70 transition-colors align-top">
                      <td className="py-3.5 px-4 font-mono font-bold text-indigo-900 whitespace-nowrap">
                        {req.request_code}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-start gap-2.5">
                          <ComponentImage
                            src={req.component_image}
                            name={req.component_name || "Component"}
                            className="w-8 h-8 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] shrink-0 mt-0.5"
                            imgClassName="w-full h-full object-contain"
                            textClassName="text-[8px] font-semibold text-[#334155] line-clamp-2"
                          />
                          <div className="min-w-0">
                            <p className="font-bold text-[#111827] leading-snug">
                              {req.items && req.items.length > 1
                                ? `${req.items[0].component_name || req.component_name} (+${req.items.length - 1} more)`
                                : req.component_name}
                            </p>
                            <p className="text-[11px] font-mono text-gray-600 mt-0.5">
                              Code: {primaryCode}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="space-y-0.5 text-[11px]">
                          <div>
                            <span className="text-[#4B5565]">Req:</span>{" "}
                            <span className="font-semibold text-[#111827]">{qty.requested}</span>
                          </div>
                          <div>
                            <span className="text-[#4B5565]">App:</span>{" "}
                            <span className="font-semibold text-[#111827]">{qty.approved}</span>
                          </div>
                          <div>
                            <span className="text-[#4B5565]">Ret:</span>{" "}
                            <span className="font-semibold text-emerald-700">{qty.returned}</span>
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-[11px] text-gray-700 whitespace-nowrap">
                        <div>
                          <span className="text-[#4B5565]">Req:</span>{" "}
                          {formatTimestamp(req.requested_at || req.created_at)}
                        </div>
                        <div className="mt-0.5">
                          <span className="text-[#4B5565]">
                            {normStatus === "rejected" ? "Rej:" : "App:"}
                          </span>{" "}
                          {req.approved_at ? formatTimestamp(req.approved_at) : "—"}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-[11px] text-gray-700 whitespace-nowrap">
                        <div>
                          <span className="text-[#4B5565]">Borrow:</span>{" "}
                          {borrowedDate ? formatDateOnly(borrowedDate) : "—"}
                        </div>
                        <div className="mt-0.5">
                          <span className="text-[#4B5565]">Due:</span>{" "}
                          {dueDate ? formatDateOnly(dueDate) : "—"}
                        </div>
                        <div className="mt-0.5">
                          <span className="text-[#4B5565]">Return:</span>{" "}
                          {actualReturnDate ? formatDateOnly(actualReturnDate) : "—"}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">{renderStatusBadge(req)}</td>
                      <td className="py-3.5 px-4 max-w-[200px]">
                        <p className="text-[11px] text-gray-700 line-clamp-2" title={remarks || undefined}>
                          {remarks || "—"}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            onClick={() => setDetailReq(req)}
                            className="px-2.5 py-1.5 rounded-xl bg-white hover:bg-[#E6F0FF] text-[#111827] font-semibold text-[11px] flex items-center gap-1 border border-gray-200 transition-colors"
                          >
                            <Eye className="w-3.5 h-3.5" /> View
                          </button>
                          {(normStatus === "approved" ||
                            normStatus === "partially-returned" ||
                            normStatus === "return-pending" ||
                            normStatus === "returned" ||
                            normStatus === "overdue") && (
                            <button
                              onClick={() => handleDownloadReceipt(req)}
                              className="px-2.5 py-1.5 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-semibold text-[11px] flex items-center gap-1 border border-[#60A5FA] transition-colors"
                              title="Download Receipt"
                            >
                              <Download className="w-3.5 h-3.5" /> Download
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
        <PaginationBar
          currentPage={currentPage}
          totalPages={totalPages}
          totalItems={totalItems}
          pageSize={pageSize}
          onPrev={goPrev}
          onNext={goNext}
          itemLabel="history records"
        />
      </div>

      {/* Unified Request Details Modal */}
      <RequestDetailsModal
        request={detailReq}
        onClose={() => setDetailReq(null)}
        canReview={false}
      />
    </div>
  );
};
