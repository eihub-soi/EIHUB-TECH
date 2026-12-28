import React, { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import { mockEngine } from "../../services/mockEngine";
import { StatCard } from "../../components/common/StatCard";
import { ConfirmDialog } from "../../components/common/ConfirmDialog";
import { BorrowRequest } from "../../types";
import { toast } from "sonner";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
} from "recharts";
import {
  Clock,
  RotateCcw,
  Boxes,
  AlertTriangle,
} from "lucide-react";

// Helper to get daily Requests Overview for the current month
const getRequestsOverviewData = (requests: BorrowRequest[]) => {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const monthLabel = monthNames[month];
  
  const data = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const dayStr = `${monthLabel} ${d < 10 ? '0' + d : d}`;
    
    const dailyReqs = requests.filter((r) => {
      const reqDate = new Date(r.requested_at);
      return (
        reqDate.getDate() === d &&
        reqDate.getMonth() === month &&
        reqDate.getFullYear() === year
      );
    });
    
    const pending = dailyReqs.filter((r) => r.status === "pending").length;
    const approved = dailyReqs.filter(
      (r) =>
        r.status === "approved" ||
        r.status === "partially-returned" ||
        r.status === "return-pending" ||
        r.status === "returned" ||
        r.status === "overdue" ||
        r.status === "return-requested" ||
        r.status === "return_requested",
    ).length;
    const rejected = dailyReqs.filter((r) => r.status === "rejected").length;
    
    data.push({
      day: dayStr,
      pending,
      approved,
      rejected,
    });
  }
  return data;
};

// Helper to get Top Requested Components distribution
const getTopComponentsData = (requests: BorrowRequest[]) => {
  const counts: { [key: string]: number } = {};
  let total = 0;
  
  requests.forEach((r) => {
    if (r.items && r.items.length > 0) {
      r.items.forEach((it) => {
        const name = it.component_name || r.component_name;
        const qty = Number(it.requested_qty ?? 0);
        if (name && qty > 0) {
          counts[name] = (counts[name] || 0) + qty;
          total += qty;
        }
      });
    } else if (r.component_name) {
      counts[r.component_name] = (counts[r.component_name] || 0) + r.quantity;
      total += r.quantity;
    }
  });
  
  if (total === 0) {
    return [
      { name: "No data", value: 100, color: "#E5E7EB" }
    ];
  }
  
  const sorted = Object.entries(counts)
    .map(([name, value]) => ({ name, value }))
    .sort((a, b) => b.value - a.value);
  
  const top4 = sorted.slice(0, 4);
  const othersValue = sorted.slice(4).reduce((acc, c) => acc + c.value, 0);
  
  const COLORS = ["#6366F1", "#10B981", "#F59E0B", "#3B82F6", "#EC4899"];
  
  const data = top4.map((item, index) => {
    const percentage = Math.round((item.value / total) * 100);
    return {
      name: item.name,
      value: percentage,
      color: COLORS[index],
    };
  });
  
  if (othersValue > 0) {
    const percentage = Math.round((othersValue / total) * 100);
    data.push({
      name: "Others",
      value: percentage,
      color: COLORS[4],
    });
  }
  
  return data;
};

