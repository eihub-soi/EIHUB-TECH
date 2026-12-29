import React, { useState } from "react";
import { ComponentImage } from "../../components/common/ComponentImage";
import { useNavigate } from "react-router-dom";
import { mockEngine } from "../../services/mockEngine";
import { useD1SyncState } from "../../hooks/useD1SyncState";
import { PageErrorBanner } from "../../components/common/PageDataStatus";
import { useAuth } from "../../contexts/AuthContext";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import {
  formatTimestamp,
  formatDateOnly,
  parseUTCDate,
} from "../../utils/timestamp";
import {
  getNormalizedStudentRequestStatus,
  getRequestQuantities,
  isActiveStudentRequest,
  NormalizedStudentStatus,
} from "../../utils/studentRequestStatus";
import { BorrowRequest } from "../../types";
import { RequestDetailsModal } from "../../components/common/RequestDetailsModal";
import { ApprovalInfoSection } from "../../components/common/ApprovalInfoSection";
import { PaginationBar } from "../../components/common/PaginationBar";
import { usePagination } from "../../hooks/usePagination";
import { generateStudentReceiptPdf } from "../../utils/pdfGenerator";
import { toast } from "sonner";
import {
  ClipboardList,
  Download,
  Eye,
  CheckCircle2,
  Clock,
  AlertTriangle,
  RotateCcw,
  Search,
  X,
  FileText,
} from "lucide-react";

const parsePurpose = (purposeStr: string) => {
  if (!purposeStr)
    return {
      purpose: "",
      fromDate: "",
      toDate: "",
      projectGuide: "",
      description: "",
    };

  if (
    purposeStr.includes("Project Purpose:") ||
    purposeStr.includes("From Date:")
  ) {
    const lines = purposeStr.split("\n");
    const result = {
      purpose: "",
      fromDate: "",
      toDate: "",
      projectGuide: "",
      description: "",
    };
    lines.forEach((line) => {
      if (line.startsWith("Project Purpose:"))
        result.purpose = line.replace("Project Purpose:", "").trim();
      else if (line.startsWith("From Date:"))
        result.fromDate = line.replace("From Date:", "").trim();
      else if (line.startsWith("To Date:"))
        result.toDate = line.replace("To Date:", "").trim();
      else if (line.startsWith("Project Guide:"))
        result.projectGuide = line.replace("Project Guide:", "").trim();
      else if (line.startsWith("Description:"))
        result.description = line.replace("Description:", "").trim();
    });
    return result;
  }

  // Fallback parser for old format: "Purpose (Guide: XYZ) - Notes: ABC"
  const guideMatch = purposeStr.match(/\(Guide:\s*(.*?)\)/);
  const notesMatch = purposeStr.match(/-\s*Notes:\s*(.*)/);

  let guide = guideMatch ? guideMatch[1] : "";
  let notes = notesMatch ? notesMatch[1] : "";
  let mainPurpose = purposeStr;

  if (guideMatch) {
    mainPurpose = mainPurpose.replace(guideMatch[0], "");
  }
  if (notesMatch) {
    mainPurpose = mainPurpose.replace(notesMatch[0], "");
  }

  return {
    purpose: mainPurpose.trim(),
    fromDate: "",
    toDate: "",
    projectGuide: guide.trim(),
    description: notes.trim(),
  };
};

