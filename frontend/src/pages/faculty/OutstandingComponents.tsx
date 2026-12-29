import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ComponentImage } from "../../components/common/ComponentImage";
import { mockEngine } from "../../services/mockEngine";
import { useD1SyncState } from "../../hooks/useD1SyncState";
import { PageErrorBanner } from "../../components/common/PageDataStatus";
import { StatCard } from "../../components/common/StatCard";
import { BorrowRequest, ComponentItem, Profile } from "../../types";
import { formatDateOnly, parseUTCDate } from "../../utils/timestamp";
import { extractDueDate, parsePurpose } from "../../utils/purposeParser";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { usePagination } from "../../hooks/usePagination";
import { PaginationBar } from "../../components/common/PaginationBar";
import {
  AlertTriangle,
  Boxes,
  Clock,
  Eye,
  Mail,
  MapPin,
  PackageCheck,
  Phone,
  RefreshCw,
  Search,
  User,
  Users,
  X,
} from "lucide-react";

type OutstandingFilter = "all" | "on_time" | "overdue" | "return_pending";

interface OutstandingLineRow {
  rowKey: string;
  request: BorrowRequest;
  componentId: string;
  componentName: string;
  componentSku: string;
  componentCategory: string;
  componentImage: string;
  cabinetLocation: string;
  approvedQty: number;
  returnedQty: number;
  outstandingQty: number;
  studentName: string;
  studentRegisterNo: string;
  studentDepartment: string;
  studentBatch: string;
  studentEmail: string;
  studentPhone: string;
  isOverdue: boolean;
  isReturnPending: boolean;
}

const ACTIVE_LOAN_STATUSES = new Set([
  "approved",
  "overdue",
  "partially-returned",
  "return-requested",
  "return_requested",
  "return-approved",
  "return-rejected",
  "return-pending",
]);

const RETURN_PENDING_STATUSES = new Set([
  "return-requested",
  "return_requested",
  "return-approved",
  "return-pending",
]);

