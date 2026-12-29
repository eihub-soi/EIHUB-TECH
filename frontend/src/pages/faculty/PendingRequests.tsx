import React, { useState } from "react";
import { ComponentImage } from "../../components/common/ComponentImage";
import { mockEngine } from "../../services/mockEngine";
import { useAuth } from "../../contexts/AuthContext";
import { useD1SyncState } from "../../hooks/useD1SyncState";
import { PageErrorBanner } from "../../components/common/PageDataStatus";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import {
  formatTimestamp,
  formatDateOnly,
  parseUTCDate,
} from "../../utils/timestamp";
import { BorrowRequest } from "../../types";
import { ConfirmDialog } from "../../components/common/ConfirmDialog";
import { RequestDetailsModal } from "../../components/common/RequestDetailsModal";
import { PaginationBar } from "../../components/common/PaginationBar";
import { usePagination } from "../../hooks/usePagination";
import { toast } from "sonner";
import { Search, Check, X, Clock, CheckCircle2, Eye } from "lucide-react";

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

export const PendingRequests: React.FC = () => {
  const { user } = useAuth();
  const [requests, setRequests] = useState<BorrowRequest[]>(
    mockEngine.getRequests(),
  );
  const { isLoading: isSyncLoading, error: syncError, retry: retrySync } = useD1SyncState(() => {
    setRequests(mockEngine.getRequests());
  });
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedReqForReject, setSelectedReqForReject] =
    useState<BorrowRequest | null>(null);
  const [detailReq, setDetailReq] = useState<BorrowRequest | null>(null);
  const [rejectionReason, setRejectionReason] = useState(
    "Stock allocated for advanced research lab session",
  );
  const [isProcessing, setIsProcessing] = useState(false);

  useEscapeKey(() => setSelectedReqForReject(null), !!selectedReqForReject);

  const sortedPending = [...requests].sort((a, b) => {
    const dateA = parseUTCDate(a.requested_at || a.created_at).getTime();
    const dateB = parseUTCDate(b.requested_at || b.created_at).getTime();
    return dateB - dateA;
  });

  const pendingRequests = sortedPending.filter(
    (r) =>
      r.status === "pending" &&
      (r.request_code.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (r.student_name &&
          r.student_name.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (r.component_name &&
          r.component_name.toLowerCase().includes(searchQuery.toLowerCase())) ||
        Boolean(
          r.items?.some((it) =>
            (it.component_name || "").toLowerCase().includes(searchQuery.toLowerCase()),
          ),
        )),
  );

  const [approvalDialog, setApprovalDialog] = useState<{
    mode: "single" | "bulk";
    req?: BorrowRequest;
  } | null>(null);

  const {
    currentPage,
    totalPages,
    totalItems,
    pageSize,
    pageItems: pagedPending,
    goPrev,
    goNext,
  } = usePagination(pendingRequests, [searchQuery]);

  const handleApprove = (req: BorrowRequest) => {
    setApprovalDialog({ mode: "single", req });
  };

  const handleConfirmReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedReqForReject || isProcessing) return;
    setIsProcessing(true);
    try {
      await mockEngine.rejectBorrowRequest(
        selectedReqForReject.id,
        user?.id || "usr-faculty-1",
        rejectionReason,
      );
      toast.success(`Rejected request ${selectedReqForReject.request_code}`);
      setRequests(mockEngine.getRequests());
      setSelectedReqForReject(null);
    } catch (err: any) {
      toast.error(err.message || "Failed to reject request");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleBulkApprove = () => {
    if (pendingRequests.length === 0) return;
    setApprovalDialog({ mode: "bulk" });
  };

  const handleConfirmApprovalDialog = async (remark?: string) => {
    if (!approvalDialog || isProcessing) return;
    const note = remark || (approvalDialog.mode === "bulk" ? "Bulk approved by coordinator" : "Approved for lab project");
    setIsProcessing(true);
    try {
      if (approvalDialog.mode === "single" && approvalDialog.req) {
        await mockEngine.approveBorrowRequest(
          approvalDialog.req.id,
          user?.id || "usr-faculty-1",
          note,
        );
        toast.success(
          `Approved ${approvalDialog.req.request_code} for ${approvalDialog.req.student_name} (${approvalDialog.req.quantity}x ${approvalDialog.req.component_name})!`,
        );
      } else {
        let approvedCount = 0;
        let failedCount = 0;
        for (const req of pendingRequests) {
          try {
            await mockEngine.approveBorrowRequest(req.id, user?.id || "usr-faculty-1", note);
            approvedCount++;
          } catch {
            failedCount++;
          }
        }
        if (approvedCount > 0 && failedCount === 0) {
          toast.success(`Approved ${approvedCount} of ${pendingRequests.length} pending requests.`);
        } else if (approvedCount > 0) {
          toast.warning(`Approved ${approvedCount} requests; ${failedCount} failed (insufficient stock or already processed).`);
        } else {
          toast.error("Failed to approve pending requests in database.");
        }
      }
      setRequests(mockEngine.getRequests());
      setApprovalDialog(null);
    } catch (err: any) {
      toast.error(err.message || "Failed to approve request");
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageErrorBanner error={syncError} onRetry={retrySync} isRetrying={isSyncLoading} />
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#111827] tracking-tight">
            Pending Borrow Requests
          </h1>
          <p className="text-xs text-gray-700 mt-0.5">
            Review student hardware requests and manage approval authorization
          </p>
        </div>

        {pendingRequests.length > 0 && (
          <button
            onClick={handleBulkApprove}
            disabled={isProcessing}
            className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-[#111827] font-bold text-xs shadow-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <CheckCircle2 className="w-4 h-4" /> Bulk Approve All (
            {pendingRequests.length})
          </button>
        )}
      </div>

      {/* Filter Toolbar */}
      <div className="p-4 rounded-2xl glass-card border border-[#E5E7EB] flex items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-gray-700 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by request code, student name, or component..."
            aria-label="Search pending requests"
            className="w-full pl-10 pr-4 py-2 rounded-2xl glass-input text-xs"
          />
        </div>
      </div>

      {/* Mobile Pending Queue Cards (< md) */}
      <div className="md:hidden space-y-3">
        {isSyncLoading && requests.length === 0 ? (
          <div className="bg-white rounded-xl border border-[#111827]/8 p-8 text-center text-xs text-[#4B5565]">
            Loading pending borrow requests...
          </div>
        ) : pendingRequests.length === 0 ? (
          <div className="bg-white rounded-xl border border-[#111827]/8 p-6 text-center space-y-2">
            <CheckCircle2 className="w-9 h-9 text-[#16A34A] mx-auto opacity-70" />
            <p className="font-semibold text-[#111827] text-sm">
              {syncError ? "Unable to Load Pending Requests" : "No Pending Approvals"}
            </p>
            <p className="text-xs text-[#4B5565]">
              {syncError ? "Please retry fetching the latest requests." : "All student component requests have been processed."}
            </p>
          </div>
        ) : (
          <>
            {pagedPending.map((req) => {
              const rowDetails = parsePurpose(req.purpose);
              return (
                <div
                  key={req.id}
                  className="bg-white rounded-xl border border-[#111827]/8 p-3.5 shadow-card space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-[#0B1F4A]">
                      {req.request_code}
                    </span>
                    <span className="px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold bg-[#EFF6FF] text-[#0B1F4A] tabular-nums">
                      Qty: {req.total_requested_qty ?? req.quantity}
                    </span>
                  </div>

                  <div>
                    <p className="text-sm font-semibold text-[#111827]">{req.student_name}</p>
                    <p className="text-xs font-mono text-[#4B5565]">
                      Reg: {req.student_register_no || "711721106001"}
                    </p>
                  </div>

                  <div className="flex items-center gap-2.5 p-2.5 rounded-lg bg-[#F6F7F9] border border-[#111827]/6">
                    <ComponentImage
                      src={req.component_image}
                      name={req.component_name || "Component"}
                      className="w-9 h-9 rounded-lg bg-white border border-[#E5E7EB] shrink-0"
                      imgClassName="w-full h-full object-contain"
                      textClassName="text-[8px] font-semibold text-[#334155] line-clamp-2"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[#111827] truncate">
                        {req.items && req.items.length > 1
                          ? `${req.items[0].component_name || req.component_name} (+${req.items.length - 1} more)`
                          : req.component_name}
                      </p>
                      <p className="text-[11px] text-[#4B5565] line-clamp-1">
                        {rowDetails.purpose || req.purpose}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setDetailReq(req)}
                      disabled={isProcessing}
                      className="min-h-[42px] px-3 py-2 rounded-xl bg-white hover:bg-[#ECEFF3] text-[#0B1F4A] font-semibold text-xs flex items-center justify-center gap-1 border border-[#0B1F4A]/20 disabled:opacity-50"
                    >
                      <Eye className="w-3.5 h-3.5" /> View
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApprove(req)}
                      disabled={isProcessing}
                      className="flex-1 min-h-[42px] px-3 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-[#16A34A] font-semibold text-xs flex items-center justify-center gap-1 border border-emerald-200 disabled:opacity-50"
                    >
                      <Check className="w-3.5 h-3.5" /> Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedReqForReject(req)}
                      disabled={isProcessing}
                      className="flex-1 min-h-[42px] px-3 py-2 rounded-xl bg-red-50 hover:bg-red-100 text-[#DC2626] font-semibold text-xs flex items-center justify-center gap-1 border border-red-200 disabled:opacity-50"
                    >
                      <X className="w-3.5 h-3.5" /> Reject
                    </button>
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
                itemLabel="pending requests"
              />
            </div>
          </>
        )}
      </div>

      {/* Pending Queue Table (>= md) */}
      <div className="hidden md:block glass-card rounded-2xl border border-[#E5E7EB] overflow-hidden ">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-white text-[10px] font-bold uppercase tracking-wider text-gray-700">
                <th className="py-3.5 px-6">Req Code</th>
                <th className="py-3.5 px-6">Student Details</th>
                <th className="py-3.5 px-6">Component Requested</th>
                <th className="py-3.5 px-6">Qty</th>
                <th className="py-3.5 px-6">Project Purpose</th>
                <th className="py-3.5 px-6">Requested At</th>
                <th className="py-3.5 px-6 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-xs">
              {isSyncLoading && requests.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-[#4B5565]">
                    Loading pending borrow requests...
                  </td>
                </tr>
              ) : pendingRequests.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-gray-700">
                    <CheckCircle2 className="w-10 h-10 text-emerald-900 mx-auto mb-2 opacity-60" />
                    <p className="font-bold text-[#111827] text-sm">
                      {syncError ? "Unable to Load Pending Requests" : "No Pending Approvals"}
                    </p>
                    <p className="text-xs text-[#4B5565] mt-1">
                      {syncError ? "Please retry fetching the latest requests." : "All student component requests have been processed."}
                    </p>
                  </td>
                </tr>
              ) : (
                pagedPending.map((req) => {
                  const rowDetails = parsePurpose(req.purpose);
                  return (
                    <tr
                      key={req.id}
                      className="hover:bg-white transition-colors"
                    >
                      <td className="py-4 px-6 font-mono font-bold text-indigo-900">
                        {req.request_code}
                      </td>
                      <td className="py-4 px-6">
                        <p className="font-bold text-[#111827]">
                          {req.student_name}
                        </p>
                        <p className="text-[10px] text-gray-700 font-mono">
                          Reg: {req.student_register_no || "711721106001"}
                        </p>
                      </td>
                      <td className="py-4 px-6">
                        <div className="flex items-center gap-2.5">
                          <ComponentImage
                            src={req.component_image}
                            name={req.component_name || "Component"}
                            className="w-8 h-8 rounded-xl bg-[#F6F7F9] border border-[#E5E7EB] shrink-0"
                            imgClassName="w-full h-full object-contain"
                            textClassName="text-[8px] font-semibold text-[#334155] line-clamp-2"
                          />
                          <div>
                            <p className="font-semibold text-[#111827]">
                              {req.items && req.items.length > 1
                                ? `${req.items[0].component_name || req.component_name} (+${req.items.length - 1} more)`
                                : req.component_name}
                            </p>
                            <p className="text-[10px] text-gray-700">
                              {req.items && req.items.length > 1
                                ? `${req.items.length} components`
                                : req.component_category}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-4 px-6 font-semibold text-indigo-900">
                        {req.total_requested_qty ?? req.quantity}
                      </td>
                      <td className="py-4 px-6 text-[#111827] max-w-xs">
                        {rowDetails.purpose || req.purpose}
                      </td>
                      <td className="py-4 px-6 text-gray-700 text-[11px]">
                        <div>{formatTimestamp(req.requested_at)}</div>
                        <div className="text-[10px] text-indigo-900 mt-0.5 font-semibold">
                          Period:{" "}
                          {rowDetails.fromDate && rowDetails.toDate
                            ? `${formatDateOnly(rowDetails.fromDate)} to ${formatDateOnly(rowDetails.toDate)}`
                            : "N/A"}
                        </div>
                      </td>
                      <td className="py-4 px-6 text-center">
                        <div className="flex items-center justify-center gap-2">
                          <button
                            onClick={() => setDetailReq(req)}
                            disabled={isProcessing}
                            className="px-3 py-1.5 rounded-xl bg-white hover:bg-[#ECEFF3] text-[#0B1F4A] font-bold text-xs flex items-center gap-1 border border-[#0B1F4A]/20 transition-colors disabled:opacity-50"
                          >
                            <Eye className="w-3.5 h-3.5" /> View Details
                          </button>
                          <button
                            onClick={() => handleApprove(req)}
                            disabled={isProcessing}
                            className="px-3 py-1.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500 text-emerald-900 hover:text-[#111827] font-bold text-xs flex items-center gap-1 border border-emerald-500/30 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <Check className="w-3.5 h-3.5" /> Approve
                          </button>
                          <button
                            onClick={() => setSelectedReqForReject(req)}
                            disabled={isProcessing}
                            className="px-3 py-1.5 rounded-xl bg-rose-500/20 hover:bg-rose-500 text-rose-900 hover:text-[#111827] font-bold text-xs flex items-center gap-1 border border-rose-500/30 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <X className="w-3.5 h-3.5" /> Reject
                          </button>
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
          itemLabel="pending requests"
        />
      </div>

      {/* Reject Modal */}
      {selectedReqForReject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]">
          <div className="w-full max-w-md bg-white p-6 border border-[#111827]/10 shadow-dialog rounded-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-sm font-bold text-[#111827] flex items-center gap-2">
              <X className="w-4 h-4 text-rose-900" /> Reject Request (
              {selectedReqForReject.request_code})
            </h3>

            <form onSubmit={handleConfirmReject} className="space-y-4 text-xs">
              <div>
                <label className="block text-[#111827] font-semibold mb-1">
                  Rejection Reason for Student
                </label>
                <textarea
                  rows={3}
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] resize-none"
                  required
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => setSelectedReqForReject(null)}
                  className="px-4 py-2 text-gray-700 hover:text-[#111827] disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isProcessing}
                  className="px-5 py-2 rounded-lg bg-[#DC2626] hover:bg-red-700 text-white font-semibold disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  {isProcessing ? "Rejecting..." : "Confirm Rejection"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={approvalDialog !== null}
        title={
          approvalDialog?.mode === "bulk"
            ? `Approve ${pendingRequests.length} Pending Requests`
            : `Approve ${approvalDialog?.req?.request_code || "Request"}`
        }
        description={
          approvalDialog?.mode === "bulk"
            ? "Confirm bulk approval and issue components for all currently filtered pending requests."
            : `Confirm approval for ${approvalDialog?.req?.student_name || "student"} (${approvalDialog?.req?.quantity || 0}x ${approvalDialog?.req?.component_name || "item"}).`
        }
        confirmLabel={approvalDialog?.mode === "bulk" ? "Approve All" : "Approve Request"}
        inputLabel="Approval Remark (optional)"
        defaultInputValue={
          approvalDialog?.mode === "bulk" ? "Bulk approved by coordinator" : "Approved for lab project"
        }
        requireInput={false}
        isSubmitting={isProcessing}
        onCancel={() => setApprovalDialog(null)}
        onConfirm={handleConfirmApprovalDialog}
      />

      <RequestDetailsModal
        request={detailReq}
        onClose={() => setDetailReq(null)}
        canReview={true}
        reviewerId={user?.id || "usr-faculty-1"}
        onActionCompleted={() => setRequests(mockEngine.getRequests())}
      />
    </div>
  );
};
