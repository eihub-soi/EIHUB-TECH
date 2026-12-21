import React, { useCallback, useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { mockEngine } from "../services/mockEngine";
import { formatDateOnly } from "../utils/timestamp";
import { generateStudentReceiptPdf } from "../utils/pdfGenerator";
import { buildApiUrl, getAuthHeaders } from "../utils/api";
import { auth as firebaseAuth } from "../firebase/client";
import { BorrowRequest, RequestStatus } from "../types";
import {
  CheckCircle2,
  XCircle,
  RotateCcw,
  AlertTriangle,
  Download,
  RefreshCw,
  User,
  ShieldCheck,
  Building,
  Layers,
  ArrowLeft,
} from "lucide-react";
import { toast } from "sonner";

export const VerifyReceipt: React.FC = () => {
  const { requestCode } = useParams<{ requestCode: string }>();
  const navigate = useNavigate();
  const [request, setRequest] = useState<BorrowRequest | null>(null);
  const [canUpdateStatus, setCanUpdateStatus] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [updatingStatus, setUpdatingStatus] = useState<boolean>(false);
  const [actionNotes, setActionNotes] = useState<string>("");
  const [returnCondition, setReturnCondition] = useState<string>("Good");
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<boolean>(false);

  const verifyTransaction = useCallback(async () => {
    if (!requestCode) {
      setError("No reference code provided.");
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      let req: BorrowRequest | undefined;
      let staffCanUpdate = false;

      // 1. Always query live backend verification API first (database is the source of truth)
      try {
        const headers: Record<string, string> = {};
        if (firebaseAuth?.currentUser) {
          const authHeaders = await getAuthHeaders();
          if (authHeaders.Authorization) {
            headers.Authorization = authHeaders.Authorization;
          }
        }
        const response = await fetch(
          buildApiUrl(`/api/requests/verify/${encodeURIComponent(requestCode)}`),
          { headers },
        );
        if (response.ok) {
          const rawJson = await response.json();
          const rawData =
            rawJson?.request && typeof rawJson.request === "object"
              ? rawJson.request
              : rawJson;
          staffCanUpdate = Boolean(rawJson?.can_update_status);

          if (rawData?.id || rawData?.request_code) {
            req = {
              id: rawData.id,
              request_code: rawData.request_code,
              verification_token: rawData.verification_token,
              student_id: rawData.student_id || "",
              student_name: rawData.student_name || "Protected (Sign in to view)",
              student_register_no: rawData.student_register_no || "Protected",
              student_email: rawData.student_email || "Protected",
              student_department: rawData.student_department,
              component_id: rawData.component_id || "",
              component_sku: rawData.component_sku || undefined,
              component_name: rawData.component_name,
              component_category: rawData.component_category,
              component_image: rawData.component_image,
              quantity: rawData.quantity ?? 1,
              purpose: rawData.purpose || rawData.notes || "Protected (Sign in to view)",
              status: rawData.status,
              approved_by: rawData.approved_by,
              approved_by_name: rawData.approved_by_name,
              rejection_reason: rawData.rejection_reason || rawData.reject_reason,
              requested_at: rawData.requested_at || rawData.created_at,
              approved_at: rawData.approved_at || rawData.reviewed_at,
              expected_return_at: rawData.expected_return_at || rawData.requested_at || rawData.created_at,
              returned_at: rawData.returned_at,
              return_condition: rawData.return_condition || "Good / Fully Functional",
              created_at: rawData.created_at || rawData.requested_at,
              items: Array.isArray(rawData.items) ? rawData.items : undefined,
            };
          }
        }
      } catch (fetchErr) {
        console.error("Failed to query public verification endpoint:", fetchErr);
      }

      // 2. Dev-only mock fallback when VITE_ENABLE_MOCK_ENGINE === "true"
      if (!req && mockEngine.isMockEnabled()) {
        req = mockEngine
          .getRequests()
          .find(
            (r) =>
              r.verification_token === requestCode ||
              r.request_code.toLowerCase() === requestCode.toLowerCase(),
          );
      }

      if (req) {
        setRequest(req);
        setCanUpdateStatus(staffCanUpdate);
      } else {
        setError(
          `Transaction reference "${requestCode}" could not be found in our secure database registry.`,
        );
      }
    } catch (err) {
      console.error("Error during transaction verification:", err);
      setError("An unexpected error occurred while verifying the transaction.");
    } finally {
      setLoading(false);
    }
  }, [requestCode]);

  useEffect(() => {
    verifyTransaction();
  }, [verifyTransaction]);

  const handleStatusUpdate = async (action: "approve" | "reject" | "return") => {
    if (!request) return;
    setUpdatingStatus(true);
    try {
      const headers = await getAuthHeaders();
      let endpoint = "";
      let body: Record<string, unknown> = {};

      if (action === "approve") {
        endpoint = `/api/requests/${encodeURIComponent(request.id)}/approve`;
        body = { notes: actionNotes.trim() || "Verified and issued via QR receipt" };
      } else if (action === "reject") {
        endpoint = `/api/requests/${encodeURIComponent(request.id)}/reject`;
        body = { reason: actionNotes.trim() || "Rejected via QR verification" };
      } else {
        endpoint = `/api/requests/${encodeURIComponent(request.id)}/return-process`;
        body = {
          condition: returnCondition,
          remarks: actionNotes.trim() || "Returned and restocked via QR verification",
        };
      }

      const res = await fetch(buildApiUrl(endpoint), {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.detail || data?.error || `Failed to update status (${res.status})`);
      }

      toast.success(
        action === "approve"
          ? "Request approved and stock issued."
          : action === "reject"
            ? "Request rejected."
            : "Component return verified and stock restored.",
      );
      setActionNotes("");
      await verifyTransaction();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to update request status.";
      toast.error(msg);
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleDownloadReceipt = async () => {
    if (!request) return;
    setDownloading(true);
    try {
      await generateStudentReceiptPdf(request);
      toast.success("Official verification PDF receipt downloaded.");
    } catch (err) {
      console.error(err);
      toast.error("Failed to generate official PDF receipt.");
    } finally {
      setDownloading(false);
    }
  };

  const renderStatusBadge = (status: RequestStatus) => {
    switch (status) {
      case "approved":
        return (
          <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-emerald-50 text-[#16A34A] border border-emerald-200 inline-flex items-center gap-1.5 w-fit">
            <span className="w-1.5 h-1.5 rounded-full bg-[#16A34A]" aria-hidden="true" />
            Approved & Issued
          </span>
        );
      case "pending":
        return (
          <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-amber-50 text-[#B45309] border border-amber-200 inline-flex items-center gap-1.5 w-fit">
            <span className="w-1.5 h-1.5 rounded-full bg-[#B45309]" aria-hidden="true" />
            Pending Approval
          </span>
        );
      case "rejected":
        return (
          <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-red-50 text-[#DC2626] border border-red-200 inline-flex items-center gap-1.5 w-fit">
            <span className="w-1.5 h-1.5 rounded-full bg-[#DC2626]" aria-hidden="true" />
            Rejected
          </span>
        );
      case "returned":
        return (
          <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-blue-50 text-[#1D4ED8] border border-blue-200 inline-flex items-center gap-1.5 w-fit">
            <span className="w-1.5 h-1.5 rounded-full bg-[#1D4ED8]" aria-hidden="true" />
            Returned & Restocked
          </span>
        );
      case "partially-returned":
        return (
          <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-indigo-50 text-indigo-700 border border-indigo-200 inline-flex items-center gap-1.5 w-fit">
            <span className="w-1.5 h-1.5 rounded-full bg-indigo-600" aria-hidden="true" />
            Partially Returned
          </span>
        );
      case "return-pending":
      case "return-requested":
      case "return_requested":
        return (
          <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-sky-50 text-sky-700 border border-sky-200 inline-flex items-center gap-1.5 w-fit">
            <span className="w-1.5 h-1.5 rounded-full bg-sky-600" aria-hidden="true" />
            Return Pending Verification
          </span>
        );
      case "overdue":
        return (
          <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-rose-50 text-rose-700 border border-rose-200 inline-flex items-center gap-1.5 w-fit">
            <span className="w-1.5 h-1.5 rounded-full bg-rose-600" aria-hidden="true" />
            Overdue
          </span>
        );
      default:
        return (
          <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-slate-100 text-[#111827] border border-slate-200 inline-flex items-center gap-1.5 w-fit">
            {String(status || "Unknown")}
          </span>
        );
    }
  };

  const normalizedStatus = (request?.status || "").toLowerCase();
  const canApproveOrReject = canUpdateStatus && normalizedStatus === "pending";
  const canProcessReturn =
    canUpdateStatus &&
    [
      "approved",
      "overdue",
      "return-requested",
      "return_requested",
      "return-approved",
      "partially-returned",
    ].includes(normalizedStatus);

  return (
    <div className="bg-[#F6F7F9] min-h-screen flex items-center justify-center p-4 sm:p-6 text-[#111827]">
      {loading && (
        <div className="text-center space-y-3 bg-white rounded-xl border border-[#E5E7EB] p-8 max-w-sm w-full shadow-xs">
          <RefreshCw className="w-8 h-8 text-[#0B1F4A] animate-spin mx-auto" />
          <h2 className="text-base font-semibold text-[#111827]">
            Verifying Transaction Authenticity
          </h2>
          <p className="text-xs text-[#4B5565]">
            Querying secure EI HUB laboratory registry...
          </p>
        </div>
      )}

      {!loading && error && (
        <div className="bg-white rounded-xl border border-[#E5E7EB] shadow-xs p-8 max-w-md w-full text-center space-y-5">
          <div className="w-14 h-14 text-[#DC2626] mx-auto rounded-xl bg-red-50 border border-red-200 flex items-center justify-center">
            <AlertTriangle className="w-7 h-7" />
          </div>

          <div className="space-y-1.5">
            <h1 className="text-lg font-semibold text-[#111827] tracking-tight">
              Verification Failed
            </h1>
            <p className="text-xs text-[#4B5565] px-2 leading-relaxed">{error}</p>
          </div>

          <div className="pt-4 border-t border-[#E5E7EB]">
            <button
              onClick={() => navigate("/")}
              className="flex items-center justify-center gap-2 w-full py-2.5 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back to Portal Login</span>
            </button>
          </div>
        </div>
      )}

      {!loading && request && (
        <div className="bg-white rounded-xl border border-[#E5E7EB] shadow-xs p-6 sm:p-8 max-w-2xl w-full space-y-6">
          {/* Header */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#E5E7EB]">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 text-[#16A34A] rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center shrink-0">
                <ShieldCheck className="w-6 h-6" aria-hidden="true" />
              </div>
              <div>
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#1D4ED8]">
                  Official EI HUB Verification
                </span>
                <h1 className="text-xl font-semibold text-[#111827] tracking-tight">
                  Transaction Verified
                </h1>
              </div>
            </div>
            <div>{renderStatusBadge(request.status)}</div>
          </div>

          {/* Reference Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-[#F8FAFC] px-4 py-3 rounded-lg border border-[#E5E7EB]">
            <div>
              <span className="text-[10px] uppercase tracking-wider text-[#6B7280] font-semibold block">
                Transaction Reference
              </span>
              <span className="text-sm font-semibold font-mono text-[#0B1F4A] tabular-nums">
                {request.request_code}
              </span>
            </div>
            <div className="text-left sm:text-right">
              <span className="text-[10px] uppercase tracking-wider text-[#6B7280] font-semibold block">
                Requested Date
              </span>
              <span className="text-xs font-medium text-[#111827]">
                {formatDateOnly(request.requested_at)}
              </span>
            </div>
          </div>

          {/* Student & Component Summary */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] space-y-2.5">
              <h3 className="text-xs font-semibold text-[#0B1F4A] flex items-center gap-1.5 border-b border-[#E5E7EB] pb-2">
                <User className="w-3.5 h-3.5" /> Student Information
              </h3>
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between gap-2">
                  <span className="text-[#4B5565]">Full Name</span>
                  <span className="font-semibold text-[#111827] text-right">
                    {request.student_name}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#4B5565]">Register Number</span>
                  <span className="font-semibold text-[#111827] font-mono">
                    {request.student_register_no}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#4B5565]">Email Address</span>
                  <span className="font-medium text-[#111827] truncate max-w-[170px]">
                    {request.student_email}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#4B5565]">Department</span>
                  <span className="font-semibold text-[#111827] text-right">
                    {request.student_department || "N/A"}
                  </span>
                </div>
              </div>
            </div>

            <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] space-y-2.5">
              <h3 className="text-xs font-semibold text-[#0B1F4A] flex items-center gap-1.5 border-b border-[#E5E7EB] pb-2">
                <Layers className="w-3.5 h-3.5" /> Component Summary
              </h3>
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between gap-2">
                  <span className="text-[#4B5565]">Component</span>
                  <span className="font-semibold text-[#111827] text-right truncate max-w-[170px]">
                    {request.component_name || "N/A"}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#4B5565]">SKU / ID</span>
                  <span className="font-semibold text-[#111827] select-all font-mono">
                    {request.component_sku || request.component_id || "—"}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#4B5565]">Category</span>
                  <span className="font-semibold text-[#111827]">
                    {request.component_category || "Lab Hardware"}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#4B5565]">Total Quantity</span>
                  <span className="font-semibold text-[#0B1F4A] tabular-nums">
                    {request.quantity} Unit(s)
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Multi-item breakdown when present */}
          {Array.isArray(request.items) && request.items.length > 0 && (
            <div className="rounded-lg border border-[#E5E7EB] overflow-hidden">
              <div className="bg-[#F8FAFC] px-4 py-2 border-b border-[#E5E7EB] text-xs font-semibold text-[#0B1F4A]">
                Requested Components ({request.items.length})
              </div>
              <div className="divide-y divide-[#E5E7EB]">
                {request.items.map((item) => (
                  <div
                    key={item.id}
                    className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs bg-white"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[#111827] truncate">
                        {item.component_name || "Component"}
                      </div>
                      <div className="text-[11px] text-[#6B7280]">
                        {item.component_sku || item.component_id} • {item.component_category || "Lab Hardware"}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-semibold text-[#111827] tabular-nums">
                        Qty: {item.approved_qty || item.requested_qty || 1}
                      </span>
                      <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase bg-slate-100 text-[#374151]">
                        {item.status || request.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Metadata */}
          <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] space-y-2.5 text-xs">
            <div className="flex items-center gap-1.5 text-[#0B1F4A] font-semibold border-b border-[#E5E7EB] pb-2">
              <Building className="w-3.5 h-3.5" /> Transaction Metadata
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2">
              <div className="flex justify-between">
                <span className="text-[#4B5565]">Approved Date</span>
                <span className="font-semibold text-[#111827]">
                  {request.approved_at ? formatDateOnly(request.approved_at) : "Pending"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#4B5565]">Expected Return</span>
                <span className="font-semibold text-[#111827]">
                  {request.expected_return_at ? formatDateOnly(request.expected_return_at) : "N/A"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#4B5565]">Authorized Issuer</span>
                <span className="font-semibold text-[#111827]">
                  {request.approved_by_name || "Lab Administration"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#4B5565]">Returned Date</span>
                <span className="font-semibold text-[#111827]">
                  {request.returned_at ? formatDateOnly(request.returned_at) : "—"}
                </span>
              </div>
            </div>
            <div className="pt-2 border-t border-[#E5E7EB] flex flex-col gap-1">
              <span className="text-[#4B5565]">Stated Purpose</span>
              <span className="text-[#111827] font-medium whitespace-pre-line">
                {request.purpose}
              </span>
            </div>
          </div>

          {/* Faculty / Admin Status Update Controls */}
          {(canApproveOrReject || canProcessReturn) && (
            <div className="p-4 rounded-lg bg-blue-50/60 border border-blue-200 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-[#0B1F4A]">
                  Update Request Status (Faculty / Admin Action)
                </h3>
                <span className="text-[11px] font-medium text-[#1D4ED8]">
                  Live D1 Update
                </span>
              </div>

              {canProcessReturn && (
                <div className="flex items-center gap-3 text-xs">
                  <label className="font-medium text-[#374151]">Return Condition:</label>
                  <select
                    value={returnCondition}
                    onChange={(e) => setReturnCondition(e.target.value)}
                    disabled={updatingStatus}
                    className="px-2.5 py-1.5 rounded-lg border border-[#D1D5DB] bg-white text-[#111827] text-xs font-medium outline-none focus:border-[#0B1F4A]"
                  >
                    <option value="Good">Good / Functional</option>
                    <option value="Fair">Fair / Minor Wear</option>
                    <option value="Damaged">Damaged / Needs Inspection</option>
                  </select>
                </div>
              )}

              <input
                type="text"
                value={actionNotes}
                onChange={(e) => setActionNotes(e.target.value)}
                disabled={updatingStatus}
                placeholder={
                  canApproveOrReject
                    ? "Optional approval remarks or rejection reason..."
                    : "Optional return inspection remarks..."
                }
                className="w-full px-3 py-2 rounded-lg border border-[#D1D5DB] bg-white text-xs text-[#111827] placeholder:text-[#9CA3AF] outline-none focus:border-[#0B1F4A]"
              />

              <div className="flex flex-wrap gap-2.5">
                {canApproveOrReject && (
                  <>
                    <button
                      onClick={() => handleStatusUpdate("approve")}
                      disabled={updatingStatus}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{updatingStatus ? "Updating..." : "Approve & Issue"}</span>
                    </button>
                    <button
                      onClick={() => handleStatusUpdate("reject")}
                      disabled={updatingStatus}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer"
                    >
                      <XCircle className="w-4 h-4" />
                      <span>Reject Request</span>
                    </button>
                  </>
                )}

                {canProcessReturn && (
                  <button
                    onClick={() => handleStatusUpdate("return")}
                    disabled={updatingStatus}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>{updatingStatus ? "Updating..." : "Mark Returned & Restock"}</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {!canUpdateStatus && (
            <div className="px-4 py-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[#4B5565]">
              <span>Faculty or Admin? Sign in to approve, reject, or mark components returned.</span>
              <button
                onClick={() => navigate("/")}
                className="text-[#0B1F4A] font-semibold hover:underline shrink-0 text-left sm:text-right cursor-pointer"
              >
                Sign in on Portal →
              </button>
            </div>
          )}

          {/* Action Buttons */}
          <div className="pt-2 border-t border-[#E5E7EB] flex flex-col sm:flex-row gap-3">
            <button
              onClick={handleDownloadReceipt}
              disabled={downloading}
              className="flex items-center justify-center gap-2 flex-1 py-2.5 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] disabled:opacity-50 text-white font-semibold text-xs transition-colors cursor-pointer"
            >
              {downloading ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              <span>Download Official PDF Receipt</span>
            </button>

            <button
              onClick={() => navigate("/")}
              className="flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-white hover:bg-[#F8FAFC] text-[#111827] border border-[#D1D5DB] text-xs font-semibold transition-colors cursor-pointer"
            >
              <span>Back to Portal</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
