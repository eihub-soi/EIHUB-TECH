import React, { useCallback, useEffect, useRef, useState } from "react";
import { ComponentImage } from "./ComponentImage";
import { mockEngine } from "../../services/mockEngine";
import { useAuth } from "../../contexts/AuthContext";
import { BorrowRequest } from "../../types";
import {
  extractDueDate,
  getReturnLifecycleStatus,
  parsePurpose,
  ReturnLifecycleStatus,
} from "../../utils/purposeParser";
import { formatDateOnly, formatTimestamp, parseUTCDate } from "../../utils/timestamp";
import { ConfirmDialog } from "./ConfirmDialog";
import { PaginationBar } from "./PaginationBar";
import { StudentPhoneLink } from "./StudentPhoneLink";
import { ReturnApprovalInfoSection } from "./ReturnApprovalInfoSection";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { usePagination } from "../../hooks/usePagination";
import { useRealtimeSubscription } from "../../hooks/useRealtimeSubscription";
import { toast } from "sonner";
import {
  AlertCircle,
  Boxes,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  RefreshCw,
  RotateCcw,
  Search,
  X,
  XCircle,
} from "lucide-react";

interface ReturnRequestsPanelProps {
  mode: "faculty" | "admin";
  title?: string;
  subtitle?: string;
  compactHeader?: boolean;
}

type FilterTab = "all" | ReturnLifecycleStatus;

const STATUS_PRIORITY: Record<ReturnLifecycleStatus, number> = {
  pending: 0,
  approved: 1,
  rejected: 2,
  completed: 3,
};

function getPartialReturnLifecycleStatus(req: BorrowRequest): ReturnLifecycleStatus {
  const st = (req.return_record_status || req.return_status || req.status || "pending").toLowerCase();
  if (st === "approved" || st === "completed") return "completed";
  if (st === "rejected") return "rejected";
  return "pending";
}

function isAlreadyProcessedError(err: unknown): boolean {
  const msg = String((err as { message?: unknown })?.message || err || "").toLowerCase();
  return msg.includes("already processed") || msg.includes("only pending");
}

