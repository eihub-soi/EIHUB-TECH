import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { mockEngine } from "../../services/mockEngine";
import { useD1SyncState } from "../../hooks/useD1SyncState";
import { PageErrorBanner } from "../../components/common/PageDataStatus";
import { useAuth } from "../../contexts/AuthContext";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { usePagination } from "../../hooks/usePagination";
import { PaginationBar } from "../../components/common/PaginationBar";
import { extractDueDate } from "../../utils/purposeParser";
import { formatDateOnly } from "../../utils/timestamp";
import { BorrowRequest, RequestItem } from "../../types";
import { toast } from "sonner";
import {
  RotateCcw,
  CheckCircle2,
  Clock,
  Info,
  Package,
  Loader2,
  X,
} from "lucide-react";

const hasPendingReturnRequest = (req: BorrowRequest): boolean => {
  const st = (req.status || "").toLowerCase();
  if (st === "return-pending" || st === "return-requested" || st === "return_requested") {
    return true;
  }
  return Array.isArray(req.return_history) && req.return_history.some((ret) => (ret.status || "").toLowerCase() === "pending");
};

const getReturnableItems = (req: BorrowRequest) => {
  if (hasPendingReturnRequest(req)) return [];
  if (req.items && req.items.length > 0) {
    return req.items
      .map((item) => {
        const baseOutstanding =
          item.outstanding_qty ??
          Math.max(0, (item.approved_qty || item.requested_qty) - (item.returned_qty || 0));
        const pendingQty = item.pending_return_qty || 0;
        const availableToReturn = Math.max(0, baseOutstanding - pendingQty);
        return { item, baseOutstanding, pendingQty, availableToReturn };
      })
      .filter((entry) => entry.availableToReturn > 0);
  }
  const canLegacyReturn =
    !req.returned_at &&
    (req.status === "return-rejected" ||
      ((req.status === "approved" || req.status === "overdue" || req.status === "partially-returned") &&
        !req.return_requested_at));
  if (!canLegacyReturn) return [];
  const syntheticItem: RequestItem = {
    id: "",
    request_id: req.id,
    component_id: req.component_id,
    component_name: req.component_name || "Lab Component",
    component_category: req.component_category,
    component_image: req.component_image,
    requested_qty: req.quantity,
    approved_qty: req.quantity,
    returned_qty: 0,
    outstanding_qty: req.quantity,
    pending_return_qty: 0,
    status: "approved",
  };
  return [
    {
      item: syntheticItem,
      baseOutstanding: req.quantity,
      pendingQty: 0,
      availableToReturn: req.quantity,
    },
  ];
};

