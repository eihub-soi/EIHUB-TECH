import React, { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import { formatTimeOnly, parseUTCDate } from "../../utils/timestamp";
import { mockEngine } from "../../services/mockEngine";
import { StatCard } from "../../components/common/StatCard";
import { generateStudentReceiptPdf } from "../../utils/pdfGenerator";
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

  const [requests, setRequests] = useState<BorrowRequest[]>([]);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [syncState, setSyncState] = useState(() => mockEngine.getSyncState());

  useEffect(() => {
    mockEngine.syncWithD1(false);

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

  const handleDownloadLatestReceipt = async () => {
    const approvedReq =
      requests.find((r) => r.status === "approved") || requests[0];
    if (approvedReq) {
      toast.info("Generating official PDF receipt...");
      try {
        await generateStudentReceiptPdf(approvedReq);
        toast.success("Receipt downloaded successfully.");
      } catch (err) {
        console.error(err);
        toast.error("Failed to generate PDF receipt.");
      }
    } else {
      toast.error("No borrow requests found to download receipt.");
    }
  };

  const chartData = getStudentChartData(requests);

  const now = new Date();
  const standardMonthsFull = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const currentMonthLabel = standardMonthsFull[now.getMonth()];
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const dateRangeLabel = `${currentMonthLabel} 01 - ${currentMonthLabel} ${daysInMonth}`;

  return (
    <div className="space-y-6">
      {/* Welcome Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-6 rounded-2xl bg-white border border-[#111827]/8 shadow-card">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl font-semibold text-[#111827] tracking-tight">
              Welcome back, {user?.full_name || "Student"}
            </h1>
            <span className="px-2.5 py-0.5 rounded-md text-xs font-medium bg-[#EFF6FF] text-[#0B1F4A] border border-blue-200">
              Student
            </span>
          </div>
          <p className="text-xs sm:text-sm text-[#4B5565] mt-1">
            Overview of active lab loans, request statuses, and updates.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => navigate("/student/browse")}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs sm:text-sm font-semibold transition-colors"
          >
            <PlusCircle className="w-4 h-4" aria-hidden="true" />
            <span>Request Component</span>
          </button>
        </div>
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
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((idx) => (
            <div key={idx} className="h-24 rounded-xl bg-white border border-[#E5E7EB] animate-pulse" />
          ))}
        </div>
      ) : (
      /* KPI Cards Grid */
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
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
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Borrowing Overview Chart */}
        <div className="lg:col-span-2 p-6 glass-card border border-[#E5E7EB] space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-black">
                Borrowing Overview (This Month)
              </h3>
              <p className="text-[11px] text-gray-700">
                Total component transactions activity
              </p>
            </div>
            <span className="text-[11px] text-gray-700 font-medium">
              {dateRangeLabel}
            </span>
          </div>

          <div className="h-64 w-full pt-4">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData}>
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
                <Area
                  type="monotone"
                  dataKey="borrowings"
                  stroke="#6366F1"
                  strokeWidth={3}
                  fillOpacity={1}
                  fill="url(#colorBorrow)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Recent Notifications List */}
        <div className="p-6 glass-card border border-[#E5E7EB] space-y-4">
          <div className="flex items-center justify-between pb-2 border-b border-[#E5E7EB]">
            <h3 className="text-sm font-bold text-black flex items-center gap-2">
              <Bell className="w-4 h-4 text-blue-900" /> Recent Notifications
            </h3>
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
                      <span className="text-[10px] text-[#6B7280] font-mono">
                        {formatTimeOnly(n.created_at)}
                      </span>
                    </div>
                    <p className="text-black text-[11px]">{n.message}</p>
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