export const ReturnRequestsPanel: React.FC<ReturnRequestsPanelProps> = ({
  mode,
  title = "Student Return Requests",
  subtitle = "Review student return submissions, verify physical inspection condition, and update cabinet stock",
  compactHeader = false,
}) => {
  const { user, isAuthReady, isLoading: isAuthLoading } = useAuth();
  const [requests, setRequests] = useState<BorrowRequest[]>(() => mockEngine.getRequests());
  const [partialReturnRecords, setPartialReturnRecords] = useState<BorrowRequest[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<FilterTab>("all");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [hasLoadedReturns, setHasLoadedReturns] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const refreshInFlightRef = useRef<Promise<void> | null>(null);

  // Modals & Action state
  const [detailReq, setDetailReq] = useState<BorrowRequest | null>(null);
  const [detailOriginalReq, setDetailOriginalReq] = useState<BorrowRequest | null>(null);
  const [inspectReq, setInspectReq] = useState<BorrowRequest | null>(null);

  useEscapeKey(() => {
    setDetailReq(null);
    setDetailOriginalReq(null);
  }, !!detailReq);
  useEscapeKey(() => setInspectReq(null), !!inspectReq);
  const [reviewAction, setReviewAction] = useState<{
    type: "approve" | "reject";
    req: BorrowRequest;
  } | null>(null);

  const [inspectionCondition, setInspectionCondition] = useState(
    "Good Working Condition - Restocked to Cabinet",
  );
  const [missingDetails, setMissingDetails] = useState("");
  const [damagedDetails, setDamagedDetails] = useState("");
  const [remarks, setRemarks] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const refreshFromServer = useCallback(async (silent = false) => {
    if (!isAuthReady || isAuthLoading || !user) {
      if (!silent) {
        setIsRefreshing(true);
      }
      return;
    }
    if (refreshInFlightRef.current) {
      return refreshInFlightRef.current;
    }
    if (!silent) {
      setIsRefreshing(true);
    }
    setSyncError(null);
    const run = (async () => {
      try {
        const [_, returnRows] = await Promise.all([
          mockEngine.syncWithD1(true),
          mockEngine.fetchReturnRequests(),
        ]);
        const engineErr = mockEngine.getSyncState().lastSyncError;
        if (engineErr) {
          setSyncError(engineErr);
        }
        setRequests(mockEngine.getRequests());
        setPartialReturnRecords(returnRows.filter((r) => r.is_partial_return_record));
        setHasLoadedReturns(true);
      } catch (err: any) {
        if (!silent) {
          setSyncError(err?.message || "Failed to refresh return requests");
        }
      } finally {
        refreshInFlightRef.current = null;
        if (!silent) {
          setIsRefreshing(false);
        }
      }
    })();
    refreshInFlightRef.current = run;
    return run;
  }, [isAuthReady, isAuthLoading, user]);

  useEffect(() => {
    if (!detailReq) {
      setDetailOriginalReq(null);
      return;
    }
    const targetId = detailReq.original_request_id || detailReq.id;
    let active = true;
    mockEngine
      .fetchRequestDetail(targetId)
      .then((full) => {
        if (active) setDetailOriginalReq(full);
      })
      .catch(() => {
        // Fallback to detailReq fields already present
      });
    return () => {
      active = false;
    };
  }, [detailReq]);

  useEffect(() => {
    setRequests(mockEngine.getRequests());
    if (!isAuthReady || isAuthLoading || !user) {
      setIsRefreshing(true);
      return;
    }
    void refreshFromServer(false);

    const unsubscribe = mockEngine.subscribe(() => {
      setRequests(mockEngine.getRequests());
    });
    const onFocus = () => {
      if (isAuthReady && !isAuthLoading && user) {
        void refreshFromServer(true);
      }
    };
    window.addEventListener("focus", onFocus);

    return () => {
      unsubscribe();
      window.removeEventListener("focus", onFocus);
    };
  }, [refreshFromServer, isAuthReady, isAuthLoading, user]);

  useRealtimeSubscription(["returns", "requests"], () => {
    if (isAuthReady && !isAuthLoading && user) {
      void refreshFromServer(true);
    }
  });

  const partialParentIds = new Set(
    partialReturnRecords
      .map((r) => r.original_request_id)
      .filter((id): id is string => Boolean(id)),
  );

  const mappedPartialItems: Array<{ req: BorrowRequest; returnStatus: ReturnLifecycleStatus }> =
    partialReturnRecords.map((req) => ({
      req,
      returnStatus: getPartialReturnLifecycleStatus(req),
    }));

  const legacyReturnItems = hasLoadedReturns
    ? requests
        .filter((req) => {
          if (partialParentIds.has(req.id)) return false;
          const st = (req.status || "").toLowerCase();
          return st !== "return-pending" && st !== "partially-returned";
        })
        .map((req) => ({
          req,
          returnStatus: getReturnLifecycleStatus(req),
        }))
        .filter(
          (entry): entry is { req: BorrowRequest; returnStatus: ReturnLifecycleStatus } =>
            entry.returnStatus !== null,
        )
    : [];

  const allReturnItems = [...mappedPartialItems, ...legacyReturnItems].sort((a, b) => {
    const prioDiff = STATUS_PRIORITY[a.returnStatus] - STATUS_PRIORITY[b.returnStatus];
    if (prioDiff !== 0) return prioDiff;
    const dateA = parseUTCDate(a.req.return_requested_at || a.req.requested_at || a.req.created_at).getTime();
    const dateB = parseUTCDate(b.req.return_requested_at || b.req.requested_at || b.req.created_at).getTime();
    return dateB - dateA;
  });

  const counts = {
    all: allReturnItems.length,
    pending: allReturnItems.filter((x) => x.returnStatus === "pending").length,
    approved: allReturnItems.filter((x) => x.returnStatus === "approved").length,
    rejected: allReturnItems.filter((x) => x.returnStatus === "rejected").length,
    completed: allReturnItems.filter((x) => x.returnStatus === "completed").length,
  };

  const q = searchQuery.trim().toLowerCase();
  const filteredItems = allReturnItems.filter(({ req, returnStatus }) => {
    if (statusFilter !== "all" && returnStatus !== statusFilter) return false;
    if (!q) return true;
    const studentIdStr = (req.student_register_no || req.student_id || "").toLowerCase();
    return (
      (req.return_code || "").toLowerCase().includes(q) ||
      (req.original_request_code || "").toLowerCase().includes(q) ||
      (req.request_code || "").toLowerCase().includes(q) ||
      (req.id || "").toLowerCase().includes(q) ||
      (req.student_name || "").toLowerCase().includes(q) ||
      studentIdStr.includes(q) ||
      (req.component_name || "").toLowerCase().includes(q) ||
      (req.component_category || "").toLowerCase().includes(q) ||
      Boolean(req.return_items?.some((ri) => (ri.component_name || "").toLowerCase().includes(q)))
    );
  });

  const {
    currentPage,
    totalPages,
    totalItems,
    pageSize,
    pageItems: pagedReturnItems,
    goPrev,
    goNext,
  } = usePagination(filteredItems, [statusFilter, q]);

  const handleConfirmReviewAction = async (inputRemarks?: string) => {
    if (!reviewAction || isSubmitting) return;
    setIsSubmitting(true);
    try {
      const reviewerId = user?.id || (mode === "admin" ? "usr-admin-1" : "usr-faculty-1");
      if (reviewAction.req.is_partial_return_record && reviewAction.req.return_record_id) {
        const targetRetId = reviewAction.req.return_record_id;
        const nextReturnStatus = reviewAction.type === "approve" ? "completed" : "rejected";
        if (reviewAction.type === "approve") {
          await mockEngine.approvePartialReturn(
            targetRetId,
            inputRemarks || "Return approved and inventory restocked",
          );
          toast.success(
            `Approved ${reviewAction.req.return_code || "return"} (${reviewAction.req.original_request_code || reviewAction.req.request_code}). Inventory stock updated.`,
          );
        } else {
          await mockEngine.rejectPartialReturn(
            targetRetId,
            inputRemarks || "Return request rejected during review",
          );
          toast.success(
            `Rejected ${reviewAction.req.return_code || "return"} (${reviewAction.req.original_request_code || reviewAction.req.request_code}).`,
          );
        }
        setPartialReturnRecords((prev) =>
          prev.map((rec) =>
            rec.return_record_id === targetRetId || rec.id === targetRetId
              ? { ...rec, return_status: nextReturnStatus, status: nextReturnStatus === "completed" ? "returned" : "return-rejected" }
              : rec,
          ),
        );
        void refreshFromServer(true).catch(() => {});
      } else if (reviewAction.type === "approve") {
        await mockEngine.approveReturnRequest(
          reviewAction.req.id,
          reviewerId,
          inputRemarks || "Return approved for physical inspection",
        );
        toast.success(`Approved return request ${reviewAction.req.request_code}. Ready for physical verification.`);
      } else {
        await mockEngine.rejectReturnRequest(
          reviewAction.req.id,
          reviewerId,
          inputRemarks || "Return request rejected during review",
        );
        toast.success(`Rejected return request ${reviewAction.req.request_code}.`);
      }
      setRequests(mockEngine.getRequests());
      setReviewAction(null);
      setDetailReq(null);
    } catch (err: any) {
      if (isAlreadyProcessedError(err)) {
        setReviewAction(null);
        setDetailReq(null);
        await refreshFromServer().catch(() => {});
        toast.info("This return request was already processed. Synced latest status from server.");
      } else {
        toast.error(err?.message || `Failed to ${reviewAction.type} return request`);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmInspectComplete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectReq || isSubmitting) return;
    setIsSubmitting(true);
    try {
      const reviewerId = user?.id || (mode === "admin" ? "usr-admin-1" : "usr-faculty-1");
      const inspectRow = inspectReq as BorrowRequest & {
        is_partial_return?: boolean;
        is_partial_return_record?: boolean;
        return_record_id?: string;
        original_request_code?: string;
      };
      const condLower = inspectionCondition.toLowerCase();
      const shouldRestock = !(
        condLower.includes("damaged") ||
        condLower.includes("missing") ||
        condLower.includes("lost") ||
        Boolean(damagedDetails.trim()) ||
        Boolean(missingDetails.trim())
      );
      if (inspectRow.is_partial_return_record || (inspectRow.is_partial_return && inspectRow.return_record_id)) {
        const retRecordId = inspectRow.return_record_id || inspectRow.id;
        const inspectNote = [
          inspectionCondition ? `Condition: ${inspectionCondition}` : "",
          missingDetails ? `Missing: ${missingDetails}` : "",
          damagedDetails ? `Damaged: ${damagedDetails}` : "",
          remarks || (shouldRestock ? "Return approved & restocked" : "Return accepted without restocking"),
        ]
          .filter(Boolean)
          .join(" | ");
        await mockEngine.approvePartialReturn(retRecordId, inspectNote, {
          restock: shouldRestock,
          condition: inspectionCondition,
        });
        setPartialReturnRecords((prev) =>
          prev.map((rec) =>
            rec.return_record_id === retRecordId || rec.id === retRecordId
              ? { ...rec, return_status: "completed", status: "returned" }
              : rec,
          ),
        );
        void refreshFromServer(true).catch(() => {});
      } else {
        await mockEngine.processReturnComponent(
          inspectReq.id,
          reviewerId,
          inspectionCondition,
          missingDetails,
          damagedDetails,
          remarks,
        );
      }
      toast.success(
        shouldRestock
          ? `Completed return for ${inspectRow.original_request_code || inspectReq.request_code} (${inspectReq.component_name}). Inventory stock restored.`
          : `Completed return for ${inspectRow.original_request_code || inspectReq.request_code} (${inspectReq.component_name}) without restocking damaged/missing items.`,
      );
      setRequests(mockEngine.getRequests());
      setInspectReq(null);
      setMissingDetails("");
      setDamagedDetails("");
      setRemarks("");
    } catch (err: any) {
      if (isAlreadyProcessedError(err)) {
        setInspectReq(null);
        setDetailReq(null);
        await refreshFromServer().catch(() => {});
        toast.info("This return request was already processed. Synced latest status from server.");
      } else {
        toast.error(err?.message || "Failed to complete physical return");
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const renderStatusBadge = (st: ReturnLifecycleStatus) => {
    switch (st) {
      case "pending":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-amber-50 text-[#B45309] border border-amber-200">
            <Clock className="w-3 h-3" aria-hidden="true" /> Pending
          </span>
        );
      case "approved":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-[#EFF6FF] text-[#1D4ED8] border border-blue-200">
            <CheckCircle2 className="w-3 h-3" aria-hidden="true" /> Approved
          </span>
        );
      case "rejected":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-red-50 text-[#DC2626] border border-red-200">
            <XCircle className="w-3 h-3" aria-hidden="true" /> Rejected
          </span>
        );
      case "completed":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-emerald-50 text-[#16A34A] border border-emerald-200">
            <Check className="w-3 h-3" aria-hidden="true" /> Completed
          </span>
        );
    }
  };

  const tabs: { key: FilterTab; label: string }[] = [
    { key: "all", label: "All" },
    { key: "pending", label: "Pending" },
    { key: "approved", label: "Approved" },
    { key: "rejected", label: "Rejected" },
    { key: "completed", label: "Completed" },
  ];

  return (
    <section className="space-y-4">
      {/* Header & Refresh */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            {compactHeader ? (
              <h2 className="text-lg font-semibold text-[#111827] tracking-tight">{title}</h2>
            ) : (
              <h1 className="text-2xl font-semibold text-[#111827] tracking-tight">{title}</h1>
            )}
            {counts.pending > 0 && (
              <span className="px-2.5 py-0.5 rounded-md text-xs font-mono font-semibold bg-amber-50 text-[#B45309] border border-amber-200 tabular-nums">
                {counts.pending} Pending
              </span>
            )}
          </div>
          <p className="text-xs text-[#4B5565] mt-0.5">{subtitle}</p>
        </div>

        <button
          type="button"
          onClick={() => void refreshFromServer(false)}
          disabled={isRefreshing}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-[#111827]/12 hover:bg-[#ECEFF3] text-xs font-medium text-[#111827] transition-colors disabled:opacity-50 self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin" : ""}`} aria-hidden="true" />
          <span>{isRefreshing ? "Syncing..." : "Refresh Queue"}</span>
        </button>
      </div>

      {syncError && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-[#DC2626] flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            {syncError}
          </span>
          <button
            type="button"
            onClick={() => void refreshFromServer(false)}
            className="font-semibold underline hover:no-underline shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Search & Status Tabs */}
      <div className="p-4 rounded-xl bg-white border border-[#111827]/8 shadow-card flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-[#4B5565] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by student name, ID, component, or request code..."
            aria-label="Search return requests"
            className="w-full pl-9 pr-4 py-2 rounded-lg glass-input text-xs"
          />
        </div>

        <div className="flex items-center gap-1.5 flex-wrap" role="tablist" aria-label="Filter return requests by status">
          {tabs.map((tab) => {
            const active = statusFilter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStatusFilter(tab.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors inline-flex items-center gap-1.5 ${
                  active
                    ? "bg-[#0B1F4A] text-white"
                    : "bg-[#F6F7F9] text-[#4B5565] hover:bg-[#ECEFF3] hover:text-[#111827]"
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`font-mono text-[11px] tabular-nums ${
                    active ? "text-white/80" : "text-[#4B5565]"
                  }`}
                >
                  {counts[tab.key]}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Mobile Return Requests Cards (< md) */}
      <div className="md:hidden space-y-3">
        {filteredItems.length === 0 ? (
          <div className="bg-white rounded-xl border border-[#111827]/8 p-6 text-center space-y-2">
            <CheckCircle2 className="w-9 h-9 text-[#16A34A] mx-auto opacity-70" aria-hidden="true" />
            <p className="font-semibold text-[#111827] text-sm">No Return Requests Match Filter</p>
            <p className="text-xs text-[#4B5565]">
              Submitted student return requests will appear here automatically.
            </p>
          </div>
        ) : (
          <>
            {pagedReturnItems.map(({ req, returnStatus }) => (
              <div
                key={req.id}
                className="bg-white rounded-xl border border-[#111827]/8 p-3.5 shadow-card space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-[#0B1F4A] tabular-nums">
                    {req.return_code || req.request_code}
                  </span>
                  {renderStatusBadge(returnStatus)}
                </div>

                <div>
                  <p className="text-sm font-semibold text-[#111827]">
                    {req.student_name || "Unknown Student"}
                  </p>
                  {req.student_register_no && (
                    <p className="font-mono text-xs text-[#4B5565] tabular-nums">
                      {req.student_register_no}
                    </p>
                  )}
                </div>

                <div className="text-xs text-[#4B5565] bg-[#F6F7F9] rounded-lg p-2.5 space-y-1">
                  {req.return_items && req.return_items.length > 0 ? (
                    req.return_items.map((ri) => (
                      <div key={ri.id} className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[#111827] truncate">
                          {ri.component_name || req.component_name}
                        </span>
                        <span className="font-mono font-semibold text-[#0B1F4A] shrink-0">
                          ×{ri.return_qty}
                        </span>
                      </div>
                    ))
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[#111827] truncate">
                        {req.component_name || "Lab Component"}
                      </span>
                      <span className="font-mono font-semibold text-[#0B1F4A] shrink-0">
                        ×{req.quantity}
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setDetailReq(req)}
                    className="min-h-[44px] px-3 py-1.5 rounded-lg border border-[#111827]/12 bg-white text-[#111827] text-xs font-medium inline-flex items-center justify-center gap-1"
                  >
                    <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Details</span>
                  </button>
                  {(returnStatus === "pending" || returnStatus === "approved") && (
                    <>
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => {
                          setInspectReq(req);
                          setInspectionCondition("Good Working Condition - Restocked to Cabinet");
                          setMissingDetails("");
                          setDamagedDetails("");
                          setRemarks("");
                        }}
                        className="flex-1 min-h-[44px] px-3 py-1.5 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-semibold inline-flex items-center justify-center gap-1 disabled:opacity-50"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Restock</span>
                      </button>
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => setReviewAction({ type: "reject", req })}
                        className="min-h-[44px] px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 text-[#DC2626] text-xs font-medium inline-flex items-center justify-center gap-1 disabled:opacity-50"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Reject</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
            <div className="rounded-xl bg-white border border-[#111827]/8 shadow-card overflow-hidden">
              <PaginationBar
                currentPage={currentPage}
                totalPages={totalPages}
                totalItems={totalItems}
                pageSize={pageSize}
                onPrev={goPrev}
                onNext={goNext}
                itemLabel="return requests"
              />
            </div>
          </>
        )}
      </div>

      {/* Return Requests Table (>= md) */}
      <div className="hidden md:block bg-white rounded-xl border border-[#111827]/8 shadow-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#111827]/8 bg-[#F6F7F9] text-[11px] font-semibold uppercase tracking-wider text-[#4B5565]">
                <th scope="col" className="py-3 px-4">Req ID</th>
                <th scope="col" className="py-3 px-4">Student</th>
                <th scope="col" className="py-3 px-4">Component &amp; Qty</th>
                <th scope="col" className="py-3 px-4">Dates</th>
                <th scope="col" className="py-3 px-4">Student Remarks</th>
                <th scope="col" className="py-3 px-4">Status</th>
                <th scope="col" className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#111827]/6 text-xs">
              {filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-[#4B5565]">
                    <CheckCircle2 className="w-9 h-9 text-[#16A34A] mx-auto mb-2 opacity-70" aria-hidden="true" />
                    <p className="font-semibold text-[#111827] text-sm">
                      No Return Requests Match Filter
                    </p>
                    <p className="text-xs text-[#4B5565] mt-1">
                      Submitted student return requests will appear here automatically.
                    </p>
                  </td>
                </tr>
              ) : (
                pagedReturnItems.map(({ req, returnStatus }) => (
                  <tr key={req.id} className="hover:bg-[#F6F7F9]/70 transition-colors align-top">
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <span className="font-mono font-semibold text-[#0B1F4A] tabular-nums block">
                        {req.return_code || req.request_code}
                      </span>
                      <span className="font-mono text-[10px] text-[#4B5565]">
                        {req.original_request_code ? `Orig: ${req.original_request_code}` : `#${req.id.slice(0, 8)}`}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 min-w-[170px]">
                      <p className="font-semibold text-[#111827]">
                        {req.student_name || "Unknown Student"}
                      </p>
                      {req.student_register_no && (
                        <p className="font-mono text-[11px] text-[#4B5565] tabular-nums">
                          {req.student_register_no}
                        </p>
                      )}
                      {(req.student_department || req.student_year) && (
                        <p className="text-[11px] text-[#4B5565] mt-0.5">
                          {[req.student_department, req.student_year].filter(Boolean).join(" · ")}
                        </p>
                      )}
                    </td>
                    <td className="py-3.5 px-4 min-w-[240px]">
                      <div className="flex items-start gap-2.5">
                        <ComponentImage
                          src={req.component_image}
                          name={req.component_name || "Component"}
                          className="w-8 h-8 rounded-lg border border-[#111827]/8 bg-[#F6F7F9] shrink-0 mt-0.5"
                          imgClassName="w-full h-full object-contain"
                          textClassName="text-[8px] font-semibold text-[#334155] line-clamp-2"
                        />
                        <div className="min-w-0 space-y-1.5">
                          {req.return_items && req.return_items.length > 0 ? (
                            req.return_items.map((ri) => (
                              <div key={ri.id} className="text-[11px] leading-snug">
                                <p className="font-semibold text-[#111827]">
                                  {ri.component_name || req.component_name || "Lab Component"}{" "}
                                  <span className="font-mono text-[#0B1F4A] tabular-nums">
                                    ×{ri.return_qty}
                                  </span>
                                </p>
                                <p className="text-[10px] text-[#4B5565]">
                                  {ri.component_category || "Lab Hardware"} · Issued: {ri.issued_qty ?? "—"} · Prev: {ri.previously_returned_qty ?? 0} · Outst: {ri.outstanding_qty ?? "—"}
                                </p>
                              </div>
                            ))
                          ) : (
                            <>
                              <p className="font-semibold text-[#111827]">
                                {req.component_name || "Lab Component"}{" "}
                                <span className="font-mono text-[#0B1F4A] tabular-nums">
                                  ×{req.quantity}
                                </span>
                              </p>
                              <p className="text-[11px] text-[#4B5565]">
                                {req.component_category || "Lab Hardware"}
                              </p>
                            </>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap space-y-0.5 text-[11px]">
                      <p className="text-[#111827]">
                        <span className="text-[#4B5565]">Submitted:</span>{" "}
                        <span className="font-mono tabular-nums">
                          {req.return_requested_at ? formatDateOnly(req.return_requested_at) : "—"}
                        </span>
                      </p>
                      <p className="text-[#4B5565]">
                        <span className="text-[#4B5565]">Due Date:</span>{" "}
                        <span className="font-mono tabular-nums">
                          {(() => {
                            const due = extractDueDate(req);
                            return due ? formatDateOnly(due) : "—";
                          })()}
                        </span>
                      </p>
                      {req.approved_at && (
                        <p className="text-[#4B5565]">
                          Issued:{" "}
                          <span className="font-mono tabular-nums">
                            {formatDateOnly(req.approved_at)}
                          </span>
                        </p>
                      )}
                    </td>
                    <td className="py-3.5 px-4 max-w-[230px]">
                      <p className="font-medium text-[#111827] truncate" title={req.return_condition}>
                        {req.return_condition || "Good Working Condition"}
                      </p>
                      {req.return_description && (
                        <p className="text-[11px] text-[#4B5565] truncate" title={req.return_description}>
                          {req.return_description}
                        </p>
                      )}
                      {req.return_remarks && (
                        <p className="text-[11px] text-[#1D4ED8] mt-0.5 truncate" title={req.return_remarks}>
                          Staff note: {req.return_remarks}
                        </p>
                      )}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      {renderStatusBadge(returnStatus)}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setDetailReq(req)}
                          title="View return details"
                          className="px-2.5 py-1.5 rounded-lg border border-[#111827]/12 bg-white hover:bg-[#ECEFF3] text-[#111827] text-xs font-medium inline-flex items-center gap-1 transition-colors"
                        >
                          <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                          <span className="hidden xl:inline">Details</span>
                        </button>

                        {returnStatus === "pending" && (
                          <button
                            type="button"
                            disabled={isSubmitting}
                            onClick={() => setReviewAction({ type: "approve", req })}
                            title="Approve return request"
                            className="px-2.5 py-1.5 rounded-lg bg-[#EFF6FF] border border-blue-200 hover:bg-[#0B1F4A] hover:text-white text-[#0B1F4A] text-xs font-medium inline-flex items-center gap-1 transition-colors disabled:opacity-50"
                          >
                            <Check className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Approve</span>
                          </button>
                        )}

                        {(returnStatus === "pending" || returnStatus === "approved") && (
                          <>
                            <button
                              type="button"
                              disabled={isSubmitting}
                              onClick={() => {
                                setInspectReq(req);
                                setInspectionCondition("Good Working Condition - Restocked to Cabinet");
                                setMissingDetails("");
                                setDamagedDetails("");
                                setRemarks("");
                              }}
                              title="Verify physical receipt and restore inventory stock"
                              className="px-2.5 py-1.5 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-semibold inline-flex items-center gap-1 transition-colors disabled:opacity-50"
                            >
                              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Restock</span>
                            </button>
                            <button
                              type="button"
                              disabled={isSubmitting}
                              onClick={() => setReviewAction({ type: "reject", req })}
                              title="Reject return request"
                              className="px-2.5 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-[#DC2626] hover:text-white text-[#DC2626] text-xs font-medium inline-flex items-center gap-1 transition-colors disabled:opacity-50"
                            >
                              <X className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Reject</span>
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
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
          itemLabel="return requests"
        />
      </div>

      {/* View Return Details Modal */}
      {detailReq && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]">
          <div className="w-full max-w-lg bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#111827]/8 pb-3">
              <div>
                <h3 className="text-base font-semibold text-[#111827]">
                  Return Details ·{" "}
                  <span className="font-mono text-[#0B1F4A]">
                    {detailReq.return_code || detailReq.request_code}
                  </span>
                </h3>
                <p className="text-xs text-[#4B5565]">
                  Original Request:{" "}
                  <span className="font-mono font-semibold text-[#0B1F4A]">
                    {detailReq.original_request_code || detailReq.request_code}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailReq(null)}
                aria-label="Close details"
                className="p-1.5 rounded-lg text-[#4B5565] hover:bg-[#ECEFF3] hover:text-[#111827]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-lg bg-[#F6F7F9] border border-[#111827]/6 space-y-1">
                <p className="text-[#4B5565] font-medium">Student</p>
                <p className="font-semibold text-[#111827]">
                  {detailReq.student_name || detailOriginalReq?.student_name || "N/A"}
                </p>
                {(detailReq.student_register_no || detailOriginalReq?.student_register_no) && (
                  <p className="font-mono text-[#4B5565]">
                    {detailReq.student_register_no || detailOriginalReq?.student_register_no}
                  </p>
                )}
                {(detailReq.student_department || detailOriginalReq?.student_department || detailReq.student_year || detailOriginalReq?.student_year) && (
                  <p className="text-[#4B5565]">
                    {[
                      detailReq.student_department || detailOriginalReq?.student_department,
                      detailReq.student_year || detailOriginalReq?.student_year,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                )}
                {(detailReq.student_email || detailOriginalReq?.student_email) && (
                  <p className="text-[#4B5565] truncate">
                    {detailReq.student_email || detailOriginalReq?.student_email}
                  </p>
                )}
                {(mode === "admin" || mode === "faculty") && (
                  <p className="text-[#4B5565] flex items-center gap-1.5 flex-wrap pt-0.5">
                    <span>Mobile:</span>
                    <StudentPhoneLink phone={detailReq.student_phone || detailOriginalReq?.student_phone} />
                  </p>
                )}
              </div>
              <div className="p-3 rounded-lg bg-[#F6F7F9] border border-[#111827]/6 space-y-1">
                <p className="text-[#4B5565] font-medium">Hardware Summary</p>
                <p className="font-semibold text-[#111827]">
                  {detailReq.quantity}× {detailReq.component_name}
                </p>
                <p className="text-[#4B5565]">{detailReq.component_category || "Lab Hardware"}</p>
              </div>
              <div className="p-3 rounded-lg bg-[#F6F7F9] border border-[#111827]/6 space-y-1">
                <p className="text-[#4B5565] font-medium">Timeline</p>
                <p className="text-[#111827]">
                  Issued:{" "}
                  <span className="font-mono">
                    {detailReq.approved_at || detailOriginalReq?.approved_at
                      ? formatDateOnly((detailReq.approved_at || detailOriginalReq?.approved_at)!)
                      : "—"}
                  </span>
                </p>
                <p className="text-[#111827]">
                  Submitted:{" "}
                  <span className="font-mono">
                    {detailReq.return_requested_at ? formatTimestamp(detailReq.return_requested_at) : "—"}
                  </span>
                </p>
                {detailReq.returned_at && (
                  <p className="text-emerald-700">
                    Completed: <span className="font-mono">{formatDateOnly(detailReq.returned_at)}</span>
                  </p>
                )}
              </div>
              <div className="p-3 rounded-lg bg-[#F6F7F9] border border-[#111827]/6 space-y-1">
                <p className="text-[#4B5565] font-medium">Due Date</p>
                <p className="font-mono text-[#111827]">
                  {(() => {
                    const due = extractDueDate(detailReq) || (detailOriginalReq ? extractDueDate(detailOriginalReq) : null);
                    return due ? formatDateOnly(due) : "—";
                  })()}
                </p>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <ReturnApprovalInfoSection request={detailReq} />
              {detailReq.return_items && detailReq.return_items.length > 0 && (
                <div className="rounded-lg border border-[#111827]/10 overflow-hidden">
                  <div className="px-3 py-2 bg-[#F6F7F9] border-b border-[#111827]/8 font-semibold text-[#111827]">
                    Components Submitted for Return
                  </div>
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-white text-[#4B5565] border-b border-[#111827]/8">
                      <tr>
                        <th className="py-2 px-3">Component</th>
                        <th className="py-2 px-2 text-right">Issued</th>
                        <th className="py-2 px-2 text-right">Prev. Ret</th>
                        <th className="py-2 px-2 text-right">Returning</th>
                        <th className="py-2 px-3 text-right">Outst.</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#111827]/8">
                      {detailReq.return_items.map((ri) => (
                        <tr key={ri.id}>
                          <td className="py-2 px-3 font-medium text-[#111827]">{ri.component_name}</td>
                          <td className="py-2 px-2 text-right font-mono">{ri.issued_qty ?? "—"}</td>
                          <td className="py-2 px-2 text-right font-mono text-emerald-700">{ri.previously_returned_qty ?? 0}</td>
                          <td className="py-2 px-2 text-right font-mono font-bold text-[#0B1F4A]">{ri.return_qty}</td>
                          <td className="py-2 px-3 text-right font-mono">{ri.outstanding_qty ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {detailOriginalReq?.return_history && detailOriginalReq.return_history.length > 0 && (
                <div className="p-3 rounded-lg border border-[#111827]/8 space-y-1.5">
                  <p className="text-[#4B5565] font-medium">
                    Return History for {detailOriginalReq.request_code}
                  </p>
                  {detailOriginalReq.return_history.map((ret) => (
                    <div key={ret.id} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-mono font-semibold text-[#0B1F4A]">
                        {ret.return_code} → {ret.original_request_code}
                      </span>
                      <span className="text-[#4B5565] truncate">
                        {(ret.items || []).map((ri) => `${ri.component_name} ×${ri.return_qty}`).join(", ")}
                      </span>
                      <span className="uppercase font-bold text-[10px] text-[#111827]">{ret.status}</span>
                    </div>
                  ))}
                </div>
              )}

              <div className="p-3 rounded-lg border border-[#111827]/8 space-y-1">
                <p className="text-[#4B5565] font-medium">Original Borrow Purpose</p>
                <p className="text-[#111827]">{parsePurpose(detailReq.purpose || detailReq.notes)}</p>
              </div>
              <div className="p-3 rounded-lg border border-[#111827]/8 space-y-1">
                <p className="text-[#4B5565] font-medium">Student Return Condition &amp; Remarks</p>
                <p className="font-semibold text-[#B45309]">
                  {detailReq.return_condition || "Good Working Condition"}
                </p>
                {detailReq.return_description && (
                  <p className="text-[#4B5565]">{detailReq.return_description}</p>
                )}
              </div>
              {(detailReq.return_remarks || detailReq.return_reviewed_by_name) && (
                <div className="p-3 rounded-lg bg-[#EFF6FF] border border-blue-200 space-y-1">
                  <p className="text-[#0B1F4A] font-medium">
                    Staff Processing Remarks
                    {detailReq.return_reviewed_by_name ? ` (${detailReq.return_reviewed_by_name})` : ""}
                  </p>
                  <p className="text-[#111827]">{detailReq.return_remarks || "Reviewed by lab staff"}</p>
                  {detailReq.return_missing_details && (
                    <p className="text-[#B45309]">Missing: {detailReq.return_missing_details}</p>
                  )}
                  {detailReq.return_damaged_details && (
                    <p className="text-[#DC2626]">Damaged: {detailReq.return_damaged_details}</p>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#111827]/8">
              {(detailReq.is_partial_return_record
                ? getPartialReturnLifecycleStatus(detailReq) === "pending"
                : getReturnLifecycleStatus(detailReq) === "pending") && (
                <>
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => setReviewAction({ type: "approve", req: detailReq })}
                    className="px-3.5 py-2 rounded-lg bg-[#16A34A] hover:bg-emerald-700 text-white text-xs font-semibold transition-colors disabled:opacity-50"
                  >
                    Approve Return
                  </button>
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => setReviewAction({ type: "reject", req: detailReq })}
                    className="px-3.5 py-2 rounded-lg bg-[#DC2626] hover:bg-red-700 text-white text-xs font-semibold transition-colors disabled:opacity-50"
                  >
                    Reject Return
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setDetailReq(null)}
                className="px-4 py-2 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-semibold transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Physical Inspection & Complete Return Modal */}
      {inspectReq && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]">
          <div className="w-full max-w-md bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#111827]/8 pb-3">
              <h3 className="text-sm font-semibold text-[#111827] flex items-center gap-2">
                <RotateCcw className="w-4 h-4 text-[#1D4ED8]" aria-hidden="true" /> Physical Return
                Inspection ({inspectReq.request_code})
              </h3>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setInspectReq(null)}
                aria-label="Close inspection dialog"
                className="p-1 text-[#4B5565] hover:text-[#111827] disabled:opacity-50"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleConfirmInspectComplete} className="space-y-4 text-xs">
              <div className="p-3 rounded-lg bg-[#F6F7F9] border border-[#111827]/8 space-y-1">
                <p className="text-[#4B5565]">
                  Student: <span className="font-semibold text-[#111827]">{inspectReq.student_name}</span>
                </p>
                <p className="font-semibold text-[#111827]">
                  Item: {inspectReq.quantity}× {inspectReq.component_name}
                </p>
                <p className="text-[#4B5565]">
                  Student Condition:{" "}
                  <span className="text-[#B45309] font-semibold">
                    {inspectReq.return_condition || "Good Working Condition"}
                  </span>
                </p>
                {inspectReq.return_description && (
                  <p className="text-[#4B5565]">
                    Student Remarks: <span className="text-[#111827]">{inspectReq.return_description}</span>
                  </p>
                )}
              </div>

              <div>
                <label className="block text-[#111827] font-semibold mb-1">
                  Inspection Condition Status
                </label>
                <select
                  value={inspectionCondition}
                  onChange={(e) => setInspectionCondition(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg glass-input"
                >
                  <option value="Good Working Condition - Restocked to Cabinet">
                    Good Working Condition - Restocked to Cabinet
                  </option>
                  <option value="Minor Wear - Working Properly">
                    Minor Wear - Working Properly
                  </option>
                  <option value="Damaged Pin / Needs Repair">
                    Damaged Pin / Needs Repair
                  </option>
                  <option value="Incomplete Parts / Accessories Missing">
                    Incomplete Parts / Accessories Missing
                  </option>
                </select>
              </div>

              <div>
                <label className="block text-[#111827] font-semibold mb-1">
                  Missing Accessories / Parts
                </label>
                <input
                  type="text"
                  value={missingDetails}
                  onChange={(e) => setMissingDetails(e.target.value)}
                  placeholder="e.g. Missing USB cable, none..."
                  className="w-full px-3 py-2 rounded-lg glass-input"
                />
              </div>

              <div>
                <label className="block text-[#111827] font-semibold mb-1">
                  Damaged Parts / Pins
                </label>
                <input
                  type="text"
                  value={damagedDetails}
                  onChange={(e) => setDamagedDetails(e.target.value)}
                  placeholder="e.g. Scratched enclosure, bent pin, none..."
                  className="w-full px-3 py-2 rounded-lg glass-input"
                />
              </div>

              <div>
                <label className="block text-[#111827] font-semibold mb-1">
                  Faculty / Admin Remarks
                </label>
                <textarea
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  placeholder="e.g. Verified return and placed in Cabinet A2..."
                  rows={2}
                  className="w-full px-3 py-2 rounded-lg glass-input resize-none"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-2 border-t border-[#111827]/8">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setInspectReq(null)}
                  className="px-4 py-2 rounded-lg border border-[#111827]/12 text-[#4B5565] hover:bg-[#ECEFF3] hover:text-[#111827] disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-5 py-2 rounded-lg bg-[#16A34A] hover:bg-emerald-700 text-white font-semibold transition-colors disabled:opacity-50"
                >
                  {isSubmitting ? "Restocking..." : "Verify Return & Restock"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Approve / Reject Return Dialog */}
      <ConfirmDialog
        isOpen={reviewAction !== null}
        title={
          reviewAction?.type === "approve"
            ? `Approve Return Request (${reviewAction.req.request_code})`
            : `Reject Return Request (${reviewAction?.req.request_code || ""})`
        }
        description={
          reviewAction?.type === "approve"
            ? "Approve this return for hand-off. Inventory stock will increase once physical inspection & restocking are completed."
            : "Reject this return submission with clear remarks. Inventory stock will remain unchanged until the item is validly returned."
        }
        confirmLabel={reviewAction?.type === "approve" ? "Approve Return" : "Reject Return"}
        variant={reviewAction?.type === "reject" ? "danger" : "primary"}
        requireInput={reviewAction?.type === "reject"}
        inputLabel="Faculty / Admin Remarks"
        inputPlaceholder="Add processing remarks or reason..."
        defaultInputValue={
          reviewAction?.type === "approve"
            ? "Return approved — please drop hardware at lab counter"
            : ""
        }
        isSubmitting={isSubmitting}
        onCancel={() => setReviewAction(null)}
        onConfirm={handleConfirmReviewAction}
      />
    </section>
  );
};
