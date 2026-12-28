import React from "react";
import { CheckCircle2, Clock, Mail, ShieldCheck, XCircle } from "lucide-react";
import type { BorrowRequest } from "../../types";
import { formatDateLongIST, formatTime12hIST } from "../../utils/timestamp";

interface ReturnApprovalInfoSectionProps {
  request: BorrowRequest;
}

function formatRoleLabel(role?: string | null): string {
  const clean = String(role || "").trim().toLowerCase();
  if (!clean) return "";
  if (clean === "admin" || clean === "super_admin") return "Admin";
  if (clean === "faculty") return "Faculty";
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

export const ReturnApprovalInfoSection: React.FC<ReturnApprovalInfoSectionProps> = ({ request }) => {
  const history = Array.isArray(request.return_history) ? request.return_history : [];
  const latestReturn = history.length > 0 ? history[0] : null;
  const rawReqStatus = String(request.status || "").toLowerCase();
  const rawRetStatus = String(
    latestReturn?.status || request.return_record_status || request.return_status || "",
  ).toLowerCase();

  const hasReturnContext =
    Boolean(latestReturn) ||
    Boolean(request.return_requested_at) ||
    Boolean(request.returned_at) ||
    [
      "return-pending",
      "return-requested",
      "return_requested",
      "return-approved",
      "return-rejected",
      "partially-returned",
      "returned",
    ].includes(rawReqStatus);

  if (!hasReturnContext) {
    return null;
  }

  const isPending =
    rawRetStatus === "pending" ||
    rawReqStatus === "return-pending" ||
    rawReqStatus === "return-requested" ||
    rawReqStatus === "return_requested";

  const isRejected =
    rawRetStatus === "rejected" ||
    rawReqStatus === "return-rejected";

  const approverName =
    latestReturn?.reviewed_by_name ||
    request.return_reviewed_by_name ||
    "";
  const approverRole = formatRoleLabel(
    latestReturn?.reviewed_by_role || request.return_reviewed_by_role,
  );
  const approverEmail =
    latestReturn?.reviewed_by_email ||
    request.return_reviewed_by_email ||
    "";
  const actionTimestamp =
    latestReturn?.reviewed_at ||
    request.returned_at ||
    "";
  const remarks =
    latestReturn?.faculty_remarks ||
    request.return_remarks ||
    "";

  if (isPending) {
    return (
      <div className="p-4 rounded-xl bg-[#FFFBEB] border border-[#F59E0B]/30 space-y-1.5 text-xs">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-[#92400E] flex items-center gap-1.5">
          <Clock className="w-3.5 h-3.5" aria-hidden="true" /> Return Approval Details
        </p>
        <p className="text-[#4B5565]">
          Status: <span className="font-semibold text-[#B45309]">Pending</span>
        </p>
        <p className="text-[#92400E] font-medium">Awaiting Faculty Approval</p>
      </div>
    );
  }

  if (isRejected) {
    return (
      <div className="p-4 rounded-xl bg-[#FEF2F2] border border-[#DC2626]/20 space-y-1.5 text-xs">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-[#991B1B] flex items-center gap-1.5">
          <XCircle className="w-3.5 h-3.5" aria-hidden="true" /> Return Approval Details
        </p>
        <p className="text-[#4B5565]">
          Status: <span className="font-semibold text-[#B91C1C]">Rejected</span>
        </p>
        {approverName && (
          <p className="text-[#4B5565]">
            Rejected By: <span className="font-semibold text-[#111827]">{approverName}</span>
          </p>
        )}
        {approverRole && (
          <p className="text-[#4B5565]">
            Reviewer Role: <span className="font-medium text-[#111827]">{approverRole}</span>
          </p>
        )}
        {approverEmail && (
          <p className="text-[#4B5565] flex items-center gap-1.5 flex-wrap">
            <span>Faculty Email:</span>
            <a
              href={`mailto:${approverEmail}`}
              className="font-medium text-[#1D4ED8] hover:underline inline-flex items-center gap-1"
            >
              <Mail className="w-3 h-3" aria-hidden="true" />
              {approverEmail}
            </a>
          </p>
        )}
        <p className="text-[#4B5565]">
          Rejection Date:{" "}
          <span className="font-medium text-[#111827]">
            {actionTimestamp ? formatDateLongIST(actionTimestamp) : "N/A"}
          </span>
        </p>
        <p className="text-[#4B5565]">
          Rejection Time:{" "}
          <span className="font-mono font-medium text-[#111827]">
            {actionTimestamp ? formatTime12hIST(actionTimestamp) : "N/A"}
          </span>
        </p>
        {remarks && (
          <p className="text-[#4B5565]">
            Rejection Remarks: <span className="font-medium text-[#111827]">{remarks}</span>
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="p-4 rounded-xl bg-[#F0FDF4] border border-[#16A34A]/25 space-y-1.5 text-xs">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-[#166534] flex items-center gap-1.5">
        <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" /> Return Approval Details
      </p>
      <p className="text-[#4B5565] flex items-center gap-1.5">
        <span>Status:</span>
        <span className="font-semibold text-[#15803D] inline-flex items-center gap-1">
          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
          {rawReqStatus === "partially-returned" && rawRetStatus !== "approved" && rawRetStatus !== "completed"
            ? "Partially Returned"
            : "Approved"}
        </span>
      </p>
      {approverName && (
        <p className="text-[#4B5565]">
          Approved By: <span className="font-semibold text-[#111827]">{approverName}</span>
        </p>
      )}
      {approverRole && (
        <p className="text-[#4B5565]">
          Approver Role: <span className="font-medium text-[#111827]">{approverRole}</span>
        </p>
      )}
      {approverEmail && (
        <p className="text-[#4B5565] flex items-center gap-1.5 flex-wrap">
          <span>Faculty Email:</span>
          <a
            href={`mailto:${approverEmail}`}
            className="font-medium text-[#1D4ED8] hover:underline inline-flex items-center gap-1"
          >
            <Mail className="w-3 h-3" aria-hidden="true" />
            {approverEmail}
          </a>
        </p>
      )}
      <p className="text-[#4B5565]">
        Approval Date:{" "}
        <span className="font-medium text-[#111827]">
          {actionTimestamp ? formatDateLongIST(actionTimestamp) : "N/A"}
        </span>
      </p>
      <p className="text-[#4B5565]">
        Approval Time:{" "}
        <span className="font-mono font-medium text-[#111827]">
          {actionTimestamp ? formatTime12hIST(actionTimestamp) : "N/A"}
        </span>
      </p>
      {remarks && (
        <p className="text-[#4B5565]">
          Approval Remarks: <span className="font-medium text-[#111827]">{remarks}</span>
        </p>
      )}
    </div>
  );
};
