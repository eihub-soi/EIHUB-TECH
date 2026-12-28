import React from "react";
import { Navigate } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import { UserRole } from "../../types";
import { RefreshCw, LogOut, AlertTriangle } from "lucide-react";

interface ProtectedRouteProps {
  children: React.ReactNode;
  allowedRoles: UserRole[];
}

export const ProtectedRoute: React.FC<ProtectedRouteProps> = ({
  children,
  allowedRoles,
}) => {
  const { user, role, isLoading, authError, retryAuth, logout } = useAuth();

  if (isLoading && !user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC]" role="status" aria-live="polite">
        <div className="flex flex-col items-center justify-center space-y-4 text-center px-4">
          <div className="w-14 h-14 rounded-2xl bg-white border border-gray-200 shadow-sm p-2 flex items-center justify-center">
            <img src="/logo.png" alt="EI HUB TECH" className="w-full h-full object-contain rounded-lg" />
          </div>
          <div className="w-8 h-8 border-3 border-[#0B1F4A] border-t-transparent rounded-full animate-spin" aria-hidden="true"></div>
          <div>
            <p className="text-[#111827] font-semibold text-sm">EI HUB TECH</p>
            <p className="text-[#687280] text-xs mt-0.5">Restoring your authenticated session...</p>
          </div>
        </div>
      </div>
    );
  }

  if (authError && !user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC] px-4" role="alert">
        <div className="max-w-md w-full bg-white rounded-2xl border border-gray-200 shadow-card p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200 mx-auto flex items-center justify-center">
            <AlertTriangle className="w-6 h-6 text-amber-700" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-base font-bold text-[#111827]">Session Verification Interrupted</h2>
            <p className="text-xs text-[#687280] mt-1">{authError}</p>
          </div>
          <div className="flex items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={retryAuth}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-bold transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" /> Retry
            </button>
            <button
              type="button"
              onClick={logout}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-[#111827] text-xs font-semibold transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" /> Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/" replace />;
  }

  // If active user role is not allowed for this route group, redirect to their own home dashboard
  if (!allowedRoles.includes(role)) {
    if (role === "student") return <Navigate to="/student/dashboard" replace />;
    if (role === "faculty") return <Navigate to="/faculty/dashboard" replace />;
    if (role === "admin") return <Navigate to="/admin/dashboard" replace />;
  }

  return <>{children}</>;
};
