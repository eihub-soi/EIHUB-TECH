import React, { useEffect, useRef, useState } from "react";
import {
  X,
  Check,
  XCircle,
  Boxes,
  Clock,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  User,
  Calendar,
  FileText,
  Loader2,
} from "lucide-react";
import { BorrowRequest } from "../../types";
import { useAuth } from "../../contexts/AuthContext";
import { mockEngine } from "../../services/mockEngine";
import { formatDateOnly, formatTimestamp } from "../../utils/timestamp";
import { ApprovalInfoSection } from "./ApprovalInfoSection";
import { ReturnApprovalInfoSection } from "./ReturnApprovalInfoSection";
import { StudentPhoneLink } from "./StudentPhoneLink";
import { extractDueDate } from "../../utils/purposeParser";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";
import { toast } from "sonner";

interface RequestDetailsModalProps {
  request: BorrowRequest | null;
  onClose: () => void;
  canReview?: boolean;
  reviewerId?: string;
  onActionCompleted?: () => void;
}

export const RequestDetailsModal: React.FC<RequestDetailsModalProps> = ({
  request,
  onClose,
  canReview = false,
  reviewerId = "",
  onActionCompleted,
}) => {
  const { user } = useAuth();
  const isStaff = user?.role === "admin" || user?.role === "faculty";
  const [detail, setDetail] = useState<BorrowRequest | null>(request);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [itemDecisions, setItemDecisions] = useState<Record<string, "approve" | "reject">>({});
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [approveRemark, setApproveRemark] = useState("Approved for lab project");
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [rejectReason, setRejectReason] = useState("");

  const dialogRef = useRef<HTMLDivElement>(null);
  useEscapeKey(onClose, Boolean(detail));
  useDialogFocusTrap(Boolean(detail), dialogRef);

  useEffect(() => {
    setDetail(request);
    setConfirmApprove(false);
    setShowRejectBox(false);
    setRejectReason("");
    setApproveRemark("Approved for lab project");
    if (!request) return;

    const initDecisions: Record<string, "approve" | "reject"> = {};
    (request.items || []).forEach((it) => {
      initDecisions[it.id] = "approve";
    });
    setItemDecisions(initDecisions);

    let active = true;
    setIsLoadingDetail(true);
    mockEngine
      .fetchRequestDetail(request.id)
      .then((fresh) => {
        if (!active) return;
        setDetail(fresh);
        const freshDecisions: Record<string, "approve" | "reject"> = {};
        (fresh.items || []).forEach((it) => {
          freshDecisions[it.id] = "approve";
        });
        setItemDecisions(freshDecisions);
      })
      .catch(() => {
        // Keep initial row data if detail refresh fails
      })
      .finally(() => {
        if (active) setIsLoadingDetail(false);
      });

    return () => {
      active = false;
    };
  }, [request?.id]);

  if (!request || !detail) return null;

  const statusLower = (detail.status || "pending").toLowerCase();
  const isPending = statusLower === "pending";
  const items = detail.items && detail.items.length > 0
    ? detail.items
    : [{
        id: `ri_${detail.id}`,
        request_id: detail.id,
        component_id: detail.component_id,
        component_name: detail.component_name || "Component",
        component_category: detail.component_category || "Lab Hardware",
        component_image: detail.component_image,
        available_stock: 0,
        requested_qty: detail.quantity,
        approved_qty: statusLower === "pending" || statusLower === "rejected" ? 0 : detail.quantity,
        returned_qty: statusLower === "returned" ? detail.quantity : 0,
        outstanding_qty: statusLower === "returned" || statusLower === "rejected" || statusLower === "pending" ? 0 : detail.quantity,
        status: detail.status,
      }];

  const returnHistory = detail.return_history || [];

  const handleApproveSubmit = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      const decisions = items.map((it) => ({
        item_id: it.id,
        action: itemDecisions[it.id] || "approve",
      }));
      await mockEngine.approveBorrowRequest(
        detail.id,
        reviewerId || "usr-faculty-1",
        approveRemark.trim() || "Approved for lab project",
        items.length > 1 ? decisions : undefined,
      );
      toast.success(`Processed approval for ${detail.request_code}`);
      onActionCompleted?.();
      onClose();
    } catch (err: any) {
      toast.error(err?.message || "Failed to approve request");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (!rejectReason.trim()) {
      toast.error("Please enter a rejection reason");
      return;
    }
    setIsSubmitting(true);
    try {
      await mockEngine.rejectBorrowRequest(
        detail.id,
        reviewerId || "usr-faculty-1",
        rejectReason.trim(),
      );
      toast.success(`Rejected request ${detail.request_code}`);
      onActionCompleted?.();
      onClose();
    } catch (err: any) {
      toast.error(err?.message || "Failed to reject request");
    } finally {
      setIsSubmitting(false);
    }
  };

  const renderStatusPill = (st: string) => {
    const low = (st || "pending").toLowerCase();
    if (low === "returned") {
      return <span className="px-2.5 py-1 rounded-md text-xs font-semibold bg-emerald-50 text-[#16A34A] border border-emerald-200">Returned</span>;
    }
    if (low === "partially-returned") {
      return <span className="px-2.5 py-1 rounded-md text-xs font-semibold bg-blue-50 text-[#1D4ED8] border border-blue-200">Partially Returned</span>;
    }
    if (low === "return-pending" || low === "return-requested" || low === "return_requested") {
      return <span className="px-2.5 py-1 rounded-md text-xs font-semibold bg-amber-50 text-[#B45309] border border-amber-200">Return Pending</span>;
    }
    if (low === "approved") {
      return <span className="px-2.5 py-1 rounded-md text-xs font-semibold bg-indigo-50 text-[#0B1F4A] border border-indigo-200">Approved</span>;
    }
    if (low === "overdue") {
      return <span className="px-2.5 py-1 rounded-md text-xs font-semibold bg-red-50 text-[#DC2626] border border-red-200">Overdue</span>;
    }
    if (low === "rejected" || low === "return-rejected") {
      return <span className="px-2.5 py-1 rounded-md text-xs font-semibold bg-red-50 text-[#DC2626] border border-red-200">Rejected</span>;
    }
    return <span className="px-2.5 py-1 rounded-md text-xs font-semibold bg-amber-50 text-[#B45309] border border-amber-200">Pending</span>;
  };

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="request-details-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/50 backdrop-blur-[2px]"
    >
      <div className="w-full max-w-3xl bg-white border border-[#111827]/10 shadow-dialog rounded-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#111827]/8 flex items-center justify-between bg-[#F6F7F9]">
          <div className="flex items-center gap-3 flex-wrap">
            <div>
              <h2 id="request-details-modal-title" className="text-base font-bold text-[#111827]">
                Request Details · <span className="font-mono text-[#0B1F4A]">{detail.request_code}</span>
              </h2>
              <p className="text-[11px] text-[#4B5565] font-mono">
                ID: {detail.id}
              </p>
            </div>
            {renderStatusPill(detail.status)}
            {isLoadingDetail && <Loader2 className="w-4 h-4 animate-spin text-[#1D4ED8]" />}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#4B5565] hover:text-[#111827] hover:bg-white transition-colors"
            aria-label="Close details"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 text-xs">
          {/* Student & Timeline Summary */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl bg-[#F6F7F9] border border-[#111827]/8 space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#4B5565] flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-[#1D4ED8]" /> Student Information
              </p>
              <p className="font-bold text-sm text-[#111827]">{detail.student_name || "Student"}</p>
              <p className="font-mono text-[#4B5565]">
                ID / Reg No: {detail.student_register_no || detail.student_id}
              </p>
              <p className="text-[#4B5565]">
                Department: <span className="font-medium text-[#111827]">{detail.student_department || "ECE / EIE"}</span>
              </p>
              <p className="text-[#4B5565]">
                Academic Year: <span className="font-medium text-[#111827]">{detail.student_year || "Not Provided"}</span>
              </p>
              {detail.student_email && (
                <p className="text-[#4B5565]">{detail.student_email}</p>
              )}
              {isStaff && (
                <p className="text-[#4B5565] flex items-center gap-1.5 flex-wrap pt-0.5">
                  <span>Mobile:</span>
                  <StudentPhoneLink phone={detail.student_phone} />
                </p>
              )}
            </div>

            <div className="p-4 rounded-xl bg-[#F6F7F9] border border-[#111827]/8 space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#4B5565] flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-[#1D4ED8]" /> Dates &amp; Summary
              </p>
              <p className="text-[#4B5565]">
                Submitted: <span className="font-mono font-medium text-[#111827]">{formatTimestamp(detail.requested_at)}</span>
              </p>
              <p className="text-[#4B5565]">
                Required Return Date:{" "}
                <span className="font-mono font-semibold text-[#B45309]">
                  {(() => {
                    const due = extractDueDate(detail);
                    return due ? formatDateOnly(due) : "Due date not assigned";
                  })()}
                </span>
              </p>
              <p className="text-[#4B5565]">
                Total Components: <span className="font-mono font-bold text-[#0B1F4A]">{items.length}</span>
              </p>
            </div>
          </div>

          {/* Faculty Approval Information */}
          <ApprovalInfoSection request={detail} />

          {/* Return Approval Details */}
          <ReturnApprovalInfoSection request={detail} />

          {/* Purpose & Previous Remarks */}
          <div className="p-4 rounded-xl bg-white border border-[#111827]/10 space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#4B5565] flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-[#1D4ED8]" /> Purpose &amp; Remarks
            </p>
            <p className="text-[#111827] whitespace-pre-line leading-relaxed">
              {detail.purpose || detail.notes || "Lab experimentation"}
            </p>
            {(detail.rejection_reason || detail.return_remarks) && (
              <div className="pt-2 border-t border-[#111827]/8 text-[#1D4ED8]">
                <span className="font-semibold">Approval / Rejection Remarks:</span>{" "}
                {detail.return_remarks || detail.rejection_reason}
              </div>
            )}
          </div>

          {/* Requested Components Breakdown */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[#4B5565] flex items-center gap-1.5">
                <Boxes className="w-3.5 h-3.5 text-[#1D4ED8]" /> Requested Components ({items.length})
              </h4>
            </div>
            <div className="border border-[#111827]/10 rounded-xl overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#F6F7F9] border-b border-[#111827]/8 text-[11px] font-semibold uppercase tracking-wider text-[#4B5565]">
                    <th className="py-2.5 px-3">Component</th>
                    <th className="py-2.5 px-3 text-right">Available</th>
                    <th className="py-2.5 px-3 text-right">Requested</th>
                    <th className="py-2.5 px-3 text-right">Returned</th>
                    <th className="py-2.5 px-3 text-right">Outstanding</th>
                    <th className="py-2.5 px-3">Item Status</th>
                    {canReview && isPending && items.length > 1 && (
                      <th className="py-2.5 px-3 text-right">Decision</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#111827]/6">
                  {items.map((item) => {
                    const outQty = item.outstanding_qty ?? Math.max(0, (item.approved_qty || 0) - (item.returned_qty || 0));
                    const avail = item.available_stock ?? 0;
                    const decision = itemDecisions[item.id] || "approve";
                    return (
                      <tr key={item.id} className="hover:bg-[#F6F7F9]/60">
                        <td className="py-2.5 px-3">
                          <p className="font-semibold text-[#111827]">{item.component_name || "Component"}</p>
                          <p className="text-[10px] text-[#4B5565]">{item.component_category || "Lab Hardware"}</p>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          <span className={avail < item.requested_qty && isPending ? "text-[#DC2626] font-bold" : "text-[#16A34A] font-semibold"}>
                            {avail}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-[#0B1F4A] tabular-nums">
                          {item.requested_qty}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-[#16A34A] tabular-nums">
                          {item.returned_qty || 0}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-[#B45309] tabular-nums">
                          {outQty}
                        </td>
                        <td className="py-2.5 px-3 capitalize text-[11px] font-medium text-[#4B5565]">
                          {item.status || detail.status}
                        </td>
                        {canReview && isPending && items.length > 1 && (
                          <td className="py-2.5 px-3 text-right">
                            <div className="inline-flex rounded-lg border border-[#111827]/12 overflow-hidden">
                              <button
                                type="button"
                                onClick={() => setItemDecisions((p) => ({ ...p, [item.id]: "approve" }))}
                                className={`px-2 py-1 text-[11px] font-semibold ${
                                  decision === "approve" ? "bg-[#16A34A] text-white" : "bg-white text-[#4B5565]"
                                }`}
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                onClick={() => setItemDecisions((p) => ({ ...p, [item.id]: "reject" }))}
                                className={`px-2 py-1 text-[11px] font-semibold ${
                                  decision === "reject" ? "bg-[#DC2626] text-white" : "bg-white text-[#4B5565]"
                                }`}
                              >
                                Reject
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Return History Linked to Original Request Code */}
          {returnHistory.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[#4B5565] flex items-center gap-1.5">
                <RotateCcw className="w-3.5 h-3.5 text-[#1D4ED8]" /> Return History ({returnHistory.length})
              </h4>
              <div className="space-y-2">
                {returnHistory.map((rr) => (
                  <div key={rr.id} className="p-3 rounded-xl bg-[#F6F7F9] border border-[#111827]/8 space-y-1">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <span className="font-mono font-bold text-[#0B1F4A]">
                        {rr.return_code} <span className="text-[#4B5565] font-normal">→ {rr.original_request_code}</span>
                      </span>
                      <span className="text-[11px] font-semibold capitalize px-2 py-0.5 rounded bg-white border border-[#111827]/10">
                        {rr.status}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#4B5565]">
                      Submitted: <span className="font-mono">{formatTimestamp(rr.submitted_at)}</span>
                      {rr.condition ? ` • Condition: ${rr.condition}` : ""}
                    </p>
                    {rr.items && rr.items.length > 0 && (
                      <p className="text-[11px] text-[#111827]">
                        Items: {rr.items.map((it) => `${it.return_qty}x ${it.component_name || it.component_id}`).join(", ")}
                      </p>
                    )}
                    {(rr.reviewed_by_name || rr.reviewed_by_email) && (
                      <p className="text-[11px] text-[#4B5565]">
                        {String(rr.status || "").toLowerCase() === "rejected"
                          ? "Rejected by:"
                          : String(rr.status || "").toLowerCase() === "approved"
                            ? "Approved by:"
                            : "Reviewed by:"}{" "}
                        <span className="font-semibold text-[#111827]">
                          {rr.reviewed_by_name || "Staff"}
                        </span>
                        {rr.reviewed_by_email && (
                          <span className="font-mono text-[#4B5565]"> ({rr.reviewed_by_email})</span>
                        )}
                      </p>
                    )}
                    {rr.faculty_remarks && (
                      <p className="text-[11px] text-[#1D4ED8]">Staff Remarks: {rr.faculty_remarks}</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Review Confirmation / Rejection Panels inside View Details */}
          {canReview && isPending && confirmApprove && (
            <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-3">
              <p className="font-semibold text-[#111827] flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-[#16A34A]" /> Confirm Approval for {detail.request_code}
              </p>
              <input
                type="text"
                value={approveRemark}
                onChange={(e) => setApproveRemark(e.target.value)}
                placeholder="Approval remarks (optional)"
                className="w-full px-3 py-2 rounded-lg bg-white border border-emerald-200 text-xs text-[#111827]"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmApprove(false)}
                  disabled={isSubmitting}
                  className="px-3 py-1.5 rounded-lg bg-white border border-[#111827]/12 text-[#4B5565] font-medium"
                >
                  Back
                </button>
                <button
                  type="button"
                  onClick={handleApproveSubmit}
                  disabled={isSubmitting}
                  className="px-4 py-1.5 rounded-lg bg-[#16A34A] hover:bg-emerald-700 text-white font-semibold disabled:opacity-50"
                >
                  {isSubmitting ? "Processing..." : "Confirm & Deduct Stock"}
                </button>
              </div>
            </div>
          )}

          {canReview && isPending && showRejectBox && (
            <form onSubmit={handleRejectSubmit} className="p-4 rounded-xl bg-red-50 border border-red-200 space-y-3">
              <p className="font-semibold text-[#DC2626] flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" /> Reject Request {detail.request_code}
              </p>
              <textarea
                rows={3}
                required
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="Enter rejection remarks (saved permanently to database)..."
                className="w-full px-3 py-2 rounded-lg bg-white border border-red-200 text-xs text-[#111827]"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowRejectBox(false)}
                  disabled={isSubmitting}
                  className="px-3 py-1.5 rounded-lg bg-white border border-[#111827]/12 text-[#4B5565] font-medium"
                >
                  Back
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-1.5 rounded-lg bg-[#DC2626] hover:bg-red-700 text-white font-semibold disabled:opacity-50"
                >
                  {isSubmitting ? "Rejecting..." : "Confirm Rejection"}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-4 border-t border-[#111827]/8 bg-[#F6F7F9] flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-white border border-[#111827]/12 text-xs font-medium text-[#4B5565] hover:text-[#111827]"
          >
            Close
          </button>

          {canReview && isPending && !confirmApprove && !showRejectBox && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  setShowRejectBox(true);
                  setConfirmApprove(false);
                }}
                className="px-4 py-2 rounded-lg border border-red-200 bg-red-50 hover:bg-[#DC2626] hover:text-white text-[#DC2626] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                <XCircle className="w-3.5 h-3.5" /> Reject
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  setConfirmApprove(true);
                  setShowRejectBox(false);
                }}
                className="px-4 py-2 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" /> Approve
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
