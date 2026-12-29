import React, { lazy, Suspense, useEffect } from "react";
import { Routes, Route, Navigate, useLocation } from "react-router-dom";
import { AppLayout } from "../layouts/AppLayout";
import { LoginPage } from "../pages/LoginPage";
import { ProtectedRoute } from "../components/routes/ProtectedRoute";
import { useAuth } from "../contexts/AuthContext";

import { StudentDashboard } from "../pages/student/StudentDashboard";
import { BrowseComponents } from "../pages/student/BrowseComponents";

// Lazy-load other pages to code-split the application
const ForgotPasswordPage = lazy(() =>
  import("../pages/ForgotPasswordPage").then((m) => ({ default: m.ForgotPasswordPage }))
);
const ResetPasswordPage = lazy(() =>
  import("../pages/ResetPasswordPage").then((m) => ({ default: m.ResetPasswordPage }))
);
const VerifyReceipt = lazy(() =>
  import("../pages/VerifyReceipt").then((m) => ({ default: m.VerifyReceipt }))
);
const PrivacyPage = lazy(() =>
  import("../pages/PrivacyPage").then((m) => ({ default: m.PrivacyPage }))
);

// Student Pages (Dashboard & Browse are eager for 0ms navigation)
const CartPage = lazy(() =>
  import("../pages/student/CartPage").then((m) => ({ default: m.CartPage }))
);
const MyRequests = lazy(() =>
  import("../pages/student/MyRequests").then((m) => ({ default: m.MyRequests }))
);
const StudentHistory = lazy(() =>
  import("../pages/student/StudentHistory").then((m) => ({ default: m.StudentHistory }))
);
const ReturnPortal = lazy(() =>
  import("../pages/student/ReturnPortal").then((m) => ({ default: m.ReturnPortal }))
);
const StudentNotifications = lazy(() =>
  import("../pages/student/StudentNotifications").then((m) => ({ default: m.StudentNotifications }))
);
const StudentProfile = lazy(() =>
  import("../pages/student/StudentProfile").then((m) => ({ default: m.StudentProfile }))
);

// Faculty Pages
const FacultyDashboard = lazy(() =>
  import("../pages/faculty/FacultyDashboard").then((m) => ({ default: m.FacultyDashboard }))
);
const PendingRequests = lazy(() =>
  import("../pages/faculty/PendingRequests").then((m) => ({ default: m.PendingRequests }))
);
const ReturnApprovals = lazy(() =>
  import("../pages/faculty/ReturnApprovals").then((m) => ({ default: m.ReturnApprovals }))
);
const ApprovalHistory = lazy(() =>
  import("../pages/faculty/ApprovalHistory").then((m) => ({ default: m.ApprovalHistory }))
);
const InventoryManagement = lazy(() =>
  import("../pages/faculty/InventoryManagement").then((m) => ({ default: m.InventoryManagement }))
);
const OutstandingComponents = lazy(() =>
  import("../pages/faculty/OutstandingComponents").then((m) => ({ default: m.OutstandingComponents }))
);
const PurchaseOrders = lazy(() =>
  import("../pages/faculty/PurchaseOrders").then((m) => ({ default: m.PurchaseOrders }))
);
const StockEntryHistory = lazy(() =>
  import("../pages/faculty/StockEntryHistory").then((m) => ({ default: m.StockEntryHistory }))
);

// Admin Pages
const AdminDashboard = lazy(() =>
  import("../pages/admin/AdminDashboard").then((m) => ({ default: m.AdminDashboard }))
);
const UserManagement = lazy(() =>
  import("../pages/admin/UserManagement").then((m) => ({ default: m.UserManagement }))
);
const ReportsAnalytics = lazy(() =>
  import("../pages/admin/ReportsAnalytics").then((m) => ({ default: m.ReportsAnalytics }))
);
const EmailSendingPage = lazy(() =>
  import("../pages/admin/EmailSendingPage").then((m) => ({ default: m.EmailSendingPage }))
);
const SystemSettings = lazy(() =>
  import("../pages/admin/SystemSettings").then((m) => ({ default: m.SystemSettings }))
);
const ImportManager = lazy(() =>
  import("../pages/admin/ImportManager").then((m) => ({ default: m.ImportManager }))
);