export const ReturnPortal: React.FC = () => {
  const { user } = useAuth();
  const filterStudentReturnable = () =>
    mockEngine
      .getRequests()
      .filter((r) => {
        const isOwner = user?.id ? r.student_id === user.id : r.student_id === "usr-student-1";
        if (!isOwner) return false;
        if (r.status === "pending" || r.status === "rejected" || r.status === "returned") return false;
        return (
          getReturnableItems(r).length > 0 ||
          Boolean(r.return_history && r.return_history.length > 0 && (r.total_outstanding_qty ?? 0) > 0)
        );
      });

  const [activeLoans, setActiveLoans] = useState<BorrowRequest[]>(filterStudentReturnable);
  const [selectedReq, setSelectedReq] = useState<BorrowRequest | null>(null);
  const [selectedQtys, setSelectedQtys] = useState<Record<string, number>>({});
  const [condition, setCondition] = useState("Good Working Condition");
  const [description, setDescription] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const { isLoading: isSyncLoading, error: syncError, retry: retrySync } = useD1SyncState(() => {
    setActiveLoans(filterStudentReturnable());
  });

  useEscapeKey(() => setSelectedReq(null), !!selectedReq);

  const {
    currentPage,
    totalPages,
    totalItems,
    pageSize,
    pageItems: pagedLoans,
    goPrev,
    goNext,
  } = usePagination(activeLoans, [user?.id]);

  const openReturnModal = (req: BorrowRequest) => {
    const returnable = getReturnableItems(req);
    const initial: Record<string, number> = {};
    returnable.forEach(({ item, availableToReturn }) => {
      initial[item.component_id] = availableToReturn;
    });
    setSelectedQtys(initial);
    setSelectedReq(req);
    setCondition("Good Working Condition");
    setDescription("");
  };

  const toggleItemSelection = (componentId: string, maxQty: number) => {
    setSelectedQtys((prev) => {
      const next = { ...prev };
      if (next[componentId] && next[componentId] > 0) {
        delete next[componentId];
      } else {
        next[componentId] = maxQty;
      }
      return next;
    });
  };

  const updateItemQty = (componentId: string, val: number, maxQty: number) => {
    const clamped = Math.max(1, Math.min(maxQty, val || 1));
    setSelectedQtys((prev) => ({ ...prev, [componentId]: clamped }));
  };

  const handleProcessReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedReq || isSubmitting) return;

    const returnable = getReturnableItems(selectedReq);
    const chosenItems = returnable
      .filter(({ item }) => (selectedQtys[item.component_id] || 0) > 0)
      .map(({ item, availableToReturn }) => {
        const qty = Math.min(availableToReturn, Math.max(1, selectedQtys[item.component_id] || 0));
        return {
          request_item_id: item.id || undefined,
          component_id: item.component_id,
          quantity: qty,
        };
      });

    if (chosenItems.length === 0) {
      toast.error("Select at least one component to return.");
      return;
    }

    setIsSubmitting(true);
    try {
      await mockEngine.requestReturnComponent(
        selectedReq.id,
        user?.id || "usr-student-1",
        condition,
        description,
        chosenItems,
      );
      toast.success(
        `Return request submitted for ${chosenItems.length} component${chosenItems.length > 1 ? "s" : ""} under ${selectedReq.request_code}.`,
      );
      setActiveLoans(filterStudentReturnable());
      setSelectedReq(null);
      setSelectedQtys({});
      setDescription("");
    } catch (err: any) {
      toast.error(err.message || "Failed to request return");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageErrorBanner error={syncError} onRetry={retrySync} isRetrying={isSyncLoading} />
      {/* Header */}
      <div>
        <h1 className="text-2xl font-semibold text-[#111827] tracking-tight">
          Return Portal
        </h1>
        <p className="text-xs text-gray-700 mt-0.5">
          Initiate component return and submit condition report
        </p>
      </div>

      {activeLoans.length === 0 ? (
        <div className="p-12 text-center glass-card rounded-xl border border-[#E5E7EB] space-y-3">
          <CheckCircle2 className="w-12 h-12 text-emerald-900 mx-auto" />
          <h3 className="text-base font-bold text-[#111827]">
            No Active Component Loans
          </h3>
          <p className="text-xs text-gray-700">
            You currently have no active borrowed components pending return.
          </p>
        </div>
      ) : (
        <>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {pagedLoans.map((req) => {
            const returnable = getReturnableItems(req);
            const displayItems =
              req.items && req.items.length > 0
                ? req.items
                : returnable.map((r) => r.item);
            return (
              <div
                key={req.id}
                className="p-5 rounded-xl glass-card border border-[#E5E7EB] space-y-4 flex flex-col justify-between"
              >
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <div className="w-11 h-11 rounded-2xl bg-[#EFF6FF] border border-blue-200 flex items-center justify-center shrink-0">
                        <Package className="w-5 h-5 text-[#0B1F4A]" />
                      </div>
                      <div>
                        <h3 className="text-sm font-bold text-[#111827] font-mono">
                          {req.request_code}
                        </h3>
                        <p className="text-[11px] text-gray-700">
                          {displayItems.length} component{displayItems.length > 1 ? "s" : ""} • Issued by{" "}
                          {req.approved_by_name || "Lab Faculty"}
                        </p>
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold bg-amber-500/20 text-amber-900 border border-amber-500/30 shrink-0">
                      {(() => {
                        const dueDate = extractDueDate(req);
                        return dueDate ? `Due: ${formatDateOnly(dueDate)}` : "Due date not assigned";
                      })()}
                    </span>
                  </div>

                  {/* Component-level Issued / Returned / Pending / Outstanding */}
                  <div className="rounded-xl border border-[#E5E7EB] bg-white overflow-x-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-[#F6F7F9] text-[#4B5565] font-semibold border-b border-[#E5E7EB]">
                        <tr>
                          <th className="py-2 px-3">Component</th>
                          <th className="py-2 px-2 text-right">Issued</th>
                          <th className="py-2 px-2 text-right">Ret</th>
                          <th className="py-2 px-3 text-right">Outst.</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E5E7EB]">
                        {displayItems.map((it) => {
                          const issued = it.approved_qty || it.requested_qty;
                          const returned = it.returned_qty || 0;
                          const outst = it.outstanding_qty ?? Math.max(0, issued - returned);
                          const pend = it.pending_return_qty || 0;
                          return (
                            <tr key={it.id || it.component_id}>
                              <td className="py-2 px-3 font-medium text-[#111827]">
                                {it.component_name || "Component"}
                                {pend > 0 && (
                                  <span className="ml-1.5 text-[10px] text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded">
                                    {pend} pending
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-2 text-right font-mono">{issued}</td>
                              <td className="py-2 px-2 text-right font-mono text-emerald-700">{returned}</td>
                              <td className="py-2 px-3 text-right font-mono font-bold text-[#0B1F4A]">{outst}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {req.return_history && req.return_history.length > 0 && (
                    <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#111827]/8 space-y-1.5 text-[11px]">
                      <p className="font-semibold text-[#111827] flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5 text-[#0B1F4A]" /> Return History ({req.request_code})
                      </p>
                      {req.return_history.map((ret) => (
                        <div key={ret.id} className="flex items-center justify-between gap-2 text-[#4B5565]">
                          <span className="font-mono font-semibold text-[#0B1F4A]">
                            {ret.return_code} → {ret.original_request_code}
                          </span>
                          <span className="truncate">
                            {(ret.items || []).map((ri) => `${ri.component_name} ×${ri.return_qty}`).join(", ")}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase shrink-0 ${
                              ret.status === "approved"
                                ? "bg-emerald-100 text-emerald-800"
                                : ret.status === "rejected"
                                  ? "bg-rose-100 text-rose-800"
                                  : "bg-amber-100 text-amber-800"
                            }`}
                          >
                            {ret.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {req.status === "return-rejected" && (
                    <p className="text-xs text-[#DC2626] font-medium">
                      Previous return rejected: {req.return_remarks || "Please verify hardware & resubmit."}
                    </p>
                  )}
                </div>

                <button
                  onClick={() => openReturnModal(req)}
                  disabled={returnable.length === 0}
                  className="w-full py-2.5 rounded-2xl bg-[#0B1F4A] hover:bg-[#163570] disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-xs flex items-center justify-center gap-2 transition-colors"
                >
                  <RotateCcw className="w-4 h-4" />
                  {returnable.length === 0
                    ? hasPendingReturnRequest(req)
                      ? "Return Request Submitted (Pending Review)"
                      : "All Components Returned"
                    : req.status === "partially-returned" || (req.return_history && req.return_history.some((ret) => (ret.status || "").toLowerCase() === "approved"))
                      ? "Return Remaining Components"
                      : "Select Components to Return"}
                </button>
              </div>
            );
          })}
        </div>
        <div className="rounded-xl bg-white border border-[#111827]/8 shadow-card overflow-hidden">
          <PaginationBar
            currentPage={currentPage}
            totalPages={totalPages}
            totalItems={totalItems}
            pageSize={pageSize}
            onPrev={goPrev}
            onNext={goNext}
            itemLabel="active loans"
          />
        </div>
        </>
      )}

      {/* Component-wise Partial Return Modal */}
      {selectedReq && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-[#111827]/45 backdrop-blur-[2px]">
          <div className="w-full max-w-lg bg-white p-4 sm:p-6 pb-[max(1rem,env(safe-area-inset-bottom))] border border-[#111827]/10 shadow-dialog rounded-t-2xl sm:rounded-2xl space-y-5 max-h-[90dvh] overflow-y-auto mobile-sheet-enter">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[#111827] flex items-center gap-2">
                  <RotateCcw className="w-4 h-4 text-blue-900" /> Return Components ({selectedReq.request_code})
                </h3>
                <p className="text-[11px] text-gray-600 mt-0.5">
                  Select individual components and enter the quantity you are returning now.
                </p>
              </div>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setSelectedReq(null)}
                aria-label="Close return modal"
                className="p-1.5 rounded-lg text-[#4B5565] hover:text-[#111827] hover:bg-[#F6F7F9] disabled:opacity-50"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleProcessReturn} className="space-y-4 text-xs">
              <div className="space-y-2">
                <label className="block text-[#111827] font-semibold">
                  Components with Outstanding Quantities
                </label>
                <div className="rounded-xl border border-[#E5E7EB] divide-y divide-[#E5E7EB] max-h-56 overflow-y-auto">
                  {getReturnableItems(selectedReq).map(({ item, baseOutstanding, pendingQty, availableToReturn }) => {
                    const isChecked = (selectedQtys[item.component_id] || 0) > 0;
                    const qtyVal = selectedQtys[item.component_id] || availableToReturn;
                    return (
                      <div
                        key={item.id || item.component_id}
                        className="p-3 flex items-center justify-between gap-3 bg-white"
                      >
                        <label className="flex items-start gap-2.5 cursor-pointer flex-1">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleItemSelection(item.component_id, availableToReturn)}
                            className="mt-0.5 rounded border-gray-300 text-[#0B1F4A]"
                          />
                          <div>
                            <p className="font-semibold text-[#111827]">{item.component_name}</p>
                            <p className="text-[10px] text-[#4B5565]">
                              Outstanding: {baseOutstanding}
                              {pendingQty > 0 ? ` (${pendingQty} pending review)` : ""} • Max returnable:{" "}
                              {availableToReturn}
                            </p>
                          </div>
                        </label>
                        {isChecked && (
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10px] text-[#4B5565]">Qty:</span>
                            <input
                              type="number"
                              min={1}
                              max={availableToReturn}
                              value={qtyVal}
                              onChange={(e) =>
                                updateItemQty(
                                  item.component_id,
                                  parseInt(e.target.value, 10) || 1,
                                  availableToReturn,
                                )
                              }
                              className="w-16 px-2 py-1 rounded-lg border border-[#D1D5DB] text-center font-mono font-bold text-[#111827]"
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-[#111827] font-semibold mb-1">
                  Component Condition Status
                </label>
                <select
                  value={condition}
                  onChange={(e) => setCondition(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl glass-input text-[#111827]"
                >
                  <option value="Good Working Condition">
                    Good Working Condition
                  </option>
                  <option value="Minor Wear / Scratches">
                    Minor Wear / Scratches
                  </option>
                  <option value="Damaged / Faulty Pin">
                    Damaged / Faulty Pin
                  </option>
                  <option value="Lost Accessory / Wire">
                    Lost Accessory / Wire
                  </option>
                </select>
              </div>

              <div>
                <label className="block text-[#111827] font-semibold mb-1">
                  Return Remarks (Optional)
                </label>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe the component state or details of wear/accessories..."
                  rows={3}
                  className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] resize-none"
                />
              </div>

              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 flex items-start gap-2">
                <Info className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Your return stays linked to original request{" "}
                  <strong className="font-mono">{selectedReq.request_code}</strong>. Stock increases only after faculty/admin approval.
                </span>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setSelectedReq(null)}
                  className="px-4 py-2 text-gray-700 hover:text-[#111827] disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-5 py-2.5 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-bold disabled:opacity-50 inline-flex items-center gap-2"
                >
                  {isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                  {isSubmitting ? "Submitting..." : "Submit Return Request"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
