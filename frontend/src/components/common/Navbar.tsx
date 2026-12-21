import React, { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import { useTenant } from "../../contexts/TenantContext";
import { mockEngine } from "../../services/mockEngine";
import { Avatar } from "./Avatar";
import { useCurrentTime } from "../../hooks/useCurrentTime";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { formatTimestamp, formatTimeOnly, parseUTCDate } from "../../utils/timestamp";
import { resolveSafeNotificationRoute } from "../../utils/pushNotifications";
import {
  AlertTriangle,
  Bell,
  Briefcase,
  CheckCircle2,
  Clock,
  GraduationCap,
  Info,
  LogOut,
  Menu,
  Search,
  Shield,
} from "lucide-react";

interface NavbarProps {
  onOpenSearch: () => void;
  onToggleSidebar: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({ onOpenSearch, onToggleSidebar }) => {
  const { user, role, logout } = useAuth();
  const { tenant } = useTenant();
  const navigate = useNavigate();
  const [showNotifications, setShowNotifications] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [, setRefreshTick] = useState(0);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const notificationsRef = useRef<HTMLDivElement>(null);

  useEscapeKey(() => setShowNotifications(false), showNotifications);
  useEscapeKey(() => setShowProfileMenu(false), showProfileMenu);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (profileMenuRef.current && !profileMenuRef.current.contains(target)) {
        setShowProfileMenu(false);
      }
      if (notificationsRef.current && !notificationsRef.current.contains(target)) {
        setShowNotifications(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const rawNotifications = user ? mockEngine.getNotifications(user.id) : [];
  const notifications = [...rawNotifications].sort(
    (a, b) => parseUTCDate(b.created_at).getTime() - parseUTCDate(a.created_at).getTime()
  );
  const unreadCount = notifications.filter((n) => !n.is_read).length;
  const currentTime = useCurrentTime();

  const rawBrand = tenant?.brand_name || "EI HUB";
  const brandName = rawBrand.replace(/\bEI HUB TECH\b/gi, "EI HUB");
  const institutionName = "KGISL Institute of Technology";
  const logoSrc = tenant?.logo_url || "/logo.png";

  return (
    <header className="sticky top-0 z-40 w-full bg-white/95 backdrop-blur-sm border-b border-[#111827]/8 px-4 lg:px-6 py-2.5">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onToggleSidebar}
            className="p-2 rounded-lg bg-white border border-[#111827]/10 hover:bg-[#ECEFF3] text-[#111827] transition-colors flex items-center justify-center shrink-0"
            aria-label="Toggle navigation sidebar"
            title="Toggle menu"
          >
            <Menu className="w-4 h-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => {
              if (!user) {
                navigate("/");
              } else if (role === "student") {
                navigate("/student/dashboard");
              } else if (role === "faculty") {
                navigate("/faculty/dashboard");
              } else {
                navigate("/admin/dashboard");
              }
            }}
            className="flex items-center gap-2.5 text-left shrink-0 min-w-0"
          >
            <img
              src={logoSrc}
              alt={`${brandName} logo`}
              className="w-8 h-8 rounded-lg object-contain bg-white border border-[#111827]/8 p-0.5 shrink-0"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-base tracking-tight text-[#0B1F4A] truncate">
                  {brandName}
                </span>
                <span className="hidden sm:inline-block px-2 py-0.5 rounded-md text-[11px] font-medium bg-[#ECEFF3] text-[#4B5565] shrink-0">
                  School of Innovation
                </span>
              </div>
              <p className="text-[11px] text-[#6B7280] leading-none mt-0.5 hidden sm:block truncate">
                {institutionName}
              </p>
            </div>
          </button>
        </div>

        <button
          type="button"
          onClick={onOpenSearch}
          className="hidden md:flex items-center gap-2.5 px-3.5 py-2 rounded-lg bg-[#F6F7F9] border border-[#111827]/10 text-[#6B7280] hover:text-[#111827] hover:border-[#111827]/20 transition-colors text-xs w-64 lg:w-88"
        >
          <Search className="w-3.5 h-3.5 text-[#6B7280] shrink-0" aria-hidden="true" />
          <span className="flex-1 text-left truncate">Search components...</span>
          <kbd className="px-1.5 py-0.5 rounded bg-white text-[10px] font-mono text-[#4B5565] border border-[#111827]/10">
            Ctrl K
          </kbd>
        </button>

        <div className="flex items-center gap-2.5 shrink-0">
          <div className="hidden lg:flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#F6F7F9] border border-[#111827]/8 text-xs font-mono text-[#4B5565] tabular-nums">
            <Clock className="w-3.5 h-3.5 text-[#0B1F4A]" aria-hidden="true" />
            <span>{formatTimestamp(currentTime)}</span>
          </div>

          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#F6F7F9] border border-[#111827]/8 text-xs font-medium shrink-0">
            {role === "student" && (
              <span className="flex items-center gap-1.5 text-[#0B1F4A]">
                <GraduationCap className="w-3.5 h-3.5 text-[#1D4ED8]" aria-hidden="true" />
                <span className="hidden sm:inline">Student</span>
              </span>
            )}
            {role === "faculty" && (
              <span className="flex items-center gap-1.5 text-[#16A34A]">
                <Briefcase className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Faculty</span>
              </span>
            )}
            {role === "admin" && (
              <span className="flex items-center gap-1.5 text-[#B45309]">
                <Shield className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Admin</span>
              </span>
            )}
          </div>

          <div ref={notificationsRef} className="relative">
            <button
              type="button"
              onClick={() => setShowNotifications(!showNotifications)}
              aria-label={`Notifications (${unreadCount} unread)`}
              aria-expanded={showNotifications}
              className="relative p-2 rounded-lg bg-white border border-[#111827]/10 hover:bg-[#ECEFF3] text-[#111827] transition-colors"
            >
              <Bell className="w-4 h-4" aria-hidden="true" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#DC2626] text-white text-[10px] font-semibold font-mono tabular-nums flex items-center justify-center">
                  {unreadCount}
                </span>
              )}
            </button>

            {showNotifications && (
              <div className="absolute right-0 mt-2 w-80 sm:w-96 rounded-xl bg-white border border-[#111827]/10 shadow-elevated p-4 z-50">
                <div className="flex items-center justify-between pb-3 border-b border-[#111827]/8">
                  <h4 className="font-semibold text-sm text-[#111827] flex items-center gap-2">
                    <Bell className="w-4 h-4 text-[#1D4ED8]" aria-hidden="true" /> Notifications
                  </h4>
                  <div className="flex items-center gap-2">
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={async () => {
                          await mockEngine.markAllNotificationsAsRead();
                          setRefreshTick((t) => t + 1);
                        }}
                        className="text-[11px] font-semibold text-[#1D4ED8] hover:underline"
                      >
                        Mark all read
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setShowNotifications(false);
                        const prefix = role === "admin" ? "/admin" : role === "faculty" ? "/faculty" : "/student";
                        navigate(`${prefix}/notifications`);
                      }}
                      className="text-[11px] font-semibold text-[#4B5565] hover:text-[#111827]"
                    >
                      View all
                    </button>
                  </div>
                </div>
                <div className="mt-3 space-y-2 max-h-80 overflow-y-auto pr-1">
                  {notifications.length === 0 ? (
                    <p className="text-xs text-[#6B7280] text-center py-6">No notifications</p>
                  ) : (
                    notifications.map((n) => (
                      <button
                        type="button"
                        key={n.id}
                        onClick={async () => {
                          if (!n.is_read) {
                            await mockEngine.markNotificationAsRead(n.id);
                          }
                          setShowNotifications(false);
                          setRefreshTick((t) => t + 1);
                          const dest = resolveSafeNotificationRoute(n.link || n.link_url, role);
                          navigate(dest);
                        }}
                        className={`w-full text-left p-3 rounded-lg border text-xs transition-colors ${
                          n.is_read
                            ? "bg-white border-[#111827]/6 opacity-75"
                            : "bg-[#EFF6FF] border-blue-200 hover:border-[#1D4ED8]/40"
                        }`}
                      >
                        <div className="flex items-start gap-2.5">
                          {n.type === "success" && (
                            <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0 mt-0.5" aria-hidden="true" />
                          )}
                          {n.type === "warning" && (
                            <AlertTriangle className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" aria-hidden="true" />
                          )}
                          {n.type !== "success" && n.type !== "warning" && (
                            <Info className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" aria-hidden="true" />
                          )}
                          <div className="min-w-0">
                            <p className="font-semibold text-[#111827]">{n.title}</p>
                            <p className="text-[#4B5565] text-xs mt-0.5 leading-relaxed">{n.message}</p>
                            <span className="text-[11px] font-mono text-[#6B7280] block mt-1 tabular-nums">
                              {formatTimestamp(n.created_at)}
                            </span>
                          </div>
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          <div ref={profileMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setShowProfileMenu(!showProfileMenu)}
              aria-expanded={showProfileMenu}
              aria-label="User account menu"
              className="flex items-center gap-2 p-1 pr-2 rounded-lg bg-white border border-[#111827]/10 hover:bg-[#ECEFF3] transition-colors"
            >
              <Avatar user={user} size="sm" alt={user?.full_name} />
              <span className="text-xs font-medium text-[#111827] hidden lg:inline max-w-[140px] truncate">
                {user?.full_name}
              </span>
            </button>

            {showProfileMenu && (
              <div className="absolute right-0 mt-2 w-60 rounded-xl bg-white border border-[#111827]/10 shadow-elevated p-3 z-50">
                <div className="pb-2.5 border-b border-[#111827]/8 mb-2">
                  <p className="text-xs font-semibold text-[#111827] truncate">{user?.full_name}</p>
                  <p className="text-[11px] text-[#6B7280] truncate">{user?.email}</p>
                  <span className="mt-1.5 inline-block px-2 py-0.5 rounded-md text-[11px] font-medium capitalize bg-[#ECEFF3] text-[#111827]">
                    {user?.role} account
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    logout();
                    navigate("/");
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-[#DC2626] hover:bg-red-50 rounded-lg transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" aria-hidden="true" /> Sign Out
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};