// Styled Loading Spinner Fallback Matching the Premium Theme
const LoadingFallback = () => (
  <div className="min-h-screen bg-[#F6F7F9] flex items-center justify-center" role="status" aria-live="polite">
    <div className="flex flex-col items-center gap-3">
      <div className="w-8 h-8 border-2 border-[#0B1F4A] border-t-transparent rounded-full animate-spin" aria-hidden="true" />
      <span className="text-xs font-medium text-[#4B5565]">Loading workspace...</span>
    </div>
  </div>
);

const ROUTE_TITLES: Array<[RegExp, string]> = [
  [/^\/$/, "Sign In — EI HUB"],
  [/^\/forgot-password/, "Forgot Password — EI HUB"],
  [/^\/reset-password/, "Reset Password — EI HUB"],
  [/^\/verify-receipt\//, "Verify Request Receipt — EI HUB"],
  [/^\/verify-component\//, "Verify Component — EI HUB"],
  [/\/dashboard$/, "Dashboard — EI HUB"],
  [/\/browse$/, "Browse Lab Components — EI HUB"],
  [/\/cart$/, "Request Cart — EI HUB"],
  [/\/requests$/, "Requests — EI HUB"],
  [/\/return$/, "Return Portal — EI HUB"],
  [/\/history$/, "Request History — EI HUB"],
  [/\/pending-requests$/, "Pending Requests — EI HUB"],
  [/\/return-approvals$/, "Return Approvals — EI HUB"],
  [/\/approval-history$/, "Approval History — EI HUB"],
  [/\/inventory$/, "Inventory Management — EI HUB"],
  [/\/outstanding$/, "Outstanding Components — EI HUB"],
  [/\/purchases$/, "Stock Purchases — EI HUB"],
  [/\/stock-entry-history$/, "Stock Entry History — EI HUB"],
  [/\/reports\/email$/, "Email Reports — EI HUB"],
  [/\/reports$/, "Reports & Analytics — EI HUB"],
  [/\/users$/, "User Management — EI HUB"],
  [/\/imports$/, "Data Imports — EI HUB"],
  [/\/settings$/, "Settings — EI HUB"],
  [/\/notifications$/, "Notifications — EI HUB"],
  [/\/profile$/, "Profile — EI HUB"],
];

const RouteTitleSync: React.FC = () => {
  const { pathname } = useLocation();
  const { user, role } = useAuth();
  useEffect(() => {
    const match = ROUTE_TITLES.find(([re]) => re.test(pathname));
    document.title = match ? match[1] : "EI HUB — Laboratory Operations & Inventory";
  }, [pathname]);

  useEffect(() => {
    if (!user || !role) return;
    const loaders: Array<() => Promise<unknown>> =
      role === "student"
        ? [
            () => import("../pages/student/CartPage"),
            () => import("../pages/student/MyRequests"),
            () => import("../pages/student/StudentHistory"),
            () => import("../pages/student/ReturnPortal"),
            () => import("../pages/student/StudentNotifications"),
            () => import("../pages/student/StudentProfile"),
          ]
        : [
            () => import("../pages/faculty/FacultyDashboard"),
            () => import("../pages/admin/AdminDashboard"),
            () => import("../pages/faculty/InventoryManagement"),
            () => import("../pages/faculty/PurchaseOrders"),
            () => import("../pages/faculty/StockEntryHistory"),
            () => import("../pages/faculty/OutstandingComponents"),
            () => import("../pages/faculty/PendingRequests"),
            () => import("../pages/faculty/ReturnApprovals"),
            () => import("../pages/faculty/ApprovalHistory"),
            () => import("../pages/admin/ReportsAnalytics"),
            () => import("../pages/admin/SystemSettings"),
            () => import("../pages/admin/ImportManager"),
            ...(role === "admin" ? [() => import("../pages/admin/UserManagement")] : []),
          ];

    const run = () => {
      for (const load of loaders) {
        void load().catch(() => {});
      }
    };
    const w = window as unknown as { requestIdleCallback?: (cb: () => void) => number; cancelIdleCallback?: (id: number) => void };
    if (typeof w.requestIdleCallback === "function") {
      const id = w.requestIdleCallback(run);
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(run, 150);
    return () => window.clearTimeout(timer);
  }, [user, role]);

  return null;
};

export const AppRoutes: React.FC = () => {
  return (
    <>
      <RouteTitleSync />
      <Routes>
        {/* Direct Login Page */}
        <Route path="/" element={<LoginPage />} />

        {/* Password Reset Request Page */}
        <Route
          path="/forgot-password"
          element={
            <Suspense fallback={<LoadingFallback />}>
              <ForgotPasswordPage />
            </Suspense>
          }
        />

        {/* Password Reset landing code handler */}
        <Route
          path="/reset-password"
          element={
            <Suspense fallback={<LoadingFallback />}>
              <ResetPasswordPage />
            </Suspense>
          }
        />

        {/* Public Privacy Policy */}
        <Route
          path="/privacy"
          element={
            <Suspense fallback={<LoadingFallback />}>
              <PrivacyPage />
            </Suspense>
          }
        />

        {/* Public Receipt Verification */}
        <Route
          path="/verify-receipt/:requestCode"
          element={
            <Suspense fallback={<LoadingFallback />}>
              <VerifyReceipt />
            </Suspense>
          }
        />
        <Route
          path="/verify-component/:requestCode"
          element={
            <Suspense fallback={<LoadingFallback />}>
              <VerifyReceipt />
            </Suspense>
          }
        />

        {/* Student Protected Routes */}
        <Route
          path="/student"
          element={
            <ProtectedRoute allowedRoles={["student"]}>
              <AppLayout />
            </ProtectedRoute>
          }
        >
          <Route index element={<Navigate to="/student/dashboard" replace />} />
          <Route path="dashboard" element={<StudentDashboard />} />
          <Route path="browse" element={<BrowseComponents />} />
          <Route path="cart" element={<CartPage />} />
          <Route path="requests" element={<MyRequests />} />
          <Route path="return" element={<ReturnPortal />} />
          <Route path="history" element={<StudentHistory />} />
          <Route path="notifications" element={<StudentNotifications />} />
          <Route path="profile" element={<StudentProfile />} />
        </Route>

        {/* Faculty Protected Routes */}
        <Route
          path="/faculty"
          element={
            <ProtectedRoute allowedRoles={["faculty"]}>
              <AppLayout />
            </ProtectedRoute>
          }
        >
          <Route index element={<Navigate to="/faculty/dashboard" replace />} />
          <Route path="dashboard" element={<FacultyDashboard />} />
          <Route path="pending-requests" element={<PendingRequests />} />
          <Route path="return-approvals" element={<ReturnApprovals />} />
          <Route path="approval-history" element={<ApprovalHistory />} />
          <Route path="inventory" element={<InventoryManagement />} />
          <Route path="outstanding" element={<OutstandingComponents />} />
          <Route path="purchases" element={<PurchaseOrders />} />
          <Route path="stock-entry-history" element={<StockEntryHistory />} />
          <Route path="reports" element={<ReportsAnalytics />} />
          <Route path="reports/email" element={<EmailSendingPage />} />
          <Route path="requests" element={<PendingRequests />} />
          <Route path="imports" element={<ImportManager />} />
          <Route path="settings" element={<SystemSettings />} />
          <Route path="notifications" element={<StudentNotifications />} />
          <Route path="profile" element={<StudentProfile />} />
        </Route>

        {/* Admin Protected Routes */}
        <Route
          path="/admin"
          element={
            <ProtectedRoute allowedRoles={["admin"]}>
              <AppLayout />
            </ProtectedRoute>
          }
        >
          <Route index element={<Navigate to="/admin/dashboard" replace />} />
          <Route path="dashboard" element={<AdminDashboard />} />
          <Route path="users" element={<UserManagement />} />
          <Route path="pending-requests" element={<PendingRequests />} />
          <Route path="return-approvals" element={<ReturnApprovals />} />
          <Route path="approval-history" element={<ApprovalHistory />} />
          <Route path="inventory" element={<InventoryManagement />} />
          <Route path="outstanding" element={<OutstandingComponents />} />
          <Route path="purchases" element={<PurchaseOrders />} />
          <Route path="stock-entry-history" element={<StockEntryHistory />} />
          <Route path="reports" element={<ReportsAnalytics />} />
          <Route path="reports/email" element={<EmailSendingPage />} />
          <Route path="requests" element={<PendingRequests />} />
          <Route path="settings" element={<SystemSettings />} />
          <Route path="notifications" element={<StudentNotifications />} />
          <Route path="imports" element={<ImportManager />} />
          <Route path="profile" element={<StudentProfile />} />
        </Route>

        {/* Catch-all redirect to Landing */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
};
