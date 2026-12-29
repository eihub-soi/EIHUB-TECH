import React from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import { formatTimeOnly } from "../../utils/timestamp";
import { mockEngine } from "../../services/mockEngine";
import { normalizeSystemOverviewResponse } from "../../utils/apiResponse";
import { StatCard } from "../../components/common/StatCard";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
} from "recharts";
import {
  Users,
  GraduationCap,
  Briefcase,
  Shield,
  Activity,
  Boxes,
  ArrowRight,
  CheckCircle2,
  Clock,
  PlusCircle,
} from "lucide-react";

import { apiRequest } from "../../utils/api";
import { getCachedAdminProfiles } from "../../services/adminProfilesCache";
import { useRealtimeSubscription } from "../../hooks/useRealtimeSubscription";

export const AdminDashboard: React.FC = () => {
  const { user, isLoading: isAuthLoading } = useAuth();
  const navigate = useNavigate();

  const preloadedOverview = mockEngine.getSystemOverview();
  const [systemOverviewData, setSystemOverviewData] = React.useState<{ day: string; users: number; requests: number }[]>(
    () => (preloadedOverview ? normalizeSystemOverviewResponse(preloadedOverview) ?? [] : []),
  );
  const [overviewUserCounts, setOverviewUserCounts] = React.useState<{
    totalUsers: number;
    totalStudents: number;
    totalFaculty: number;
    totalAdmins: number;
  } | null>(() =>
    preloadedOverview && typeof preloadedOverview.totalUsers === "number"
      ? {
          totalUsers: preloadedOverview.totalUsers,
          totalStudents: Number(preloadedOverview.totalStudents ?? 0),
          totalFaculty: Number(preloadedOverview.totalFaculty ?? 0),
          totalAdmins: Number(preloadedOverview.totalAdmins ?? 0),
        }
      : null,
  );
  const [isLoading, setIsLoading] = React.useState<boolean>(() => !preloadedOverview);
  const [isReconnecting, setIsReconnecting] = React.useState<boolean>(false);

  const fetchOverview = React.useCallback(async (isInitial = false) => {
    if (isInitial) {
      setIsLoading(true);
    }
    try {
      const response = await apiRequest("/api/admin/system-overview");
      const formatted = normalizeSystemOverviewResponse(response);
      if (formatted) {
        setSystemOverviewData(formatted);
        setIsReconnecting(false);
      }
      if (response && typeof response.totalUsers === "number") {
        setOverviewUserCounts({
          totalUsers: response.totalUsers,
          totalStudents: Number(response.totalStudents ?? 0),
          totalFaculty: Number(response.totalFaculty ?? 0),
          totalAdmins: Number(response.totalAdmins ?? 0),
        });
      }
    } catch {
      setIsReconnecting(true);
    } finally {
      if (isInitial) {
        setIsLoading(false);
      }
    }
  }, []);

  const [, setSyncTick] = React.useState(0);

  useRealtimeSubscription(["users", "dashboard", "inventory", "requests", "returns"], () => {
    if (!isAuthLoading && user) {
      void fetchOverview(false);
    }
  });

  React.useEffect(() => {
    if (!isAuthLoading && user) {
      fetchOverview(true);
      mockEngine.syncWithD1(true);

      const unsubscribe = mockEngine.subscribe(() => {
        setSyncTick((t) => t + 1);
      });

      return () => {
        unsubscribe();
      };
    }
  }, [fetchOverview, isAuthLoading, user]);

  const stats = mockEngine.getSystemStats();
  const syncState = mockEngine.getSyncState();
  const cachedProfiles = getCachedAdminProfiles({
    userId: user?.id || (user as any)?.uid || "",
  })?.items ?? null;
  const resolvedUsers = overviewUserCounts ?? (cachedProfiles && cachedProfiles.length > 0
    ? {
        totalUsers: cachedProfiles.length,
        totalStudents: cachedProfiles.filter((p) => p.role === "student").length,
        totalFaculty: cachedProfiles.filter((p) => p.role === "faculty").length,
        totalAdmins: cachedProfiles.filter((p) => p.role === "admin").length,
      }
    : {
        totalUsers: stats.totalUsers,
        totalStudents: stats.totalStudents,
        totalFaculty: stats.totalFaculty,
        totalAdmins: stats.totalAdmins,
      });

  const components = mockEngine.getComponents();
  const totalCategories = new Set(components.map((c) => c.category)).size;

  const inventorySummaryDonut = [
    { name: "Available", value: stats.availableStock, color: "#10B981" },
    { name: "Outstanding", value: stats.outstandingStock, color: "#6366F1" },
    { name: "Low Stock", value: stats.lowStockItemsCount, color: "#F59E0B" },
    {
      name: "Out of Stock",
      value: stats.outOfStockItemsCount,
      color: "#EF4444",
    },
  ];

  return (
    <div className="space-y-4 sm:space-y-6 mobile-page-enter">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 p-4 sm:p-6 rounded-2xl bg-white border border-[#111827]/8 shadow-card">
        <div>
          <div className="flex items-center flex-wrap gap-2">
            <h1 className="text-xl sm:text-2xl font-semibold text-[#111827] tracking-tight">
              Admin Dashboard
            </h1>
            <span className="px-2.5 py-0.5 rounded-md text-[11px] font-medium bg-amber-50 text-[#B45309] border border-amber-200">
              System Admin Console
            </span>
          </div>
          <p className="text-xs text-[#4B5565] mt-1">
            Master system health, user permissions, audit trail, and global
            inventory analytics.
          </p>
        </div>
      </div>

      {/* Mobile Quick Actions */}
      <div className="grid grid-cols-2 gap-2 lg:hidden">
        <button
          type="button"
          onClick={() => navigate("/admin/users")}
          className="min-h-[44px] px-3 py-2 rounded-xl bg-white border border-[#111827]/8 shadow-card text-xs font-medium text-[#111827] flex items-center justify-center gap-1.5 hover:bg-[#F6F7F9] transition-colors"
        >
          <Users className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" aria-hidden="true" />
          <span>Users</span>
        </button>
        <button
          type="button"
          onClick={() => navigate("/admin/pending-requests")}
          className="min-h-[44px] px-3 py-2 rounded-xl bg-white border border-[#111827]/8 shadow-card text-xs font-medium text-[#111827] flex items-center justify-center gap-1.5 hover:bg-[#F6F7F9] transition-colors"
        >
          <Clock className="w-3.5 h-3.5 text-[#B45309] shrink-0" aria-hidden="true" />
          <span>Requests</span>
        </button>
        <button
          type="button"
          onClick={() => navigate("/admin/inventory")}
          className="min-h-[44px] px-3 py-2 rounded-xl bg-white border border-[#111827]/8 shadow-card text-xs font-medium text-[#111827] flex items-center justify-center gap-1.5 hover:bg-[#F6F7F9] transition-colors"
        >
          <Boxes className="w-3.5 h-3.5 text-[#16A34A] shrink-0" aria-hidden="true" />
          <span>Inventory</span>
        </button>
        <button
          type="button"
          onClick={() => navigate("/admin/settings")}
          className="min-h-[44px] px-3 py-2 rounded-xl bg-white border border-[#111827]/8 shadow-card text-xs font-medium text-[#111827] flex items-center justify-center gap-1.5 hover:bg-[#F6F7F9] transition-colors"
        >
          <Shield className="w-3.5 h-3.5 text-[#0B1F4A] shrink-0" aria-hidden="true" />
          <span>Settings</span>
        </button>
      </div>

      {/* Stock Metrics Panel */}
      {!syncState.hasSyncedOnce && components.length === 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3" aria-busy="true">
          {[1, 2, 3, 4, 5, 6].map((idx) => (
            <div key={idx} className="h-[74px] rounded-2xl bg-white border border-slate-200/80 animate-pulse" />
          ))}
        </div>
      ) : (
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="p-4 rounded-2xl bg-white border border-slate-200/80 border-t-2 border-t-purple-400/60 shadow-sm hover:shadow-md hover:border-purple-400 hover:border-t-purple-600 transition-colors duration-300 hover:-translate-y-0.5 text-center space-y-1">
          <p className="text-[10px] text-gray-700 font-bold uppercase">
            Total Categories
          </p>
          <h4 className="text-xl font-semibold text-[#111827]">
            {totalCategories}
          </h4>
        </div>

        <div className="p-4 rounded-2xl bg-white border border-slate-200/80 border-t-2 border-t-purple-400/60 shadow-sm hover:shadow-md hover:border-purple-400 hover:border-t-purple-600 transition-colors duration-300 hover:-translate-y-0.5 text-center space-y-1">
          <p className="text-[10px] text-gray-700 font-bold uppercase">
            Total Components
          </p>
          <h4 className="text-xl font-semibold text-[#111827]">
            {stats.totalComponents}
          </h4>
        </div>

        <div className="p-4 rounded-2xl bg-white border border-slate-200/80 border-t-2 border-t-purple-400/60 shadow-sm hover:shadow-md hover:border-purple-400 hover:border-t-purple-600 transition-colors duration-300 hover:-translate-y-0.5 text-center space-y-1">
          <p className="text-[10px] text-gray-700 font-bold uppercase">
            Available Stock
          </p>
          <h4 className="text-xl font-semibold text-emerald-900">
            {stats.availableStock}
          </h4>
        </div>

        <div className="p-4 rounded-2xl bg-white border border-slate-200/80 border-t-2 border-t-purple-400/60 shadow-sm hover:shadow-md hover:border-purple-400 hover:border-t-purple-600 transition-colors duration-300 hover:-translate-y-0.5 text-center space-y-1">
          <p className="text-[10px] text-gray-700 font-bold uppercase">
            Outstanding Stock
          </p>
          <h4 className="text-xl font-semibold text-blue-900">
            {stats.outstandingStock}
          </h4>
        </div>

        <div className="p-4 rounded-2xl bg-white border border-slate-200/80 border-t-2 border-t-purple-400/60 shadow-sm hover:shadow-md hover:border-purple-400 hover:border-t-purple-600 transition-colors duration-300 hover:-translate-y-0.5 text-center space-y-1">
          <p className="text-[10px] text-gray-700 font-bold uppercase">
            Low Stock Items
          </p>
          <h4 className="text-xl font-semibold text-amber-900">
            {stats.lowStockItemsCount}
          </h4>
        </div>

        <div className="p-4 rounded-2xl bg-white border border-slate-200/80 border-t-2 border-t-purple-400/60 shadow-sm hover:shadow-md hover:border-purple-400 hover:border-t-purple-600 transition-colors duration-300 hover:-translate-y-0.5 text-center space-y-1">
          <p className="text-[10px] text-gray-700 font-bold uppercase">
            Out of Stock Items
          </p>
          <h4 className="text-xl font-semibold text-rose-900">
            {stats.outOfStockItemsCount}
          </h4>
        </div>
      </div>
      )}

      {/* Sync error banner with retry */}
      {(isReconnecting || syncState.lastSyncError) && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-between gap-3 text-xs text-rose-800">
          <span>{syncState.lastSyncError || "Unable to refresh live overview metrics from the database."}</span>
          <button
            type="button"
            onClick={() => {
              fetchOverview(true);
              mockEngine.syncWithD1(true);
            }}
            className="px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-white font-semibold shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* KPI Cards Grid matching reference UI preview */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <StatCard
          title="Total Users"
          value={resolvedUsers.totalUsers}
          subtitle="Registered accounts"
          icon={Users}
          roleTheme="admin"
        />
        <StatCard
          title="Students"
          value={resolvedUsers.totalStudents}
          subtitle="Active student access"
          icon={GraduationCap}
          roleTheme="admin"
        />
        <StatCard
          title="Faculty"
          value={resolvedUsers.totalFaculty}
          subtitle="Approved lab supervisors"
          icon={Briefcase}
          roleTheme="admin"
        />
        <StatCard
          title="Admins"
          value={resolvedUsers.totalAdmins}
          subtitle="Full access administrators"
          icon={Shield}
          roleTheme="admin"
        />
      </div>

      {/* Main Charts Section matching reference preview UI */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* System Overview Multi-Line Chart */}
        <div className="lg:col-span-2 p-6 rounded-2xl glass-card border border-[#E5E7EB] space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-[#111827]">System Overview</h3>
                {isReconnecting && (
                  <span className="flex items-center gap-1.5 text-xs font-medium text-[#B45309] bg-amber-50 px-2.5 py-0.5 rounded-md border border-amber-200">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#B45309]" aria-hidden="true" />
                    Database reconnecting
                  </span>
                )}
              </div>
              <p className="text-[11px] text-gray-700">
                Total active users & component requests growth
              </p>
            </div>
            <div className="flex items-center gap-3 text-[10px] font-bold">
              <span className="flex items-center gap-1 text-blue-900">
                <span className="w-2 h-2 rounded-full bg-[#60A5FA]" /> Users
              </span>
              <span className="flex items-center gap-1.5 text-[#B45309]">
                <span className="w-2 h-2 rounded-full bg-[#B45309]" /> Requests
              </span>
            </div>
          </div>

          <div className="h-64 w-full pt-4">
            {isLoading && systemOverviewData.length === 0 ? (
              <div className="h-full w-full flex flex-col items-center justify-center bg-[#F6F7F9] rounded-xl space-y-2 border border-[#111827]/8">
                <div className="w-6 h-6 border-2 border-[#0B1F4A] border-t-transparent rounded-full animate-spin" aria-hidden="true" />
                <p className="text-xs text-[#4B5565] font-medium">Loading live analytics...</p>
              </div>
            ) : systemOverviewData.length === 0 ? (
              <div className="h-full w-full flex flex-col items-center justify-center bg-gray-50/50 rounded-2xl space-y-1 border border-[#E5E7EB]">
                <p className="text-xs text-[#4B5565] font-bold">No system analytics data available</p>
                <p className="text-[10px] text-[#4B5565]">Add profiles or requests to populate the chart.</p>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={systemOverviewData}>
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
                  <Line
                    type="monotone"
                    dataKey="users"
                    stroke="#6366F1"
                    strokeWidth={3}
                    dot={{ r: 4 }}
                  />
                  <Line
                    type="monotone"
                    dataKey="requests"
                    stroke="#D4AF37"
                    strokeWidth={3}
                    dot={{ r: 4 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        {/* Inventory Summary Donut Chart */}
        <div className="p-6 rounded-2xl glass-card border border-[#E5E7EB] space-y-4">
          <div>
            <h3 className="text-sm font-bold text-[#111827]">Inventory Summary</h3>
            <p className="text-[11px] text-gray-700">
              Stock health status distribution
            </p>
          </div>

          <div className="h-44 w-full flex items-center justify-center">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={inventorySummaryDonut}
                  cx="50%"
                  cy="50%"
                  innerRadius={45}
                  outerRadius={70}
                  paddingAngle={5}
                  dataKey="value"
                >
                  {inventorySummaryDonut.map((entry, index) => (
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
            <div className="flex items-center justify-between text-[11px] text-[#111827]">
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />{" "}
                Total Components
              </span>
              <span className="font-bold text-[#111827]">
                {stats.totalComponents}
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px] text-[#111827]">
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />{" "}
                Available
              </span>
              <span className="font-bold text-emerald-900">
                {stats.availableStock}
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px] text-[#111827]">
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-[#60A5FA]" />{" "}
                Outstanding
              </span>
              <span className="font-bold text-indigo-900">
                {stats.outstandingStock}
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px] text-[#111827]">
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-500" /> Low
                Stock
              </span>
              <span className="font-bold text-amber-900">
                {stats.lowStockItemsCount}
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px] text-[#111827]">
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-rose-500" /> Out of
                Stock
              </span>
              <span className="font-bold text-rose-900">
                {stats.outOfStockItemsCount}
              </span>
            </div>
          </div>

        </div>
      </div>
    </div>
  );
};