export const FacultyDashboard: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [requests, setRequests] = useState<BorrowRequest[]>(() => mockEngine.getRequests());
  const [syncState, setSyncState] = useState(() => mockEngine.getSyncState());

  useEffect(() => {
    setRequests(mockEngine.getRequests());
    setSyncState(mockEngine.getSyncState());
    mockEngine.syncWithD1(true);

    const unsubscribe = mockEngine.subscribe(() => {
      setRequests(mockEngine.getRequests());
      setSyncState(mockEngine.getSyncState());
    });
    return unsubscribe;
  }, []);

  const pendingRequests = requests.filter((r) => r.status === "pending");

  const stats = mockEngine.getSystemStats();
  const components = mockEngine.getComponents();
  const totalCategories = new Set(components.map((c) => c.category)).size;
  const [confirmAction, setConfirmAction] = useState<{
    type: "approve" | "reject";
    reqId: string;
  } | null>(null);
  const [isActionSubmitting, setIsActionSubmitting] = useState(false);

  const handleApprove = (reqId: string) => {
    setConfirmAction({ type: "approve", reqId });
  };

  const handleReject = (reqId: string) => {
    setConfirmAction({ type: "reject", reqId });
  };

  const handleConfirmAction = async (inputValue?: string) => {
    if (!confirmAction) return;
    setIsActionSubmitting(true);
    try {
      if (confirmAction.type === "approve") {
        await mockEngine.approveBorrowRequest(
          confirmAction.reqId,
          user?.id || "usr-faculty-1",
          inputValue || "Approved for project use",
        );
        toast.success("Request approved successfully!");
      } else {
        await mockEngine.rejectBorrowRequest(
          confirmAction.reqId,
          user?.id || "usr-faculty-1",
          inputValue || "Stock allocated for advanced lab session",
        );
        toast.success("Request rejected.");
      }
      setRequests(mockEngine.getRequests());
      setConfirmAction(null);
    } catch (err: any) {
      toast.error(err.message || `Failed to ${confirmAction.type} request`);
    } finally {
      setIsActionSubmitting(false);
    }
  };

  const requestsOverviewData = getRequestsOverviewData(requests);
  const topComponentsData = getTopComponentsData(requests);

  return (
    <div className="space-y-4 sm:space-y-6 mobile-page-enter">
      {/* Faculty Welcome Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 p-4 sm:p-6 rounded-2xl bg-white border border-[#111827]/8 shadow-card">
        <div>
          <div className="flex items-center flex-wrap gap-2">
            <h1 className="text-xl sm:text-2xl font-semibold text-[#111827] tracking-tight">
              Faculty Dashboard
            </h1>
            <span className="px-2.5 py-0.5 rounded-md text-[11px] font-medium bg-emerald-50 text-[#16A34A] border border-emerald-200">
              Executive Mode
            </span>
          </div>
          <p className="text-xs text-[#4B5565] mt-1">
            Review student component requests, inventory levels, and return
            queues.
          </p>
        </div>
      </div>

      {/* Mobile Quick Actions */}
      <div className="grid grid-cols-3 gap-2 lg:hidden">
        <button
          type="button"
          onClick={() => navigate("/faculty/pending-requests")}
          className="min-h-[44px] px-2.5 py-2 rounded-xl bg-white border border-[#111827]/8 shadow-card text-xs font-medium text-[#111827] flex items-center justify-center gap-1.5 hover:bg-[#F6F7F9] transition-colors"
        >
          <Clock className="w-3.5 h-3.5 text-[#B45309] shrink-0" aria-hidden="true" />
          <span className="truncate">Requests</span>
        </button>
        <button
          type="button"
          onClick={() => navigate("/faculty/return-approvals")}
          className="min-h-[44px] px-2.5 py-2 rounded-xl bg-white border border-[#111827]/8 shadow-card text-xs font-medium text-[#111827] flex items-center justify-center gap-1.5 hover:bg-[#F6F7F9] transition-colors"
        >
          <RotateCcw className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" aria-hidden="true" />
          <span className="truncate">Returns</span>
        </button>
        <button
          type="button"
          onClick={() => navigate("/faculty/inventory")}
          className="min-h-[44px] px-2.5 py-2 rounded-xl bg-white border border-[#111827]/8 shadow-card text-xs font-medium text-[#111827] flex items-center justify-center gap-1.5 hover:bg-[#F6F7F9] transition-colors"
        >
          <Boxes className="w-3.5 h-3.5 text-[#16A34A] shrink-0" aria-hidden="true" />
          <span className="truncate">Inventory</span>
        </button>
      </div>

      {syncState.lastSyncError && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-between gap-3 text-xs text-rose-800">
          <span>{syncState.lastSyncError}</span>
          <button
            type="button"
            onClick={() => mockEngine.syncWithD1(true)}
            className="px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-white font-semibold shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Stock Metrics Panel */}
      {!syncState.hasSyncedOnce && components.length === 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3" aria-busy="true">
          {[1, 2, 3, 4, 5, 6].map((idx) => (
            <div key={idx} className="h-[74px] rounded-2xl bg-white border border-slate-200/80 animate-pulse" />
          ))}
        </div>
      ) : (
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="p-4 rounded-2xl bg-white border border-slate-200/80 border-t-2 border-t-green-500/60 shadow-sm hover:shadow-md hover:border-green-400 hover:border-t-green-600 transition-colors duration-300 hover:-translate-y-0.5 text-center space-y-1">
          <p className="text-[10px] text-gray-700 font-bold uppercase">
            Total Categories
          </p>
          <h4 className="text-xl font-semibold text-[#111827]">
            {totalCategories}
          </h4>
        </div>

        <div className="p-4 rounded-2xl bg-white border border-slate-200/80 border-t-2 border-t-green-500/60 shadow-sm hover:shadow-md hover:border-green-400 hover:border-t-green-600 transition-colors duration-300 hover:-translate-y-0.5 text-center space-y-1">
          <p className="text-[10px] text-gray-700 font-bold uppercase">
            Total Components
          </p>
          <h4 className="text-xl font-semibold text-[#111827]">
            {stats.totalComponents}
          </h4>
        </div>

        <div className="p-4 rounded-2xl bg-white border border-slate-200/80 border-t-2 border-t-green-500/60 shadow-sm hover:shadow-md hover:border-green-400 hover:border-t-green-600 transition-colors duration-300 hover:-translate-y-0.5 text-center space-y-1">
          <p className="text-[10px] text-gray-700 font-bold uppercase">
            Available Stock
          </p>
          <h4 className="text-xl font-semibold text-emerald-900">
            {stats.availableStock}
          </h4>
        </div>

        <div className="p-4 rounded-2xl bg-white border border-slate-200/80 border-t-2 border-t-green-500/60 shadow-sm hover:shadow-md hover:border-green-400 hover:border-t-green-600 transition-colors duration-300 hover:-translate-y-0.5 text-center space-y-1">
          <p className="text-[10px] text-gray-700 font-bold uppercase">
            Outstanding Stock
          </p>
          <h4 className="text-xl font-semibold text-blue-900">
            {stats.outstandingStock}
          </h4>
        </div>

        <div className="p-4 rounded-2xl bg-white border border-slate-200/80 border-t-2 border-t-green-500/60 shadow-sm hover:shadow-md hover:border-green-400 hover:border-t-green-600 transition-colors duration-300 hover:-translate-y-0.5 text-center space-y-1">
          <p className="text-[10px] text-gray-700 font-bold uppercase">
            Low Stock Items
          </p>
          <h4 className="text-xl font-semibold text-amber-900">
            {stats.lowStockItemsCount}
          </h4>
        </div>

        <div className="p-4 rounded-2xl bg-white border border-slate-200/80 border-t-2 border-t-green-500/60 shadow-sm hover:shadow-md hover:border-green-400 hover:border-t-green-600 transition-colors duration-300 hover:-translate-y-0.5 text-center space-y-1">
          <p className="text-[10px] text-gray-700 font-bold uppercase">
            Out of Stock Items
          </p>
          <h4 className="text-xl font-semibold text-rose-900">
            {stats.outOfStockItemsCount}
          </h4>
        </div>
      </div>
      )}

      {/* KPI Cards Grid matching reference UI preview */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title="Pending Requests"
          value={pendingRequests.length}
          subtitle="Approval queue"
          icon={Clock}
          roleTheme="faculty"
        />
        <StatCard
          title="Return Requests"
          value={stats.pendingReturnsCount}
          subtitle="Awaiting inspection"
          icon={RotateCcw}
          roleTheme="faculty"
        />
        <StatCard
          title="Active Loans"
          value={stats.activeLoansCount}
          subtitle="Issued to students"
          icon={Boxes}
          roleTheme="faculty"
        />
        <StatCard
          title="Low Stock Items"
          value={stats.lowStockItemsCount}
          subtitle="Restock required"
          icon={AlertTriangle}
          roleTheme="faculty"
        />
      </div>

      {/* Analytics Charts Grid matching preview UI */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Requests Overview Bar Chart */}
        <div className="lg:col-span-2 p-6 rounded-2xl glass-card border border-[#E5E7EB] space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-[#111827]">
                Requests Overview
              </h3>
              <p className="text-[11px] text-gray-700">
                Daily breakdown of student requests by status
              </p>
            </div>
            <div className="flex items-center gap-3 text-[10px] font-bold">
              <span className="flex items-center gap-1 text-amber-900">
                <span className="w-2 h-2 rounded-full bg-amber-400" /> Pending
              </span>
              <span className="flex items-center gap-1 text-emerald-900">
                <span className="w-2 h-2 rounded-full bg-emerald-400" />{" "}
                Approved
              </span>
              <span className="flex items-center gap-1 text-rose-900">
                <span className="w-2 h-2 rounded-full bg-rose-400" /> Rejected
              </span>
            </div>
          </div>

          <div className="h-64 w-full pt-4">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={requestsOverviewData}>
                <XAxis
                  dataKey="day"
                  stroke="#64748B"
                  fontSize={11}
                  tickLine={false}
                />
                <YAxis stroke="#64748B" fontSize={11} tickLine={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#FFFFFF",
                    borderColor: "rgba(17, 24, 39, 0.12)",
                    borderRadius: "10px",
                    fontSize: "12px",
                    color: "#111827",
                  }}
                />
                <Bar dataKey="pending" fill="#F59E0B" radius={[4, 4, 0, 0]} />
                <Bar dataKey="approved" fill="#10B981" radius={[4, 4, 0, 0]} />
                <Bar dataKey="rejected" fill="#EF4444" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Top Requested Components Pie Chart */}
        <div className="p-6 rounded-2xl glass-card border border-[#E5E7EB] space-y-4">
          <div>
            <h3 className="text-sm font-bold text-[#111827]">
              Top Requested Components
            </h3>
            <p className="text-[11px] text-gray-700">
              Distribution by hardware type
            </p>
          </div>

          <div className="h-48 w-full flex items-center justify-center">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={topComponentsData}
                  cx="50%"
                  cy="50%"
                  innerRadius={50}
                  outerRadius={75}
                  paddingAngle={5}
                  dataKey="value"
                >
                  {topComponentsData.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#FFFFFF",
                    borderColor: "rgba(17, 24, 39, 0.12)",
                    borderRadius: "10px",
                    fontSize: "12px",
                    color: "#111827",
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>

          <div className="space-y-1.5 text-xs pt-2">
            {topComponentsData.map((c) => (
              <div
                key={c.name}
                className="flex items-center justify-between text-[11px]"
              >
                <div className="flex items-center gap-2">
                  <span
                    className="w-2.5 h-2.5 rounded-full"
                    style={{ backgroundColor: c.color }}
                  />
                  <span className="text-[#111827] font-medium">{c.name}</span>
                </div>
                <span className="font-bold text-[#111827]">{c.value}%</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <ConfirmDialog
        isOpen={confirmAction !== null}
        title={confirmAction?.type === "approve" ? "Approve Borrow Request" : "Reject Borrow Request"}
        description={
          confirmAction?.type === "approve"
            ? "Add an optional approval remark for the student's transaction receipt."
            : "Provide a clear reason for rejecting this hardware request."
        }
        confirmLabel={confirmAction?.type === "approve" ? "Approve Request" : "Confirm Rejection"}
        variant={confirmAction?.type === "reject" ? "danger" : "primary"}
        requireInput={confirmAction?.type === "reject"}
        inputLabel={confirmAction?.type === "approve" ? "Approval Remark" : "Rejection Reason"}
        defaultInputValue={
          confirmAction?.type === "approve"
            ? "Approved for project use"
            : "Stock allocated for advanced lab session"
        }
        isSubmitting={isActionSubmitting}
        onCancel={() => setConfirmAction(null)}
        onConfirm={handleConfirmAction}
      />
    </div>
  );
};
