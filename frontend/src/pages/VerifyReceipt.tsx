import React, { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { mockEngine } from "../services/mockEngine";
import { formatDateOnly } from "../utils/timestamp";
import { extractDueDate, parsePurpose } from "../utils/purposeParser";
import { generateStudentReceiptPdf } from "../utils/pdfGenerator";
import { buildApiUrl, getAuthHeaders } from "../utils/api";
import { auth as firebaseAuth } from "../firebase/client";
import { BorrowRequest, ComponentItem, RequestStatus } from "../types";
import { StudentPhoneLink } from "../components/common/StudentPhoneLink";
import { ReturnApprovalInfoSection } from "../components/common/ReturnApprovalInfoSection";
import {
  AlertTriangle,
  ArrowLeft,
  Building,
  CheckCircle2,
  Download,
  ExternalLink,
  Layers,
  Package,
  Printer,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  User,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";

type ComponentVerifyItem = ComponentItem & {
  stock_status?: "in_stock" | "low_stock" | "out_of_stock";
};

export const VerifyReceipt: React.FC = () => {
  const { requestCode } = useParams<{ requestCode: string }>();
  const location = useLocation();
  const navigate = useNavigate();

  const [verifiedType, setVerifiedType] = useState<"request" | "component" | null>(null);
  const [request, setRequest] = useState<BorrowRequest | null>(null);
  const [componentItem, setComponentItem] = useState<ComponentVerifyItem | null>(null);
  const [viewerRole, setViewerRole] = useState<string | null>(null);
  const [canUpdateStatus, setCanUpdateStatus] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [updatingStatus, setUpdatingStatus] = useState<boolean>(false);
  const [actionNotes, setActionNotes] = useState<string>("");
  const [returnCondition, setReturnCondition] = useState<string>("Good");
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<boolean>(false);

  const handleGoBack = () => {
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate("/");
    }
  };

  const verifyTransaction = useCallback(async () => {
    if (!requestCode) {
      setError("No QR reference code provided.");
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    setVerifiedType(null);
    setRequest(null);
    setComponentItem(null);

    try {
      let req: BorrowRequest | undefined;
      let comp: ComponentVerifyItem | undefined;
      let staffCanUpdate = false;
      let role: string | null = null;
      let authErrorMessage: string | null = null;

      const isComponentRoute = location.pathname.startsWith("/verify-component/");
      const verifyEndpoint = isComponentRoute
        ? `/api/components/verify/${encodeURIComponent(requestCode)}`
        : `/api/requests/verify/${encodeURIComponent(requestCode)}`;

      // 1. Always query live backend verification API first (Cloudflare D1 is the source of truth)
      try {
        const headers: Record<string, string> = {};
        if (firebaseAuth?.currentUser) {
          const authHeaders = await getAuthHeaders();
          if (authHeaders.Authorization) {
            headers.Authorization = authHeaders.Authorization;
          }
        }
        const response = await fetch(buildApiUrl(verifyEndpoint), { headers });
        if (response.ok) {
          const rawJson = await response.json();
          staffCanUpdate = Boolean(rawJson?.can_update_status);
          role = typeof rawJson?.viewer_role === "string" ? rawJson.viewer_role : null;

          if (rawJson?.type === "component" && rawJson?.component) {
            const c = rawJson.component;
            comp = {
              id: c.id,
              sku: c.sku || c.id,
              name: c.name || "Unknown Component",
              category: c.category || "General",
              description: c.description || "",
              total_stock: Number(c.total_stock ?? 0),
              available_stock: Number(c.available_stock ?? 0),
              borrowed_stock: Number(c.borrowed_stock ?? 0),
              cabinet: c.cabinet || "",
              shelf: c.shelf || "",
              location: c.location || "",
              location_details: c.location_details || "",
              image_url: c.image_url || "",
              unit: c.unit || "pcs",
              unit_cost: Number(c.unit_cost ?? 0),
              created_at: c.created_at || "",
              updated_at: c.updated_at || "",
              stock_status: c.stock_status,
            };
          } else {
            const rawData =
              rawJson?.request && typeof rawJson.request === "object"
                ? rawJson.request
                : rawJson;

            if (rawData?.id || rawData?.request_code) {
              const dueDate = extractDueDate({
                expected_return_at: rawData.expected_return_at,
                purpose: rawData.purpose,
                notes: rawData.notes,
              });
              req = {
                id: rawData.id,
                request_code: rawData.request_code || rawData.id,
                verification_token: rawData.verification_token,
                student_id: rawData.student_id || "",
                student_name: rawData.student_name || "Protected (Sign in to view)",
                student_register_no: rawData.student_register_no || "Protected",
                student_email: rawData.student_email || "Protected",
                student_phone: rawData.student_phone ?? null,
                student_department: rawData.student_department,
                student_year: rawData.student_year,
                component_id: rawData.component_id || "",
                component_sku: rawData.component_sku || undefined,
                component_name: rawData.component_name,
                component_category: rawData.component_category,
                component_image: rawData.component_image,
                quantity: rawData.quantity ?? 1,
                total_requested_qty: rawData.total_requested_qty,
                total_approved_qty: rawData.total_approved_qty,
                total_returned_qty: rawData.total_returned_qty,
                purpose: rawData.purpose || rawData.notes || "Protected (Sign in to view)",
                notes: rawData.notes,
                status: rawData.status,
                approved_by: rawData.approved_by,
                approved_by_name: rawData.approved_by_name,
                return_reviewed_by: rawData.return_reviewed_by,
                return_reviewed_by_name: rawData.return_reviewed_by_name,
                rejection_reason: rawData.rejection_reason || rawData.reject_reason,
                requested_at: rawData.requested_at || rawData.created_at,
                approved_at: rawData.approved_at || rawData.reviewed_at,
                expected_return_at: dueDate || "",
                returned_at: rawData.returned_at,
                return_condition: rawData.return_condition || "",
                return_remarks: rawData.return_remarks,
                return_history: Array.isArray(rawData.return_history) ? rawData.return_history : undefined,
                created_at: rawData.created_at || rawData.requested_at,
                items: Array.isArray(rawData.items) ? rawData.items : undefined,
              };
            }
          }
        } else if (response.status === 401 || response.status === 403) {
          const errData = await response.json().catch(() => ({}));
          authErrorMessage =
            errData?.detail || "You are not authorized to view this QR record.";
        }
      } catch (fetchErr) {
        console.error("Failed to query verification endpoint:", fetchErr);
      }

      // 2. Dev-only mock fallback when VITE_ENABLE_MOCK_ENGINE === "true"
      if (!req && !comp && !authErrorMessage && mockEngine.isMockEnabled()) {
        if (!isComponentRoute) {
          req = mockEngine
            .getRequests()
            .find(
              (r) =>
                r.verification_token === requestCode ||
                r.request_code.toLowerCase() === requestCode.toLowerCase() ||
                r.id === requestCode,
            );
        }
        if (!req) {
          const foundComp = mockEngine
            .getComponents()
            .find(
              (c) =>
                c.id === requestCode ||
                (c.sku && c.sku.toLowerCase() === requestCode.toLowerCase()),
            );
          if (foundComp) {
            comp = foundComp;
          }
        }
      }

      if (comp) {
        setVerifiedType("component");
        setComponentItem(comp);
        setViewerRole(role);
        setCanUpdateStatus(false);
      } else if (req) {
        setVerifiedType("request");
        setRequest(req);
        setViewerRole(role);
        setCanUpdateStatus(staffCanUpdate);
      } else if (authErrorMessage) {
        setError(authErrorMessage);
      } else {
        setError(
          `QR reference "${requestCode}" is invalid, expired, or could not be found in the database registry.`,
        );
      }
    } catch (err) {
      console.error("Error during QR verification:", err);
      setError("An unexpected error occurred while verifying the QR code.");
    } finally {
      setLoading(false);
    }
  }, [location.pathname, requestCode]);

  useEffect(() => {
    verifyTransaction();
  }, [verifyTransaction]);

  const handleStatusUpdate = async (action: "approve" | "reject" | "return") => {
    if (!request || updatingStatus) return;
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
    if (!request || downloading) return;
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

  const handlePrint = () => {
    window.print();
  };

  const handleViewDetails = () => {
    if (!viewerRole) return;
    if (verifiedType === "component") {
      if (viewerRole === "admin") navigate("/admin/inventory");
      else if (viewerRole === "faculty") navigate("/faculty/inventory");
      else navigate("/student/browse");
      return;
    }
    if (viewerRole === "admin") navigate("/admin/requests");
    else if (viewerRole === "faculty") navigate("/faculty/requests");
    else navigate("/student/my-requests");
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

  const renderStockStatusBadge = (comp: ComponentVerifyItem) => {
    const avail = comp.available_stock ?? 0;
    const status =
      comp.stock_status ||
      (avail <= 0 ? "out_of_stock" : avail <= 5 ? "low_stock" : "in_stock");
    if (status === "out_of_stock") {
      return (
        <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-red-50 text-[#DC2626] border border-red-200 inline-flex items-center gap-1.5 w-fit">
          <span className="w-1.5 h-1.5 rounded-full bg-[#DC2626]" aria-hidden="true" />
          Out of Stock
        </span>
      );
    }
    if (status === "low_stock") {
      return (
        <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-amber-50 text-[#B45309] border border-amber-200 inline-flex items-center gap-1.5 w-fit">
          <span className="w-1.5 h-1.5 rounded-full bg-[#B45309]" aria-hidden="true" />
          Low Stock
        </span>
      );
    }
    return (
      <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-emerald-50 text-[#16A34A] border border-emerald-200 inline-flex items-center gap-1.5 w-fit">
        <span className="w-1.5 h-1.5 rounded-full bg-[#16A34A]" aria-hidden="true" />
        In Stock
      </span>
    );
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

  const dueDate = request ? extractDueDate(request) : null;
  const requestedQtyTotal =
    request?.total_requested_qty ??
    (Array.isArray(request?.items) && request.items.length > 0
      ? request.items.reduce((acc, it) => acc + Number(it.requested_qty ?? 0), 0)
      : request?.quantity ?? 0);
  const approvedQtyTotal =
    request?.total_approved_qty ??
    (Array.isArray(request?.items) && request.items.length > 0
      ? request.items.reduce((acc, it) => acc + Number(it.approved_qty ?? 0), 0)
      : ["approved", "overdue", "returned", "partially-returned", "return-requested", "return_requested", "return-approved"].includes(normalizedStatus)
        ? request?.quantity ?? 0
        : 0);

  return (
    <div className="bg-[#F6F7F9] min-h-screen flex items-center justify-center p-4 sm:p-6 text-[#111827] print:bg-white print:p-0">
      {loading && (
        <div className="text-center space-y-3 bg-white rounded-xl border border-[#E5E7EB] p-8 max-w-sm w-full shadow-xs">
          <RefreshCw className="w-8 h-8 text-[#0B1F4A] animate-spin mx-auto" />
          <h2 className="text-base font-semibold text-[#111827]">
            Verifying QR Reference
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
              type="button"
              onClick={handleGoBack}
              className="flex items-center justify-center gap-2 w-full py-2.5 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back</span>
            </button>
          </div>
        </div>
      )}

      {!loading && verifiedType === "component" && componentItem && (
        <div className="bg-white rounded-xl border border-[#E5E7EB] shadow-xs p-6 sm:p-8 max-w-2xl w-full space-y-6 print:border-none print:shadow-none">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#E5E7EB]">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 text-[#0B1F4A] rounded-lg bg-blue-50 border border-blue-200 flex items-center justify-center shrink-0">
                <Package className="w-6 h-6" aria-hidden="true" />
              </div>
              <div>
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#1D4ED8]">
                  Laboratory Component Verification
                </span>
                <h1 className="text-xl font-semibold text-[#111827] tracking-tight">
                  {componentItem.name}
                </h1>
              </div>
            </div>
            <div>{renderStockStatusBadge(componentItem)}</div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
              <span className="text-[10px] uppercase tracking-wider text-[#6B7280] font-semibold block">
                Total Quantity
              </span>
              <span className="text-lg font-semibold text-[#111827] tabular-nums">
                {componentItem.total_stock} {componentItem.unit || "pcs"}
              </span>
            </div>
            <div className="p-3.5 rounded-lg bg-emerald-50/60 border border-emerald-200">
              <span className="text-[10px] uppercase tracking-wider text-[#16A34A] font-semibold block">
                Available Quantity
              </span>
              <span className="text-lg font-semibold text-[#16A34A] tabular-nums">
                {componentItem.available_stock} {componentItem.unit || "pcs"}
              </span>
            </div>
            <div className="p-3.5 rounded-lg bg-amber-50/60 border border-amber-200">
              <span className="text-[10px] uppercase tracking-wider text-[#B45309] font-semibold block">
                Outstanding Quantity
              </span>
              <span className="text-lg font-semibold text-[#B45309] tabular-nums">
                {componentItem.borrowed_stock} {componentItem.unit || "pcs"}
              </span>
            </div>
          </div>

          <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] space-y-2.5 text-xs">
            <div className="flex items-center gap-1.5 text-[#0B1F4A] font-semibold border-b border-[#E5E7EB] pb-2">
              <Layers className="w-3.5 h-3.5" /> Component Specifications &amp; Storage
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2">
              <div className="flex justify-between gap-2">
                <span className="text-[#4B5565]">Unique Component ID</span>
                <span className="font-semibold text-[#111827] font-mono select-all">
                  {componentItem.id}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#4B5565]">SKU</span>
                <span className="font-semibold text-[#111827] font-mono">
                  {componentItem.sku || componentItem.id}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#4B5565]">Category</span>
                <span className="font-semibold text-[#111827]">
                  {componentItem.category}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#4B5565]">Location</span>
                <span className="font-semibold text-[#111827] text-right">
                  {[componentItem.location, componentItem.cabinet, componentItem.shelf]
                    .filter(Boolean)
                    .join(" • ") || "Lab Storage"}
                </span>
              </div>
            </div>
            {componentItem.description && (
              <div className="pt-2 border-t border-[#E5E7EB] flex flex-col gap-1">
                <span className="text-[#4B5565]">Description</span>
                <span className="text-[#111827] font-medium whitespace-pre-line">
                  {componentItem.description}
                </span>
              </div>
            )}
          </div>

          <div className="pt-2 border-t border-[#E5E7EB] flex flex-wrap gap-3 print:hidden">
            {viewerRole && (
              <button
                type="button"
                onClick={handleViewDetails}
                className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white font-semibold text-xs transition-colors cursor-pointer"
              >
                <ExternalLink className="w-4 h-4" />
                <span>View Details</span>
              </button>
            )}
            <button
              type="button"
              onClick={handlePrint}
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-white hover:bg-[#F8FAFC] text-[#111827] border border-[#D1D5DB] text-xs font-semibold transition-colors cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>Print</span>
            </button>
            <button
              type="button"
              onClick={handleGoBack}
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-white hover:bg-[#F8FAFC] text-[#111827] border border-[#D1D5DB] text-xs font-semibold transition-colors cursor-pointer ml-auto"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back</span>
            </button>
          </div>
        </div>
      )}

      {!loading && verifiedType === "request" && request && (
        <div className="bg-white rounded-xl border border-[#E5E7EB] shadow-xs p-6 sm:p-8 max-w-2xl w-full space-y-6 print:border-none print:shadow-none">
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
                  Request &amp; Transaction Verified
                </h1>
              </div>
            </div>
            <div>{renderStatusBadge(request.status)}</div>
          </div>

          {/* Reference Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-[#F8FAFC] px-4 py-3 rounded-lg border border-[#E5E7EB]">
            <div>
              <span className="text-[10px] uppercase tracking-wider text-[#6B7280] font-semibold block">
                Request / Transaction ID
              </span>
              <span className="text-sm font-semibold font-mono text-[#0B1F4A] tabular-nums">
                {request.request_code}
              </span>
              <span className="text-[10px] font-mono text-[#6B7280] block">
                {request.id}
              </span>
            </div>
            <div>
              <span className="text-[10px] uppercase tracking-wider text-[#6B7280] font-semibold block">
                Request Date
              </span>
              <span className="text-xs font-medium text-[#111827]">
                {request.requested_at ? formatDateOnly(request.requested_at) : "N/A"}
              </span>
            </div>
            <div className="text-left sm:text-right">
              <span className="text-[10px] uppercase tracking-wider text-[#6B7280] font-semibold block">
                Due Date
              </span>
              <span className="text-xs font-semibold text-[#111827]">
                {dueDate ? formatDateOnly(dueDate) : "N/A"}
              </span>
            </div>
          </div>

          {/* Student & Component Summary */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] space-y-2.5">
              <h3 className="text-xs font-semibold text-[#0B1F4A] flex items-center gap-1.5 border-b border-[#E5E7EB] pb-2">
                <User className="w-3.5 h-3.5" /> Student Details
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
                <div className="flex justify-between gap-2">
                  <span className="text-[#4B5565]">Academic Year</span>
                  <span className="font-semibold text-[#111827] text-right">
                    {request.student_year || "Not Provided"}
                  </span>
                </div>
                {canUpdateStatus && (
                  <div className="flex justify-between items-center gap-2">
                    <span className="text-[#4B5565]">Mobile Number</span>
                    <StudentPhoneLink phone={request.student_phone} />
                  </div>
                )}
              </div>
            </div>

            <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] space-y-2.5">
              <h3 className="text-xs font-semibold text-[#0B1F4A] flex items-center gap-1.5 border-b border-[#E5E7EB] pb-2">
                <Layers className="w-3.5 h-3.5" /> Component Details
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
                  <span className="text-[#4B5565]">Requested / Approved</span>
                  <span className="font-semibold text-[#0B1F4A] tabular-nums">
                    {requestedQtyTotal} / {approvedQtyTotal} Unit(s)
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
                        Req: {item.requested_qty ?? 0} | Appr: {item.approved_qty ?? 0}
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

          {/* Return Approval Details (shown for authorized viewer / staff or owner when return exists) */}
          {(canUpdateStatus || viewerRole) && (
            <ReturnApprovalInfoSection request={request} />
          )}

          {/* Metadata */}
          <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] space-y-2.5 text-xs">
            <div className="flex items-center gap-1.5 text-[#0B1F4A] font-semibold border-b border-[#E5E7EB] pb-2">
              <Building className="w-3.5 h-3.5" /> Approval &amp; Return Details
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2">
              <div className="flex justify-between">
                <span className="text-[#4B5565]">Issue Date</span>
                <span className="font-semibold text-[#111827]">
                  {request.approved_at ? formatDateOnly(request.approved_at) : "Pending"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#4B5565]">Due Date</span>
                <span className="font-semibold text-[#111827]">
                  {dueDate ? formatDateOnly(dueDate) : "N/A"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#4B5565]">Faculty / Approver</span>
                <span className="font-semibold text-[#111827]">
                  {request.approved_by_name || "Pending Approval"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#4B5565]">Actual Return Date</span>
                <span className="font-semibold text-[#111827]">
                  {request.returned_at ? formatDateOnly(request.returned_at) : "—"}
                </span>
              </div>
              {request.return_reviewed_by_name && (
                <div className="flex justify-between">
                  <span className="text-[#4B5565]">Return Verified By</span>
                  <span className="font-semibold text-[#111827]">
                    {request.return_reviewed_by_name}
                  </span>
                </div>
              )}
              {request.return_condition && (
                <div className="flex justify-between">
                  <span className="text-[#4B5565]">Return Condition</span>
                  <span className="font-semibold text-[#111827]">
                    {request.return_condition}
                  </span>
                </div>
              )}
            </div>
            <div className="pt-2 border-t border-[#E5E7EB] flex flex-col gap-1">
              <span className="text-[#4B5565]">Stated Purpose</span>
              <span className="text-[#111827] font-medium whitespace-pre-line">
                {request.purpose === "Protected (Sign in to view)"
                  ? request.purpose
                  : parsePurpose(request.purpose || request.notes)}
              </span>
            </div>
            {(request.return_remarks || request.rejection_reason) && (
              <div className="pt-2 border-t border-[#E5E7EB] flex flex-col gap-1">
                <span className="text-[#4B5565]">Remarks</span>
                <span className="text-[#111827] font-medium whitespace-pre-line">
                  {request.return_remarks || request.rejection_reason}
                </span>
              </div>
            )}
          </div>

          {/* Faculty / Admin Status Update Controls */}
          {(canApproveOrReject || canProcessReturn) && (
            <div className="p-4 rounded-lg bg-blue-50/60 border border-blue-200 space-y-3 print:hidden">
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
                      type="button"
                      onClick={() => handleStatusUpdate("approve")}
                      disabled={updatingStatus}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{updatingStatus ? "Updating..." : "Approve & Issue"}</span>
                    </button>
                    <button
                      type="button"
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
                    type="button"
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
            <div className="px-4 py-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[#4B5565] print:hidden">
              <span>Faculty or Admin? Sign in to approve, reject, or mark components returned.</span>
              <button
                type="button"
                onClick={() => navigate("/")}
                className="text-[#0B1F4A] font-semibold hover:underline shrink-0 text-left sm:text-right cursor-pointer"
              >
                Sign in on Portal →
              </button>
            </div>
          )}

          {/* Action Buttons */}
          <div className="pt-2 border-t border-[#E5E7EB] flex flex-wrap gap-3 print:hidden">
            {viewerRole && (
              <button
                type="button"
                onClick={handleViewDetails}
                className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-white hover:bg-[#F8FAFC] text-[#111827] border border-[#D1D5DB] text-xs font-semibold transition-colors cursor-pointer"
              >
                <ExternalLink className="w-4 h-4" />
                <span>View Details</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleDownloadReceipt}
              disabled={downloading}
              className="flex items-center justify-center gap-2 flex-1 py-2.5 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] disabled:opacity-50 text-white font-semibold text-xs transition-colors cursor-pointer"
            >
              {downloading ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              <span>Download PDF</span>
            </button>

            <button
              type="button"
              onClick={handlePrint}
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-white hover:bg-[#F8FAFC] text-[#111827] border border-[#D1D5DB] text-xs font-semibold transition-colors cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>Print</span>
            </button>

            <button
              type="button"
              onClick={handleGoBack}
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-white hover:bg-[#F8FAFC] text-[#111827] border border-[#D1D5DB] text-xs font-semibold transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
