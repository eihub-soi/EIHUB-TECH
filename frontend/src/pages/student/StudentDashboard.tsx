import React, { useState, useEffect, useRef, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import { formatTimeOnly, parseUTCDate } from "../../utils/timestamp";
import { mockEngine } from "../../services/mockEngine";
import { StatCard } from "../../components/common/StatCard";
import { toast } from "sonner";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import {
  Boxes,
  Clock,
  CheckCircle2,
  RotateCcw,
  Bell,
  ArrowRight,
  Download,
  PlusCircle,
  AlertCircle,
  Sparkles,
  Search,
  Info,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { BorrowRequest } from "../../types";

// Helper to get student's dynamic monthly borrowings chart data
const getStudentChartData = (requests: BorrowRequest[]) => {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const monthLabel = monthNames[month];
  
  const data = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const dayStr = `${monthLabel} ${d < 10 ? '0' + d : d}`;
    
    // Filter requests requested on this day in the current month/year
    const dailyBorrowings = requests.filter((r) => {
      const reqDate = new Date(r.requested_at);
      return (
        reqDate.getDate() === d &&
        reqDate.getMonth() === month &&
        reqDate.getFullYear() === year
      );
    }).length;
    
    data.push({
      day: dayStr,
      borrowings: dailyBorrowings,
    });
  }
  return data;
};

export const StudentDashboard: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [requests, setRequests] = useState<BorrowRequest[]>(() =>
    mockEngine.getRequests().filter((r) =>
      user?.id ? r.student_id === user.id : r.student_id === "usr-student-1",
    ),
  );
  const [notifications, setNotifications] = useState<any[]>(() => {
    const raw = user ? mockEngine.getNotifications(user.id) : [];
    return [...raw].sort(
      (a, b) =>
        parseUTCDate(b.created_at).getTime() -
        parseUTCDate(a.created_at).getTime(),
    );
  });
  const [syncState, setSyncState] = useState(() => mockEngine.getSyncState());

  useEffect(() => {
    mockEngine.syncWithD1(true);

    const updateDashboardData = () => {
      setSyncState(mockEngine.getSyncState());
      const allReqs = mockEngine.getRequests();
      const studentReqs = allReqs.filter(
        (r) => (user?.id ? r.student_id === user.id : r.student_id === "usr-student-1"),
      );
      setRequests(studentReqs);

      const rawNotifications = user ? mockEngine.getNotifications(user.id) : [];
      const sortedNotifs = [...rawNotifications].sort((a, b) => {
        return (
          parseUTCDate(b.created_at).getTime() -
          parseUTCDate(a.created_at).getTime()
        );
      });
      setNotifications(sortedNotifs);
    };

    updateDashboardData();

    const unsubscribe = mockEngine.subscribe(updateDashboardData);
    return unsubscribe;
  }, [user]);

  const borrowedCount = requests.filter(
    (r) =>
      (r.status === "approved" ||
        r.status === "overdue" ||
        r.status === "partially-returned" ||
        r.status === "return-pending" ||
        r.status === "return-requested" ||
        r.status === "return_requested" ||
        r.status === "return-approved" ||
        r.status === "return-rejected") &&
      !r.returned_at,
  ).length;
  const pendingCount = requests.filter((r) => r.status === "pending").length;
  const approvedCount = requests.filter(
    (r) =>
      r.status === "approved" ||
      r.status === "partially-returned" ||
      r.status === "return-pending" ||
      r.status === "overdue" ||
      r.status === "return-requested" ||
      r.status === "return_requested" ||
      r.status === "return-approved" ||
      r.status === "return-rejected",
  ).length;
  const returnPendingCount = requests.filter(
    (r) =>
      r.status === "return-requested" ||
      r.status === "return_requested" ||
      r.status === "return-pending" ||
      (Boolean(r.return_requested_at) &&
        !r.returned_at &&
        r.status !== "returned" &&
        r.status !== "return-approved" &&
        r.status !== "return-rejected" &&
        r.status !== "partially-returned" &&
        r.status !== "rejected"),
  ).length;

  const chartData = getStudentChartData(requests);
  const totalDays = chartData.length;
  const MIN_ZOOM_DAYS = Math.min(5, totalDays);

  const [zoomRange, setZoomRange] = useState<[number, number]>([0, Math.max(0, totalDays - 1)]);
  const dragRef = useRef<{ active: boolean; startX: number; origStart: number; origEnd: number } | null>(null);
  const chartBoxRef = useRef<HTMLDivElement | null>(null);

  // Keep zoomRange clamped if month day count changes
  useEffect(() => {
    setZoomRange((prev) => {
      const maxIdx = Math.max(0, totalDays - 1);
      const s = Math.max(0, Math.min(prev[0], maxIdx));
      const e = Math.max(s, Math.min(prev[1], maxIdx));
      return [s, e];
    });
  }, [totalDays]);

  const [startIdx, endIdx] = zoomRange;
  const visibleChartData = chartData.slice(startIdx, endIdx + 1);
  const isZoomed = startIdx > 0 || endIdx < totalDays - 1;
  const canZoomIn = endIdx - startIdx + 1 > MIN_ZOOM_DAYS;

  const handleZoomIn = useCallback(() => {
    setZoomRange(([s, e]) => {
      const len = e - s + 1;
      if (len <= MIN_ZOOM_DAYS) return [s, e];
      const nextLen = Math.max(MIN_ZOOM_DAYS, Math.round(len * 0.65));
      const mid = Math.floor((s + e) / 2);
      let ns = Math.max(0, mid - Math.floor(nextLen / 2));
      let ne = ns + nextLen - 1;
      if (ne > totalDays - 1) {
        ne = totalDays - 1;
        ns = Math.max(0, ne - nextLen + 1);
      }
      return [ns, ne];
    });
  }, [MIN_ZOOM_DAYS, totalDays]);

  const handleZoomOut = useCallback(() => {
    setZoomRange(([s, e]) => {
      const len = e - s + 1;
      if (len >= totalDays) return [0, Math.max(0, totalDays - 1)];
      const nextLen = Math.min(totalDays, Math.max(len + 2, Math.round(len * 1.5)));
      const mid = Math.floor((s + e) / 2);
      let ns = Math.max(0, mid - Math.floor(nextLen / 2));
      let ne = ns + nextLen - 1;
      if (ne > totalDays - 1) {
        ne = totalDays - 1;
        ns = Math.max(0, ne - nextLen + 1);
      }
      return [ns, ne];
    });
  }, [totalDays]);

  const handleResetZoom = useCallback(() => {
    setZoomRange([0, Math.max(0, totalDays - 1)]);
  }, [totalDays]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isZoomed) return;
    dragRef.current = {
      active: true,
      startX: e.clientX,
      origStart: startIdx,
      origEnd: endIdx,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current?.active || !chartBoxRef.current) return;
    const width = chartBoxRef.current.clientWidth || 300;
    const span = dragRef.current.origEnd - dragRef.current.origStart + 1;
    const pxPerDay = Math.max(8, width / span);
    const deltaDays = Math.round((dragRef.current.startX - e.clientX) / pxPerDay);
    let ns = dragRef.current.origStart + deltaDays;
    let ne = dragRef.current.origEnd + deltaDays;
    if (ns < 0) {
      ns = 0;
      ne = span - 1;
    }
    if (ne > totalDays - 1) {
      ne = totalDays - 1;
      ns = Math.max(0, ne - span + 1);
    }
    setZoomRange([ns, ne]);
  };

  const handlePointerUp = () => {
    if (dragRef.current) dragRef.current.active = false;
  };

  const handleChartWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (Math.abs(e.deltaY) < 4) return;
    if (e.deltaY < 0 && canZoomIn) {
      e.preventDefault();
      handleZoomIn();
    } else if (e.deltaY > 0 && isZoomed) {
      e.preventDefault();
      handleZoomOut();
    }
  };

  const now = new Date();
  const standardMonthsFull = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const currentMonthLabel = standardMonthsFull[now.getMonth()];
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const fullRangeLabel = `${currentMonthLabel} 01 - ${currentMonthLabel} ${daysInMonth}`;
  const visibleRangeLabel =
    visibleChartData.length > 0 && isZoomed
      ? `${visibleChartData[0].day} – ${visibleChartData[visibleChartData.length - 1].day}`
      : fullRangeLabel;

  return (
    <div className="space-y-4 sm:space-y-6 mobile-page-enter">
      {/* Welcome Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 sm:gap-4 p-4 sm:p-6 rounded-2xl bg-white border border-[#111827]/8 shadow-card">
        <div className="min-w-0">
          <div className="flex items-center flex-wrap gap-2">
            <h1 className="text-lg sm:text-2xl font-semibold text-[#111827] tracking-tight truncate">
              {user?.full_name || "Student"}
            </h1>
            <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-[#EFF6FF] text-[#0B1F4A] border border-blue-200 shrink-0">
              Student
            </span>
          </div>
          <p className="text-xs sm:text-sm text-[#4B5565] mt-0.5 sm:mt-1">
            Active lab loans, request statuses, and updates.
          </p>
        </div>

        <div className="flex items-center gap-2 sm:gap-3">
          <button
            type="button"
            onClick={() => navigate("/student/browse")}
            className="w-full sm:w-auto min-h-[44px] sm:min-h-0 flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs sm:text-sm font-semibold transition-colors"
          >
            <PlusCircle className="w-4 h-4" aria-hidden="true" />
            <span>Request Component</span>
          </button>
        </div>
      </div>

      {/* Mobile Quick Actions */}
      <div className="grid grid-cols-3 gap-2 lg:hidden">
        <button
          type="button"
          onClick={() => navigate("/student/browse")}
          className="min-h-[44px] px-2.5 py-2 rounded-xl bg-white border border-[#111827]/8 shadow-card text-xs font-medium text-[#111827] flex items-center justify-center gap-1.5 hover:bg-[#F6F7F9] transition-colors"
        >
          <Boxes className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" aria-hidden="true" />
          <span className="truncate">Browse</span>
        </button>
        <button
          type="button"
          onClick={() => navigate("/student/cart")}
          className="min-h-[44px] px-2.5 py-2 rounded-xl bg-white border border-[#111827]/8 shadow-card text-xs font-medium text-[#111827] flex items-center justify-center gap-1.5 hover:bg-[#F6F7F9] transition-colors"
        >
          <ArrowRight className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" aria-hidden="true" />
          <span className="truncate">Cart</span>
        </button>
        <button
          type="button"
          onClick={() => navigate("/student/return")}
          className="min-h-[44px] px-2.5 py-2 rounded-xl bg-white border border-[#111827]/8 shadow-card text-xs font-medium text-[#111827] flex items-center justify-center gap-1.5 hover:bg-[#F6F7F9] transition-colors"
        >
          <RotateCcw className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" aria-hidden="true" />
          <span className="truncate">Returns</span>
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

      {syncState.isSyncing && !syncState.hasSyncedOnce && requests.length === 0 ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[1, 2, 3, 4].map((idx) => (
            <div key={idx} className="h-24 rounded-xl bg-white border border-[#E5E7EB]" />
          ))}
        </div>
      ) : (
      /* KPI Cards Grid */
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <StatCard
          title="Borrowed Items"
          value={borrowedCount}
          subtitle="Currently borrowed"
          icon={Boxes}
          roleTheme="student"
        />
        <StatCard
          title="Pending Requests"
          value={pendingCount}
          subtitle="Awaiting approval"
          icon={Clock}
          roleTheme="student"
        />
        <StatCard
          title="Approved Requests"
          value={approvedCount}
          subtitle="Approved by faculty"
          icon={CheckCircle2}
          roleTheme="student"
        />
        <StatCard
          title="Return Pending"
          value={returnPendingCount}
          subtitle="Awaiting return"
          icon={RotateCcw}
          roleTheme="student"
        />
      </div>
      )}

      {/* Main Grid: Borrowing Chart & Notifications */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6">
        {/* Borrowing Overview Chart */}
        <div className="lg:col-span-2 p-4 sm:p-6 rounded-xl bg-white border border-[#111827]/8 shadow-card space-y-4 overflow-hidden">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-[#111827]">
                Borrowing Overview (This Month)
              </h2>
              <p className="text-[11px] text-gray-700">
                Total component transactions activity{isZoomed ? " • Drag horizontally to pan" : ""}
              </p>
            </div>
            <div className="flex items-center flex-wrap gap-2">
              <span
                data-testid="chart-date-range"
                className="text-[11px] text-[#374151] font-medium px-2.5 py-1 rounded-md bg-[#F6F7F9] border border-[#E5E7EB]"
              >
                {visibleRangeLabel}
              </span>
              <div className="inline-flex items-center rounded-lg border border-[#D1D5DB] bg-white overflow-hidden">
                <button
                  type="button"
                  onClick={handleZoomIn}
                  disabled={!canZoomIn}
                  aria-label="Zoom in"
                  title="Zoom In"
                  className="p-1.5 text-[#111827] hover:bg-[#F3F4F6] disabled:opacity-40 disabled:cursor-not-allowed transition-colors border-r border-[#E5E7EB]"
                >
                  <ZoomIn className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={handleZoomOut}
                  disabled={!isZoomed}
                  aria-label="Zoom out"
                  title="Zoom Out"
                  className="p-1.5 text-[#111827] hover:bg-[#F3F4F6] disabled:opacity-40 disabled:cursor-not-allowed transition-colors border-r border-[#E5E7EB]"
                >
                  <ZoomOut className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={handleResetZoom}
                  disabled={!isZoomed}
                  aria-label="Reset zoom"
                  title="Reset Zoom"
                  className="px-2 py-1 text-[11px] font-semibold text-[#0B1F4A] hover:bg-[#EFF6FF] disabled:opacity-40 disabled:cursor-not-allowed transition-colors inline-flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  <span>Reset</span>
                </button>
              </div>
            </div>
          </div>

          <div
            ref={chartBoxRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onPointerLeave={handlePointerUp}
            onWheel={handleChartWheel}
            className={`h-64 w-full pt-4 overflow-hidden touch-pan-y select-none ${
              isZoomed ? "cursor-grab active:cursor-grabbing" : ""
            }`}
          >
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={visibleChartData}>
                <defs>
                  <linearGradient id="colorBorrow" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#6366F1" stopOpacity={0.4} />
                    <stop offset="95%" stopColor="#6366F1" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <XAxis
                  dataKey="day"
                  stroke="#64748B"
                  fontSize={11}
                  tickLine={false}
                  minTickGap={16}
                />
                <YAxis stroke="#64748B" fontSize={11} tickLine={false} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#FFFFFF",
                    borderColor: "rgba(17, 24, 39, 0.12)",
                    borderRadius: "10px",
                    fontSize: "12px",
                    color: "#111827",
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="borrowings"
                  stroke="#6366F1"
                  strokeWidth={3}
                  fillOpacity={1}
                  fill="url(#colorBorrow)"
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Recent Notifications List */}
        <div className="p-4 sm:p-6 rounded-xl bg-white border border-[#111827]/8 shadow-card space-y-4">
          <div className="flex items-center justify-between pb-2 border-b border-[#E5E7EB]">
            <h2 className="text-sm font-bold text-[#111827] flex items-center gap-2">
              <Bell className="w-4 h-4 text-blue-900" aria-hidden="true" /> Recent Notifications
            </h2>
            <button
              onClick={() => navigate("/student/notifications")}
              className="text-[11px] text-blue-900 hover:text-indigo-900 font-semibold"
            >
              View All
            </button>
          </div>

          <div className="space-y-3">
            {notifications.length === 0 ? (
              <p className="text-xs text-gray-700 text-center py-6">
                No recent notifications
              </p>
            ) : (
              notifications.slice(0, 3).map((n) => {
                let borderClass = "border-[#60A5FA]";
                let textClass = "text-blue-900";
                let Icon = Info;
                if (n.type === "success") {
                  borderClass = "border-emerald-500/20";
                  textClass = "text-emerald-900";
                  Icon = CheckCircle2;
                } else if (n.type === "warning") {
                  borderClass = "border-rose-500/20";
                  textClass = "text-rose-450"; // standard text color
                  Icon = AlertCircle;
                }

                return (
                  <div
                    key={n.id}
                    className={`p-3 rounded-2xl bg-white border ${borderClass} text-xs space-y-1`}
                  >
                    <div
                      className={`flex items-center justify-between ${textClass} font-bold`}
                    >
                      <span className="flex items-center gap-1.5">
                        <Icon className="w-3.5 h-3.5" />
                        <span className="capitalize">{n.title}</span>
                      </span>
                      <span className="text-[10px] text-[#4B5565] font-mono">
                        {formatTimeOnly(n.created_at)}
                      </span>
                    </div>
                    <p className="text-[#111827] text-[11px]">{n.message}</p>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