export const MyRequests: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [requests, setRequests] = useState<BorrowRequest[]>(
    mockEngine
      .getRequests()
      .filter(
        (r) => (user?.id ? r.student_id === user.id : r.student_id === "usr-student-1"),
      ),
  );

  const { isLoading: isSyncLoading, error: syncError, retry: retrySync } = useD1SyncState(() => {
    setRequests(
      mockEngine
        .getRequests()
        .filter((r) => (user?.id ? r.student_id === user.id : r.student_id === "usr-student-1")),
    );
  });
  const [statusFilter, setStatusFilter] = useState<NormalizedStudentStatus | "All">(
    "All",
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedReq, setSelectedReq] = useState<BorrowRequest | null>(null);
  const [detailReq, setDetailReq] = useState<BorrowRequest | null>(null);

  useEscapeKey(() => setSelectedReq(null), !!selectedReq);

  const activeRequests = requests.filter(isActiveStudentRequest);

  const sortedRequests = [...activeRequests].sort((a, b) => {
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
      normalizedStatus === "approved" || normalizedStatus === "partially-returned" || normalizedStatus === "overdue"
        ? `${normalizedStatus} issued borrowed`
        : normalizedStatus === "return-pending"
          ? `${normalizedStatus} return pending`
          : normalizedStatus;
    const haystack = [
      r.request_code,
      r.id,
      r.return_code,
      r.component_name,
      r.component_sku,
      r.component_category,
      statusAliases,
      r.return_status,
      r.approved_by_name,
      r.return_reviewed_by_name,
      ...(r.items || []).flatMap((it) => [it.component_name, it.component_sku, it.component_category, it.status]),
      ...(r.return_history || []).flatMap((ret) => [
        ret.return_code,
        ret.status,
        ret.reviewed_by_name,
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

  const details = selectedReq ? parsePurpose(selectedReq.purpose) : null;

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
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-amber-500/20 text-amber-900 border border-amber-500/30 flex items-center gap-1 w-fit">
            <Clock className="w-3 h-3 text-amber-900" /> Return Pending
          </span>
        );
      case "partially-returned":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-indigo-50 text-indigo-800 border border-indigo-200 flex items-center gap-1 w-fit">
            <RotateCcw className="w-3 h-3" /> Partially Returned
          </span>
        );
      case "return-rejected":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-red-50 text-[#DC2626] border border-red-200 flex items-center gap-1 w-fit">
            <AlertTriangle className="w-3 h-3" /> Return Rejected
          </span>
        );
      case "overdue":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-red-50 text-[#DC2626] border border-red-200 flex items-center gap-1 w-fit">
            <AlertTriangle className="w-3 h-3" /> Overdue
          </span>
        );
      case "approved":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-emerald-500/20 text-emerald-900 border border-emerald-500/30 flex items-center gap-1 w-fit">
            <CheckCircle2 className="w-3 h-3" /> Approved
          </span>
        );
      case "pending":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-amber-500/20 text-amber-900 border border-amber-500/30 flex items-center gap-1 w-fit">
            <Clock className="w-3 h-3" /> Pending
          </span>
        );
      case "rejected":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-rose-500/20 text-rose-900 border border-rose-500/30 flex items-center gap-1 w-fit">
            <AlertTriangle className="w-3 h-3" /> Rejected
          </span>
        );
      case "cancelled":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-gray-100 text-gray-700 border border-gray-300 flex items-center gap-1 w-fit">
            <X className="w-3 h-3" /> Cancelled
          </span>
        );
      case "returned":
        return (
          <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-[#E6F0FF] text-indigo-900 border border-[#60A5FA] flex items-center gap-1 w-fit">
            <RotateCcw className="w-3 h-3" /> Fully Returned
          </span>
        );
      default:
        return null;
    }
  };

  const activeFilterTabs: Array<{ value: NormalizedStudentStatus | "All"; label: string }> = [
    { value: "All", label: "All Active" },
    { value: "pending", label: "Pending" },
    { value: "approved", label: "Approved" },
    { value: "partially-returned", label: "Partially Returned" },
    { value: "return-pending", label: "Return Pending" },
  ];

  return (
    <div className="space-y-4 sm:space-y-6 mobile-page-enter">
      <PageErrorBanner error={syncError} onRetry={retrySync} isRetrying={isSyncLoading} />
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-[#111827] tracking-tight">
            My Requests
          </h1>
          <p className="text-xs text-[#4B5565] mt-0.5">
            Track active requests and borrowed components. Completed or rejected requests move to History.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 sm:gap-3">
          {/* Status Filter Tabs */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
            {activeFilterTabs.map((tab) => (
              <button
                type="button"
                key={tab.value}
                onClick={() => setStatusFilter(tab.value)}
                className={`min-h-[38px] sm:min-h-0 px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === tab.value
                    ? "bg-[#0B1F4A] text-white shadow-sm"
                    : "bg-white text-[#4B5565] hover:text-[#111827] border border-gray-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => navigate("/student/browse")}
            className="min-h-[44px] sm:min-h-0 flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-semibold text-xs transition-colors shrink-0 w-full sm:w-auto"
          >
            + New Request
          </button>
        </div>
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
            placeholder="Search active requests by request ID, component name, code or status..."
            aria-label="Search active requests"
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
            <p className="text-xs font-medium text-[#4B5565] mt-2">Loading active requests...</p>
          </div>
        ) : filteredRequests.length === 0 ? (
          <div className="bg-white rounded-xl border border-[#111827]/8 p-6 text-center space-y-2">
            <ClipboardList className="w-8 h-8 text-[#4B5565] mx-auto" aria-hidden="true" />
            <p className="text-sm font-semibold text-[#111827]">
              {q || statusFilter !== "All" ? "No matching active requests found" : "No active requests"}
            </p>
            <p className="text-xs text-[#4B5565]">
              {q || statusFilter !== "All"
                ? "Try clearing your search or switching the status filter."
                : "All completed, returned, or rejected requests are stored permanently in History."}
            </p>
            <div className="pt-2 flex flex-wrap justify-center gap-2">
              {(q || statusFilter !== "All") && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setStatusFilter("All");
                  }}
                  className="min-h-[44px] px-3.5 py-2 rounded-lg bg-[#EFF6FF] text-[#0B1F4A] text-xs font-semibold"
                >
                  Reset Filters
                </button>
              )}
              <button
                type="button"
                onClick={() => navigate("/student/history")}
                className="min-h-[44px] px-3.5 py-2 rounded-lg border border-gray-200 bg-white text-[#111827] text-xs font-semibold"
              >
                View History
              </button>
            </div>
          </div>
        ) : (
          <>
            {pagedRequests.map((req) => {
              const rowDetails = parsePurpose(req.purpose);
              const qtyInfo = getRequestQuantities(req);
              const normStatus = getNormalizedStudentRequestStatus(req);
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
                      <p className="text-xs text-[#4B5565] mt-0.5 truncate">
                        {req.items && req.items.length > 1
                          ? `${req.items.length} distinct components`
                          : [req.component_sku, req.component_category].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#111827]/6 text-xs">
                    <div>
                      <p className="text-[11px] text-[#4B5565]">Quantity</p>
                      <p className="font-semibold text-[#111827] tabular-nums">
                        {normStatus === "partially-returned" ? `${qtyInfo.remaining} remaining` : qtyInfo.requested}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-[#4B5565]">Borrow Period</p>
                      <p className="font-medium text-[#111827] truncate">
                        {rowDetails.fromDate && rowDetails.toDate
                          ? `${formatDateOnly(rowDetails.fromDate)} – ${formatDateOnly(rowDetails.toDate)}`
                          : formatDateOnly(req.requested_at)}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setDetailReq(req)}
                      className="flex-1 min-h-[42px] px-3 py-2 rounded-xl bg-white hover:bg-[#EFF6FF] text-[#111827] font-semibold text-xs flex items-center justify-center gap-1.5 border border-gray-200 transition-colors"
                    >
                      <Eye className="w-3.5 h-3.5" /> View Details
                    </button>
                    {(normStatus === "approved" || normStatus === "partially-returned" || normStatus === "return-pending" || normStatus === "overdue") && (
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
                itemLabel="active requests"
              />
            </div>
          </>
        )}
      </div>

      {/* Desktop Data Table (>= md) */}
      <div className="hidden md:block bg-white rounded-xl border border-[#111827]/8 shadow-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-white text-[11px] font-bold uppercase tracking-wider text-gray-700">
                <th className="py-4 px-6">Req ID</th>
                <th className="py-4 px-6">Component</th>
                <th className="py-4 px-6">Quantity</th>
                <th className="py-4 px-6">Requested At</th>
                <th className="py-4 px-6">Status</th>
                <th className="py-4 px-6 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-xs">
              {filteredRequests.length === 0 && !mockEngine.getSyncState().hasSyncedOnce && mockEngine.getSyncState().isSyncing ? (
                <tr>
                  <td colSpan={6} className="py-12 px-6 text-center text-gray-700">
                    <div className="flex flex-col items-center gap-2">
                      <div className="w-6 h-6 border-2 border-[#0B1F4A] border-t-transparent rounded-full animate-spin" aria-hidden="true" />
                      <p className="text-xs font-medium text-gray-600">Loading active requests...</p>
                    </div>
                  </td>
                </tr>
              ) : filteredRequests.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 px-6 text-center text-gray-700">
                    <div className="flex flex-col items-center gap-2 max-w-md mx-auto">
                      <ClipboardList className="w-8 h-8 text-[#4B5565]" aria-hidden="true" />
                      <p className="font-semibold text-[#111827]">
                        {q || statusFilter !== "All"
                          ? "No matching active requests found"
                          : "No active requests"}
                      </p>
                      <p className="text-xs text-gray-600">
                        {q || statusFilter !== "All"
                          ? "Try clearing your search or switching the status filter."
                          : "All completed, returned, or rejected requests are stored permanently in History."}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                        {(q || statusFilter !== "All") && (
                          <button
                            type="button"
                            onClick={() => {
                              setSearchQuery("");
                              setStatusFilter("All");
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#EFF6FF] text-[#0B1F4A] text-xs font-semibold hover:bg-[#DBEAFE] transition-colors"
                          >
                            <X className="w-3.5 h-3.5" aria-hidden="true" /> Reset Filters
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => navigate("/student/history")}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 bg-white text-[#111827] text-xs font-semibold hover:bg-gray-50 transition-colors"
                        >
                          View History
                        </button>
                      </div>
                    </div>
                  </td>
                </tr>
              ) : (
                pagedRequests.map((req) => {
                  const rowDetails = parsePurpose(req.purpose);
                  const qtyInfo = getRequestQuantities(req);
                  const normStatus = getNormalizedStudentRequestStatus(req);
                  return (
                    <tr
                      key={req.id}
                      className="hover:bg-gray-50/70 transition-colors"
                    >
                      <td className="py-4 px-6 font-mono font-bold text-indigo-900">
                        {req.request_code}
                      </td>
                      <td className="py-4 px-6">
                        <div className="flex flex-wrap items-center gap-3">
                          <ComponentImage
                            src={req.component_image}
                            name={req.component_name || "Component"}
                            className="w-8 h-8 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB] shrink-0"
                            imgClassName="w-full h-full object-contain"
                            textClassName="text-[8px] font-semibold text-[#334155] line-clamp-2"
                          />
                          <div>
                            <p className="font-bold text-[#111827]">
                              {req.items && req.items.length > 1
                                ? `${req.items[0].component_name || req.component_name} (+${req.items.length - 1} more)`
                                : req.component_name}
                            </p>
                            <p className="text-[10px] text-gray-700">
                              {req.items && req.items.length > 1
                                ? `${req.items.length} distinct components`
                                : [req.component_sku, req.component_category].filter(Boolean).join(" · ")}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-4 px-6 font-semibold text-[#111827]">
                        <div>
                          {normStatus === "partially-returned"
                            ? `${qtyInfo.remaining} remaining`
                            : qtyInfo.requested}
                        </div>
                        {qtyInfo.returned > 0 && (
                          <div className="text-[10px] text-emerald-700 font-normal">
                            {qtyInfo.returned} of {qtyInfo.approved} returned
                          </div>
                        )}
                      </td>
                      <td className="py-4 px-6 text-gray-700">
                        <div>{formatTimestamp(req.requested_at)}</div>
                        <div className="text-[10px] text-indigo-900 mt-0.5 font-semibold">
                          Period:{" "}
                          {rowDetails.fromDate && rowDetails.toDate
                            ? `${formatDateOnly(rowDetails.fromDate)} to ${formatDateOnly(rowDetails.toDate)}`
                            : "N/A"}
                        </div>
                      </td>
                      <td className="py-4 px-6">{renderStatusBadge(req)}</td>
                      <td className="py-4 px-6 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            onClick={() => setDetailReq(req)}
                            className="px-2.5 py-1.5 rounded-xl bg-white hover:bg-[#E6F0FF] text-[#111827] hover:text-[#111827] font-semibold text-[11px] flex items-center gap-1 border border-gray-200 transition-colors"
                          >
                            <Eye className="w-3.5 h-3.5" /> View
                          </button>
                          {(normStatus === "approved" || normStatus === "partially-returned" || normStatus === "return-pending" || normStatus === "overdue") && (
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
          itemLabel="active requests"
        />
      </div>

      {/* Request Details Timeline Modal */}
      {selectedReq && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]">
          <div className="w-full max-w-lg bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-3">
              <div>
                <h3 className="text-sm font-bold text-[#111827] flex items-center gap-2">
                  <FileText className="w-4 h-4 text-blue-900" /> Request
                  Details ({selectedReq.request_code})
                </h3>
                <p className="text-[11px] text-gray-700">
                  Transaction log and approval timeline
                </p>
              </div>
              <button
                onClick={() => setSelectedReq(null)}
                className="p-1 rounded-xl text-gray-700 hover:text-[#111827]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-4 p-4 rounded-2xl bg-white border border-white/5">
                <div>
                  <p className="text-gray-700 text-[10px]">Component Name</p>
                  <p className="font-bold text-[#111827]">
                    {selectedReq.component_name}
                  </p>
                </div>
                <div>
                  <p className="text-gray-700 text-[10px]">Quantity</p>
                  <p className="font-bold text-[#111827]">
                    {selectedReq.quantity} units
                  </p>
                </div>
                <div>
                  <p className="text-gray-700 text-[10px]">Status</p>
                  <div className="mt-1">{renderStatusBadge(selectedReq)}</div>
                </div>
                <div>
                  <p className="text-gray-700 text-[10px]">Project Guide</p>
                  <p className="font-bold text-[#111827]">
                    {details?.projectGuide || "N/A"}
                  </p>
                </div>
                <div className="col-span-2">
                  <p className="text-gray-700 text-[10px]">
                    Project Purpose / Topic
                  </p>
                  <p className="font-bold text-[#111827]">
                    {details?.purpose || selectedReq.purpose}
                  </p>
                </div>
                <div>
                  <p className="text-gray-700 text-[10px]">From Date</p>
                  <p className="font-bold text-[#111827]">
                    {details?.fromDate
                      ? formatDateOnly(details.fromDate)
                      : "N/A"}
                  </p>
                </div>
                <div>
                  <p className="text-gray-700 text-[10px]">To Date</p>
                  <p className="font-bold text-[#111827]">
                    {details?.toDate ? formatDateOnly(details.toDate) : "N/A"}
                  </p>
                </div>
                <div className="col-span-2">
                  <p className="text-gray-700 text-[10px]">
                    Description & Hardware Notes
                  </p>
                  <p className="font-bold text-[#111827] whitespace-pre-wrap">
                    {details?.description || "N/A"}
                  </p>
                </div>
              </div>

              {/* Faculty Approval Information */}
              <ApprovalInfoSection request={selectedReq} />

              {/* Workflow timeline */}
              <div className="space-y-3 pt-2">
                <p className="text-[10px] font-bold uppercase tracking-wider text-gray-700">
                  Workflow Timeline
                </p>

                <div className="flex items-start gap-3">
                  <div className="w-6 h-6 rounded-full bg-[#E6F0FF] text-blue-900 flex items-center justify-center shrink-0 border border-[#60A5FA]">
                    1
                  </div>
                  <div>
                    <p className="font-bold text-[#111827]">Submitted by Student</p>
                    <p className="text-[10px] text-gray-700">
                      {formatTimestamp(selectedReq.requested_at)}
                    </p>
                  </div>
                </div>

                {selectedReq.approved_at && (
                  <div className="flex items-start gap-3">
                    <div className="w-6 h-6 rounded-full bg-emerald-500/20 text-emerald-900 flex items-center justify-center shrink-0 border border-emerald-500/30">
                      2
                    </div>
                    <div>
                      <p className="font-bold text-[#111827]">
                        Approved by Faculty (
                        {selectedReq.approved_by_name || selectedReq.approver_name || "Lab Faculty"})
                      </p>
                      <p className="text-[10px] text-gray-700">
                        {formatTimestamp(selectedReq.approved_at)}
                      </p>
                      {selectedReq.rejection_reason && (
                        <p className="text-[10px] text-emerald-900 mt-0.5">
                          Remark:{" "}
                          <span className="italic">
                            "{selectedReq.rejection_reason}"
                          </span>
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {selectedReq.return_requested_at && (
                  <div className="flex items-start gap-3">
                    <div className="w-6 h-6 rounded-full bg-amber-500/20 text-amber-900 flex items-center justify-center shrink-0 border border-amber-500/30">
                      3
                    </div>
                    <div>
                      <p className="font-bold text-[#111827]">
                        Return Requested by Student
                      </p>
                      <p className="text-[10px] text-gray-700">
                        {formatTimestamp(selectedReq.return_requested_at)}
                      </p>
                      {selectedReq.return_condition && (
                        <p className="text-[10px] text-[#111827] mt-0.5">
                          Reported Condition:{" "}
                          <span className="text-amber-900 font-semibold">
                            {selectedReq.return_condition}
                          </span>
                        </p>
                      )}
                      {selectedReq.return_description && (
                        <p className="text-[10px] text-gray-700 mt-0.5">
                          Description:{" "}
                          <span className="text-[#111827] italic">
                            "{selectedReq.return_description}"
                          </span>
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {selectedReq.returned_at && (
                  <div className="flex items-start gap-3">
                    <div className="w-6 h-6 rounded-full bg-[#E6F0FF] text-blue-900 flex items-center justify-center shrink-0 border border-[#60A5FA]">
                      4
                    </div>
                    <div>
                      <p className="font-bold text-[#111827]">
                        Returned & Inspected ({selectedReq.return_condition})
                      </p>
                      <p className="text-[10px] text-gray-700">
                        {formatTimestamp(selectedReq.returned_at)}
                      </p>
                      <div className="mt-1 space-y-0.5 p-2 rounded-xl bg-white border border-white/5 text-[10px]">
                        <p className="text-gray-700">
                          Missing Accessories/Parts:{" "}
                          <span className="text-rose-900 font-semibold">
                            {selectedReq.return_missing_details || "None"}
                          </span>
                        </p>
                        <p className="text-gray-700">
                          Damaged Parts/Pins:{" "}
                          <span className="text-rose-900 font-semibold">
                            {selectedReq.return_damaged_details || "None"}
                          </span>
                        </p>
                        <p className="text-gray-700">
                          Remarks:{" "}
                          <span className="text-[#111827] font-semibold">
                            {selectedReq.return_remarks || "None"}
                          </span>
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="pt-3 border-t border-[#E5E7EB] flex items-center justify-end gap-3">
              {selectedReq.status === "approved" && (
                <button
                  onClick={() => handleDownloadReceipt(selectedReq)}
                  className="px-4 py-2 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-bold text-xs flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" /> Download PDF Receipt
                </button>
              )}
              <button
                onClick={() => setSelectedReq(null)}
                className="px-4 py-2 rounded-xl bg-white text-[#111827] text-xs"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      <RequestDetailsModal
        request={detailReq}
        onClose={() => setDetailReq(null)}
        canReview={false}
      />
    </div>
  );
};