export const OutstandingComponents: React.FC = () => {
  const [requests, setRequests] = useState<BorrowRequest[]>(() => mockEngine.getRequests());
  const [components, setComponents] = useState<ComponentItem[]>(() => mockEngine.getComponents());
  const [profiles, setProfiles] = useState<Profile[]>(() => mockEngine.getProfiles());
  const [searchQuery, setSearchQuery] = useState("");
  const [filter, setFilter] = useState<OutstandingFilter>("all");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [selectedRow, setSelectedRow] = useState<OutstandingLineRow | null>(null);

  useEscapeKey(() => setSelectedRow(null), !!selectedRow);

  const syncLocalState = useCallback(() => {
    setRequests(mockEngine.getRequests());
    setComponents(mockEngine.getComponents());
    setProfiles(mockEngine.getProfiles());
  }, []);

  const { isLoading: isSyncLoading, error: syncError, retry: retrySync } = useD1SyncState(syncLocalState);

  useEffect(() => {
    if (!selectedRow) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedRow(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedRow]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await mockEngine.syncWithD1(true);
      syncLocalState();
    } finally {
      setIsRefreshing(false);
    }
  };

  const outstandingRows = useMemo<OutstandingLineRow[]>(() => {
    const componentById = new Map(components.map((c) => [c.id, c]));
    const profileById = new Map(profiles.map((p) => [p.id, p]));
    const now = new Date();
    const rows: OutstandingLineRow[] = [];

    for (const req of requests) {
      if (req.is_partial_return_record) continue;
      const st = (req.status || "").toLowerCase();
      if (!ACTIVE_LOAN_STATUSES.has(st)) continue;
      if (req.returned_at && st === "returned") continue;

      const profile = profileById.get(req.student_id);
      const studentName = req.student_name || profile?.full_name || "Student";
      const studentRegisterNo =
        req.student_register_no || profile?.register_number || profile?.roll_number || req.student_id || "—";
      const studentDepartment = req.student_department || profile?.department || "—";
      const studentBatch = req.student_batch_name || profile?.batch_name || "";
      const studentEmail = req.student_email || profile?.email || "";
      const studentPhone = profile?.phone || "";

      const dueStr = extractDueDate(req);
      const expectedDate = dueStr ? parseUTCDate(dueStr) : null;
      const isOverdue =
        st === "overdue" || (expectedDate !== null && !Number.isNaN(expectedDate.getTime()) && expectedDate < now);
      const isReturnPending = RETURN_PENDING_STATUSES.has(st);

      const lineItems = Array.isArray(req.items) && req.items.length > 0 ? req.items : null;

      if (lineItems) {
        lineItems.forEach((item, idx) => {
          const approvedQty = Number(item.approved_qty ?? item.requested_qty ?? 0);
          const returnedQty = Number(item.returned_qty ?? 0);
          const outstandingQty = Math.max(
            0,
            item.outstanding_qty !== undefined ? Number(item.outstanding_qty) : approvedQty - returnedQty,
          );
          if (outstandingQty <= 0) return;

          const comp = componentById.get(item.component_id);
          const cabinetLocation = comp
            ? [comp.cabinet, comp.shelf].filter(Boolean).join(" · ") || "Lab Storage"
            : "Lab Storage";

          rows.push({
            rowKey: `${req.id}_${item.id || item.component_id}_${idx}`,
            request: req,
            componentId: item.component_id,
            componentName: item.component_name || comp?.name || "Component",
            componentSku: comp?.sku || "—",
            componentCategory: item.component_category || comp?.category || "Hardware",
            componentImage: item.component_image || comp?.image_url || "",
            cabinetLocation,
            approvedQty,
            returnedQty,
            outstandingQty,
            studentName,
            studentRegisterNo,
            studentDepartment,
            studentBatch,
            studentEmail,
            studentPhone,
            isOverdue,
            isReturnPending,
          });
        });
      } else {
        const approvedQty = Number(req.total_approved_qty ?? req.quantity ?? 1);
        const returnedQty = Number(req.total_returned_qty ?? 0);
        const outstandingQty = Math.max(
          0,
          req.total_outstanding_qty !== undefined ? Number(req.total_outstanding_qty) : approvedQty - returnedQty,
        );
        if (outstandingQty <= 0) continue;

        const comp = componentById.get(req.component_id);
        const cabinetLocation = comp
          ? [comp.cabinet, comp.shelf].filter(Boolean).join(" · ") || "Lab Storage"
          : "Lab Storage";

        rows.push({
          rowKey: `${req.id}_${req.component_id}`,
          request: req,
          componentId: req.component_id,
          componentName: req.component_name || comp?.name || "Component",
          componentSku: req.component_sku || comp?.sku || "—",
          componentCategory: req.component_category || comp?.category || "Hardware",
          componentImage: req.component_image || comp?.image_url || "",
          cabinetLocation,
          approvedQty,
          returnedQty,
          outstandingQty,
          studentName,
          studentRegisterNo,
          studentDepartment,
          studentBatch,
          studentEmail,
          studentPhone,
          isOverdue,
          isReturnPending,
        });
      }
    }

    return rows.sort((a, b) => {
      if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
      const daStr = extractDueDate(a.request);
      const dbStr = extractDueDate(b.request);
      const da = daStr ? new Date(daStr).getTime() : Number.MAX_SAFE_INTEGER;
      const db = dbStr ? new Date(dbStr).getTime() : Number.MAX_SAFE_INTEGER;
      return da - db;
    });
  }, [requests, components, profiles]);

  const counts = useMemo(() => {
    const totalUnits = outstandingRows.reduce((sum, r) => sum + r.outstandingQty, 0);
    const uniqueStudents = new Set(outstandingRows.map((r) => r.request.student_id)).size;
    const overdueCount = outstandingRows.filter((r) => r.isOverdue).length;
    const returnPendingCount = outstandingRows.filter((r) => r.isReturnPending).length;
    const onTimeCount = outstandingRows.filter((r) => !r.isOverdue && !r.isReturnPending).length;
    return {
      totalItems: outstandingRows.length,
      totalUnits,
      uniqueStudents,
      overdueCount,
      returnPendingCount,
      onTimeCount,
    };
  }, [outstandingRows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return outstandingRows.filter((row) => {
      if (filter === "overdue" && !row.isOverdue) return false;
      if (filter === "return_pending" && !row.isReturnPending) return false;
      if (filter === "on_time" && (row.isOverdue || row.isReturnPending)) return false;

      if (!q) return true;
      return (
        row.componentName.toLowerCase().includes(q) ||
        row.componentSku.toLowerCase().includes(q) ||
        row.componentCategory.toLowerCase().includes(q) ||
        row.studentName.toLowerCase().includes(q) ||
        row.studentRegisterNo.toLowerCase().includes(q) ||
        row.studentDepartment.toLowerCase().includes(q) ||
        row.studentBatch.toLowerCase().includes(q) ||
        row.studentEmail.toLowerCase().includes(q) ||
        (row.request.request_code || "").toLowerCase().includes(q)
      );
    });
  }, [outstandingRows, filter, searchQuery]);

  const {
    currentPage,
    totalPages,
    totalItems,
    pageSize,
    pageItems: pagedRows,
    goPrev,
    goNext,
  } = usePagination(filteredRows, [filter, searchQuery]);

  const renderStatusBadge = (row: OutstandingLineRow) => {
    if (row.isOverdue) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-red-50 text-[#DC2626] border border-red-200">
          <AlertTriangle className="w-3 h-3" aria-hidden="true" /> Overdue
        </span>
      );
    }
    if (row.isReturnPending) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-amber-50 text-[#B45309] border border-amber-200">
          <Clock className="w-3 h-3" aria-hidden="true" /> Return Pending
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-[#EFF6FF] text-[#1D4ED8] border border-blue-200">
        <PackageCheck className="w-3 h-3" aria-hidden="true" /> With Student
      </span>
    );
  };

  return (
    <div className="space-y-6">
      <PageErrorBanner error={syncError} onRetry={retrySync} isRetrying={isSyncLoading} />
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#111827]">
            Outstanding Components
          </h1>
          <p className="text-sm text-[#4B5565] mt-1">
            Track all hardware components currently issued to students along with student and loan details
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={isRefreshing}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-[#111827]/12 bg-white hover:bg-[#ECEFF3] text-[#111827] text-xs font-medium transition-colors self-start sm:self-auto disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin" : ""}`} aria-hidden="true" />
          <span>{isRefreshing ? "Refreshing..." : "Refresh"}</span>
        </button>
      </div>

      {/* KPI Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title="Outstanding Units"
          value={counts.totalUnits}
          subtitle={`${counts.totalItems} active line items`}
          icon={Boxes}
          colorVariant="indigo"
        />
        <StatCard
          title="Students Holding Items"
          value={counts.uniqueStudents}
          subtitle="Active student custodians"
          icon={Users}
          colorVariant="emerald"
        />
        <StatCard
          title="Return Pending"
          value={counts.returnPendingCount}
          subtitle="Submitted for lab check-in"
          icon={Clock}
          colorVariant="amber"
        />
        <StatCard
          title="Overdue Items"
          value={counts.overdueCount}
          subtitle="Past due date"
          icon={AlertTriangle}
          colorVariant="rose"
        />
      </div>

      {/* Search & Filter */}
      <div className="rounded-xl bg-white border border-[#111827]/8 p-4 shadow-card space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#4B5565] absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by component, SKU, student name, register no, department, or request code..."
              aria-label="Search outstanding components"
              className="w-full pl-9 pr-3 py-2 rounded-lg glass-input text-xs"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { key: "all", label: "All", count: counts.totalItems },
                { key: "on_time", label: "With Student", count: counts.onTimeCount },
                { key: "return_pending", label: "Return Pending", count: counts.returnPendingCount },
                { key: "overdue", label: "Overdue", count: counts.overdueCount },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setFilter(tab.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                  filter === tab.key
                    ? "bg-[#0B1F4A] text-white"
                    : "bg-[#F6F7F9] text-[#4B5565] hover:bg-[#ECEFF3] hover:text-[#111827]"
                }`}
              >
                {tab.label} <span className="ml-1 font-mono opacity-80">{tab.count}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Table */}
        {filteredRows.length === 0 ? (
          <div className="text-center py-12 border border-dashed border-[#111827]/12 rounded-xl bg-[#F9FAFB]">
            <Boxes className="w-8 h-8 text-[#9CA3AF] mx-auto mb-2" aria-hidden="true" />
            <p className="text-sm font-medium text-[#111827]">No outstanding components found</p>
            <p className="text-xs text-[#4B5565] mt-1">
              {searchQuery || filter !== "all"
                ? "Try clearing your search or switching the status filter."
                : "All issued laboratory components have been returned."}
            </p>
          </div>
        ) : (
          <>
            {/* Mobile Cards (< md) */}
            <div className="md:hidden space-y-3">
              {pagedRows.map((row) => (
                <div
                  key={row.rowKey}
                  className="rounded-xl border border-[#111827]/10 bg-white p-3.5 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <ComponentImage
                        src={row.componentImage}
                        name={row.componentName}
                        className="w-10 h-10 rounded-lg border border-[#111827]/10 bg-[#F6F7F9] shrink-0"
                        imgClassName="w-full h-full object-contain"
                        textClassName="text-[8px] font-semibold text-[#334155] line-clamp-2"
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[#111827] truncate">{row.componentName}</p>
                        <p className="text-[11px] font-mono text-[#4B5565] truncate">{row.request.request_code}</p>
                      </div>
                    </div>
                    {renderStatusBadge(row)}
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#111827]/6 text-xs">
                    <div>
                      <p className="text-[11px] text-[#4B5565]">Student</p>
                      <p className="font-medium text-[#111827] truncate">{row.studentName}</p>
                    </div>
                    <div>
                      <p className="text-[11px] text-[#4B5565]">With Student</p>
                      <p className="font-mono font-semibold text-[#0B1F4A] tabular-nums">
                        {row.outstandingQty} {row.outstandingQty === 1 ? "unit" : "units"}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setSelectedRow(row)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-[#111827]/12 bg-[#F6F7F9] hover:bg-[#ECEFF3] text-[#111827] text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>View Details</span>
                  </button>
                </div>
              ))}
              <PaginationBar
                currentPage={currentPage}
                totalPages={totalPages}
                totalItems={totalItems}
                pageSize={pageSize}
                onPrev={goPrev}
                onNext={goNext}
                itemLabel="outstanding items"
              />
            </div>

            {/* Desktop Table (>= md) */}
            <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#111827]/10 text-[11px] font-semibold uppercase tracking-wider text-[#4B5565]">
                  <th className="py-3 px-3">Component</th>
                  <th className="py-3 px-3">Qty With Student</th>
                  <th className="py-3 px-3">Student Details</th>
                  <th className="py-3 px-3">Request / Issued</th>
                  <th className="py-3 px-3">Due Date</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#111827]/8 text-xs">
                {pagedRows.map((row) => (
                  <tr key={row.rowKey} className="hover:bg-[#F9FAFB] transition-colors">
                    <td className="py-3 px-3">
                      <div className="flex items-center gap-2.5">
                        <ComponentImage
                          src={row.componentImage}
                          name={row.componentName}
                          className="w-9 h-9 rounded-lg border border-[#111827]/10 bg-[#F6F7F9] shrink-0"
                          imgClassName="w-full h-full object-contain"
                          textClassName="text-[8px] font-semibold text-[#334155] line-clamp-2"
                        />
                        <div className="min-w-0">
                          <p className="font-semibold text-[#111827] truncate max-w-[200px]">
                            {row.componentName}
                          </p>
                          <p className="text-[11px] font-mono text-[#4B5565] truncate">
                            {row.componentSku} · {row.componentCategory}
                          </p>
                        </div>
                      </div>
                    </td>

                    <td className="py-3 px-3">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md font-mono font-semibold bg-[#EFF6FF] text-[#0B1F4A]">
                        {row.outstandingQty} {row.outstandingQty === 1 ? "unit" : "units"}
                      </span>
                      {row.returnedQty > 0 && (
                        <p className="text-[11px] text-[#4B5565] mt-0.5">
                          {row.returnedQty} of {row.approvedQty} returned
                        </p>
                      )}
                    </td>

                    <td className="py-3 px-3">
                      <p className="font-semibold text-[#111827]">{row.studentName}</p>
                      <p className="text-[11px] font-mono text-[#4B5565]">
                        {row.studentRegisterNo}
                        {row.studentBatch ? ` · Batch ${row.studentBatch}` : ""}
                      </p>
                      <p className="text-[11px] text-[#4B5565]">
                        {row.studentDepartment}
                        {row.studentEmail ? ` · ${row.studentEmail}` : ""}
                      </p>
                    </td>

                    <td className="py-3 px-3">
                      <p className="font-mono font-semibold text-[#0B1F4A]">{row.request.request_code}</p>
                      <p className="text-[11px] text-[#4B5565]">
                        Issued:{" "}
                        {row.request.approved_at
                          ? formatDateOnly(row.request.approved_at)
                          : formatDateOnly(row.request.requested_at)}
                      </p>
                      {row.request.approved_by_name && (
                        <p className="text-[11px] text-[#4B5565] truncate max-w-[160px]">
                          By: {row.request.approved_by_name}
                        </p>
                      )}
                    </td>

                    <td className="py-3 px-3 font-mono text-[#111827]">
                      {(() => {
                        const due = extractDueDate(row.request);
                        return due ? formatDateOnly(due) : "Due date not assigned";
                      })()}
                    </td>

                    <td className="py-3 px-3">{renderStatusBadge(row)}</td>

                    <td className="py-3 px-3 text-right">
                      <button
                        type="button"
                        onClick={() => setSelectedRow(row)}
                        className="px-2.5 py-1.5 rounded-lg border border-[#111827]/12 bg-white hover:bg-[#ECEFF3] text-[#111827] text-xs font-medium inline-flex items-center gap-1 transition-colors"
                      >
                        <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Details</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <PaginationBar
              currentPage={currentPage}
              totalPages={totalPages}
              totalItems={totalItems}
              pageSize={pageSize}
              onPrev={goPrev}
              onNext={goNext}
              itemLabel="outstanding items"
            />
          </div>
          </>
        )}
      </div>

      {/* Details Modal */}
      {selectedRow && (
        <div
          className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedRow(null);
          }}
        >
          <div className="w-full max-w-xl bg-white rounded-2xl border border-[#111827]/10 shadow-dialog p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-[#111827]/8">
              <div>
                <h3 className="text-base font-semibold text-[#111827]">
                  Outstanding Component Details
                </h3>
                <p className="text-xs font-mono text-[#4B5565] mt-0.5">
                  {selectedRow.request.request_code}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRow(null)}
                aria-label="Close details"
                className="p-1.5 rounded-lg text-[#4B5565] hover:text-[#111827] hover:bg-[#ECEFF3]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              {/* Component Card */}
              <div className="p-3.5 rounded-xl bg-[#F6F7F9] border border-[#111827]/8 space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#4B5565]">
                  Component Info
                </p>
                <p className="font-semibold text-sm text-[#111827]">{selectedRow.componentName}</p>
                <p className="font-mono text-[#4B5565]">SKU: {selectedRow.componentSku}</p>
                <p className="text-[#4B5565]">Category: {selectedRow.componentCategory}</p>
                <p className="text-[#4B5565] inline-flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-[#1D4ED8]" aria-hidden="true" />
                  {selectedRow.cabinetLocation}
                </p>
                <p className="font-semibold text-[#0B1F4A] pt-1">
                  With Student: {selectedRow.outstandingQty} of {selectedRow.approvedQty} units
                </p>
              </div>

              {/* Student Card */}
              <div className="p-3.5 rounded-xl bg-[#F6F7F9] border border-[#111827]/8 space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#4B5565]">
                  Student Custodian
                </p>
                <p className="font-semibold text-sm text-[#111827] inline-flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-[#1D4ED8]" aria-hidden="true" />
                  {selectedRow.studentName}
                </p>
                <p className="font-mono text-[#4B5565]">Reg No: {selectedRow.studentRegisterNo}</p>
                <p className="text-[#4B5565]">Dept: {selectedRow.studentDepartment}</p>
                {selectedRow.studentBatch && (
                  <p className="text-[#4B5565] font-mono">Batch: {selectedRow.studentBatch}</p>
                )}
                {selectedRow.studentEmail && (
                  <p className="text-[#4B5565] inline-flex items-center gap-1 break-all">
                    <Mail className="w-3.5 h-3.5 text-[#4B5565] shrink-0" aria-hidden="true" />
                    {selectedRow.studentEmail}
                  </p>
                )}
                {selectedRow.studentPhone && (
                  <p className="text-[#4B5565] inline-flex items-center gap-1">
                    <Phone className="w-3.5 h-3.5 text-[#4B5565] shrink-0" aria-hidden="true" />
                    {selectedRow.studentPhone}
                  </p>
                )}
              </div>
            </div>

            {/* Loan Info */}
            <div className="p-3.5 rounded-xl bg-white border border-[#111827]/8 text-xs space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#4B5565]">Status</span>
                {renderStatusBadge(selectedRow)}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#4B5565]">Requested Date</span>
                <span className="font-mono text-[#111827]">
                  {formatDateOnly(selectedRow.request.requested_at)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#4B5565]">Issued / Approved Date</span>
                <span className="font-mono text-[#111827]">
                  {selectedRow.request.approved_at
                    ? formatDateOnly(selectedRow.request.approved_at)
                    : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#4B5565]">Due Date</span>
                <span className={`font-mono ${selectedRow.isOverdue ? "text-[#DC2626] font-semibold" : "text-[#111827]"}`}>
                  {(() => {
                    const due = extractDueDate(selectedRow.request);
                    return due ? formatDateOnly(due) : "—";
                  })()}
                </span>
              </div>
              {selectedRow.request.approved_by_name && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#4B5565]">Approved By</span>
                  <span className="text-[#111827] font-medium">
                    {selectedRow.request.approved_by_name}
                  </span>
                </div>
              )}
              <div className="pt-1.5 border-t border-[#111827]/8">
                <p className="text-[#4B5565] mb-0.5">Purpose / Project</p>
                <p className="text-[#111827]">
                  {parsePurpose(selectedRow.request.purpose || selectedRow.request.notes) || "—"}
                </p>
              </div>
            </div>

            <div className="flex justify-end pt-2 border-t border-[#111827]/8">
              <button
                type="button"
                onClick={() => setSelectedRow(null)}
                className="px-4 py-2 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-semibold transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
