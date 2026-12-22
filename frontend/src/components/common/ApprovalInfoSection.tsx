import React from "react";
import { CheckCircle2, Clock, Mail, ShieldCheck, XCircle } from "lucide-react";
import type { BorrowRequest } from "../../types";
import { formatDateLongIST, formatTime12hIST } from "../../utils/timestamp";

interface ApprovalInfoSectionProps {
  request: BorrowRequest;
}

export const ApprovalInfoSection: React.FC<ApprovalInfoSectionProps> = ({ request }) => {
  const rawStatus = String(request.status || "").toLowerCase();
  const isPending = rawStatus === "pending";
  const isRejected = rawStatus === "rejected" || String(request.approval_status || "").toLowerCase() === "rejected";

  const facultyName = request.approved_by_name || request.approver_name || "";
  const facultyEmail = request.approved_by_email || "";
  const actionTimestamp = request.approved_at || (request as unknown as { reviewed_at?: string }).reviewed_at || "";
  const remarks = request.approval_remarks || request.rejection_reason || "";

  if (isPending) {
    return (
      <div className="p-4 rounded-xl bg-[#FFFBEB] border border-[#F59E0B]/30 space-y-1.5 text-xs">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-[#92400E] flex items-center gap-1.5">
          <Clock className="w-3.5 h-3.5" aria-hidden="true" /> Approval Information
        </p>
        <p className="text-[#4B5565]">
          Status: <span className="font-semibold text-[#B45309]">Pending</span>
        </p>
        <p className="text-[#92400E] font-medium">Awaiting faculty approval</p>
      </div>
    );
  }

  if (isRejected) {
    return (
      <div className="p-4 rounded-xl bg-[#FEF2F2] border border-[#DC2626]/20 space-y-1.5 text-xs">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-[#991B1B] flex items-center gap-1.5">
          <XCircle className="w-3.5 h-3.5" aria-hidden="true" /> Approval Information
        </p>
        <p className="text-[#4B5565]">
          Status: <span className="font-semibold text-[#B91C1C]">Rejected</span>
        </p>
        <p className="text-[#4B5565]">
          Rejected By:{" "}
          <span className="font-semibold text-[#111827]">
            {facultyName ? `Rejected by ${facultyName}` : "Not yet recorded"}
          </span>
        </p>
        {facultyEmail && (
          <p className="text-[#4B5565] flex items-center gap-1.5 flex-wrap">
            <span>Faculty Email:</span>
            <a
              href={`mailto:${facultyEmail}`}
              className="font-medium text-[#1D4ED8] hover:underline inline-flex items-center gap-1"
            >
              <Mail className="w-3 h-3" aria-hidden="true" />
              {facultyEmail}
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
            Remarks: <span className="font-medium text-[#111827]">{remarks}</span>
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="p-4 rounded-xl bg-[#F0FDF4] border border-[#16A34A]/25 space-y-1.5 text-xs">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-[#166534] flex items-center gap-1.5">
        <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" /> Approval Information
      </p>
      <p className="text-[#4B5565] flex items-center gap-1.5">
        <span>Status:</span>
        <span className="font-semibold text-[#15803D] inline-flex items-center gap-1">
          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
          {request.approval_status || "Approved"}
        </span>
      </p>
      <p className="text-[#4B5565]">
        Approved By:{" "}
        <span className="font-semibold text-[#111827]">
          {facultyName || "Not yet approved"}
        </span>
      </p>
      {facultyEmail && (
        <p className="text-[#4B5565] flex items-center gap-1.5 flex-wrap">
          <span>Faculty Email:</span>
          <a
            href={`mailto:${facultyEmail}`}
            className="font-medium text-[#1D4ED8] hover:underline inline-flex items-center gap-1"
          >
            <Mail className="w-3 h-3" aria-hidden="true" />
            {facultyEmail}
          </a>
        </p>
      )}
      <p className="text-[#4B5565]">
        Approval Date:{" "}
        <span className="font-medium text-[#111827]">
          {actionTimestamp ? formatDateLongIST(actionTimestamp) : "Not yet approved"}
        </span>
      </p>
      <p className="text-[#4B5565]">
        Approval Time:{" "}
        <span className="font-mono font-medium text-[#111827]">
          {actionTimestamp ? formatTime12hIST(actionTimestamp) : "Not yet approved"}
        </span>
      </p>
      {remarks && (
        <p className="text-[#4B5565]">
          Remarks: <span className="font-medium text-[#111827]">{remarks}</span>
        </p>
      )}
    </div>
  );
};
