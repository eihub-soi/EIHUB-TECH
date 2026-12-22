import React from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import { mockEngine } from "../../services/mockEngine";
import { Avatar } from "./Avatar";
import {
  Bell,
  Boxes,
  ClipboardList,
  FileText,
  Globe,
  History,
  LayoutDashboard,
  LogOut,
  LucideIcon,
  PackageCheck,
  RotateCcw,
  Settings,
  ShieldCheck,
  ShoppingBag,
  User,
  Users,
} from "lucide-react";

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
}

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  badgeKey?: "unreadNotifs" | "pendingRequests" | "pendingReturns";
}

interface NavGroup {
  heading: string;
  items: NavItem[];
}

const NAV_BY_ROLE: Record<"student" | "faculty" | "admin", NavGroup[]> = {
  student: [
    {
      heading: "MAIN MENU",
      items: [{ to: "/student/dashboard", label: "Dashboard", icon: LayoutDashboard }],
    },
    {
      heading: "COMPONENTS",
      items: [
        { to: "/student/browse", label: "Browse Components", icon: Boxes },
        { to: "/student/cart", label: "Requirements Cart", icon: ShoppingBag },
      ],
    },
    {
      heading: "REQUESTS & RETURNS",
      items: [
        { to: "/student/requests", label: "My Requests", icon: ClipboardList },
        { to: "/student/return", label: "Return Portal", icon: RotateCcw },
        { to: "/student/history", label: "History", icon: History },
      ],
    },
    {
      heading: "NOTIFICATIONS",
      items: [{ to: "/student/notifications", label: "Notifications", icon: Bell, badgeKey: "unreadNotifs" }],
    },
    {
      heading: "ACCOUNT",
      items: [{ to: "/student/profile", label: "Profile", icon: User }],
    },
  ],
  faculty: [
    {
      heading: "MAIN MENU",
      items: [{ to: "/faculty/dashboard", label: "Dashboard", icon: LayoutDashboard }],
    },
    {
      heading: "INVENTORY",
      items: [
        { to: "/faculty/inventory", label: "Inventory Management", icon: Boxes },
        { to: "/faculty/purchases", label: "Stock Purchases", icon: ShoppingBag },
        { to: "/faculty/stock-entry-history", label: "History – Stock Entry", icon: History },
        { to: "/faculty/outstanding", label: "Outstanding Components", icon: PackageCheck },
      ],
    },
    {
      heading: "REQUEST MANAGEMENT",
      items: [
        { to: "/faculty/pending-requests", label: "Pending Requests", icon: ClipboardList, badgeKey: "pendingRequests" },
        { to: "/faculty/return-approvals", label: "Return Approvals", icon: RotateCcw, badgeKey: "pendingReturns" },
        { to: "/faculty/approval-history", label: "Approval History", icon: History },
      ],
    },
    {
      heading: "REPORTS",
      items: [{ to: "/faculty/reports", label: "Reports", icon: FileText }],
    },
    {
      heading: "SETTINGS",
      items: [{ to: "/faculty/settings", label: "Settings", icon: Settings }],
    },
    {
      heading: "ACCOUNT",
      items: [{ to: "/faculty/profile", label: "Profile", icon: User }],
    },
  ],
  admin: [
    {
      heading: "MAIN MENU",
      items: [{ to: "/admin/dashboard", label: "Admin Dashboard", icon: LayoutDashboard }],
    },
    {
      heading: "USER MANAGEMENT",
      items: [{ to: "/admin/users", label: "User Management", icon: Users }],
    },
    {
      heading: "INVENTORY MANAGEMENT",
      items: [
        { to: "/admin/inventory", label: "Inventory Management", icon: Boxes },
        { to: "/admin/purchases", label: "Stock Purchases", icon: ShoppingBag },
        { to: "/admin/stock-entry-history", label: "History – Stock Entry", icon: History },
        { to: "/admin/outstanding", label: "Outstanding Components", icon: PackageCheck },
      ],
    },
    {
      heading: "REQUEST MANAGEMENT",
      items: [
        { to: "/admin/pending-requests", label: "Pending Requests", icon: ClipboardList, badgeKey: "pendingRequests" },
        { to: "/admin/return-approvals", label: "Return Approvals", icon: RotateCcw, badgeKey: "pendingReturns" },
        { to: "/admin/approval-history", label: "Approval History", icon: History },
      ],
    },
    {
      heading: "REPORTS & ANALYTICS",
      items: [{ to: "/admin/reports", label: "Reports & Analytics", icon: FileText }],
    },
    {
      heading: "SYSTEM CONFIGURATION",
      items: [
        { to: "/admin/settings", label: "System Settings", icon: Settings },
        { to: "/admin/website", label: "Website & Branding", icon: Globe },
      ],
    },
    {
      heading: "ACCOUNT",
      items: [{ to: "/admin/profile", label: "Profile", icon: User }],
    },
  ],
};

const ROLE_DOT: Record<string, string> = {
  student: "bg-[#1D4ED8]",
  faculty: "bg-[#16A34A]",
  admin: "bg-[#B45309]",
};

export const Sidebar: React.FC<SidebarProps> = ({ isOpen, onClose }) => {
  const { user, role, logout } = useAuth();
  const navigate = useNavigate();

  const requests = mockEngine.getRequests();
  const pendingRequestsCount = requests.filter((r) => r.status === "pending").length;
  const pendingReturnsCount = requests.filter(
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
  const notifications = user ? mockEngine.getNotifications(user.id) : [];
  const unreadNotifsCount = notifications.filter((n) => !n.is_read).length;

  const activeRole = role === "faculty" || role === "admin" ? role : "student";
  const groups = NAV_BY_ROLE[activeRole];

  const badges = {
    unreadNotifs: unreadNotifsCount,
    pendingRequests: pendingRequestsCount,
    pendingReturns: pendingReturnsCount,
  };

  const getNavLinkClass = (isActive: boolean) =>
    `group relative flex items-center justify-between gap-2.5 px-3 py-2 rounded-lg text-[13px] font-medium transition-colors duration-150 ${
      isActive
        ? "bg-[#EFF6FF] text-[#1D4ED8] font-semibold"
        : "text-[#4B5565] hover:bg-[#F6F7F9] hover:text-[#111827]"
    }`;

  return (
    <aside
      aria-label="Primary navigation"
      className={`bg-white border-r border-[#111827]/8 flex flex-col justify-between min-h-[calc(100vh-57px)] shrink-0 transition-[width,transform,padding] duration-200 ease-snappy ${
        isOpen
          ? "fixed lg:static top-[57px] bottom-0 left-0 z-30 w-64 p-4 overflow-y-auto"
          : "w-0 overflow-hidden p-0 border-r-0 pointer-events-none lg:w-0"
      }`}
    >
      <div className="space-y-5">
        <div className="flex items-center gap-3 p-3 rounded-xl bg-[#F6F7F9] border border-[#111827]/8">
          <Avatar user={user} size="md" alt={user?.full_name} />
          <div className="min-w-0">
            <h3 className="text-xs font-semibold text-[#111827] truncate">
              {user?.full_name || "Portal User"}
            </h3>
            <p className="mt-0.5 flex items-center gap-1.5 text-[11px] font-medium text-[#4B5565] capitalize">
              <span className={`h-1.5 w-1.5 rounded-full ${ROLE_DOT[activeRole] || "bg-[#6B7280]"}`} aria-hidden="true" />
              {user?.role || activeRole} account
            </p>
          </div>
        </div>

        <nav className="space-y-3.5" onClick={onClose}>
          {groups.map((group, groupIndex) => (
            <div
              key={group.heading}
              className={groupIndex > 0 ? "pt-3 border-t border-[#111827]/8" : undefined}
            >
              <p className="px-3 mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#6B7280]">
                {group.heading}
              </p>
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const badgeCount = item.badgeKey ? badges[item.badgeKey] : 0;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      className={({ isActive }) => getNavLinkClass(isActive)}
                    >
                      {({ isActive }) => (
                        <>
                          <span className="flex items-center gap-2.5 min-w-0">
                            <Icon
                              className={`w-4 h-4 shrink-0 transition-colors duration-150 ${
                                isActive
                                  ? "text-[#1D4ED8]"
                                  : "text-[#6B7280] group-hover:text-[#111827]"
                              }`}
                              aria-hidden="true"
                            />
                            <span className="leading-snug">{item.label}</span>
                          </span>
                          {badgeCount > 0 && (
                            <span
                              className={`px-1.5 py-0.5 rounded-md text-[11px] font-mono font-semibold tabular-nums shrink-0 ${
                                item.badgeKey === "pendingRequests" || item.badgeKey === "pendingReturns"
                                  ? "bg-amber-100 text-[#B45309]"
                                  : "bg-[#EFF6FF] text-[#1D4ED8]"
                              }`}
                            >
                              {badgeCount}
                            </span>
                          )}
                        </>
                      )}
                    </NavLink>
                  );
                })}
              </div>
            </div>
          ))}

          {activeRole === "admin" && user?.is_platform_admin && (
            <div className="pt-3 border-t border-[#111827]/8">
              <p className="px-3 mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#6B7280]">
                PLATFORM
              </p>
              <NavLink
                to="/platform/dashboard"
                className={({ isActive }) => getNavLinkClass(isActive)}
              >
                {({ isActive }) => (
                  <span className="flex items-center gap-2.5 min-w-0">
                    <ShieldCheck
                      className={`w-4 h-4 shrink-0 transition-colors duration-150 ${
                        isActive
                          ? "text-[#1D4ED8]"
                          : "text-[#6B7280] group-hover:text-[#111827]"
                      }`}
                      aria-hidden="true"
                    />
                    <span className="leading-snug">Super Admin</span>
                  </span>
                )}
              </NavLink>
            </div>
          )}
        </nav>
      </div>

      <div className="pt-4 mt-4 border-t border-[#111827]/8">
        <button
          type="button"
          onClick={() => {
            logout();
            navigate("/");
          }}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium text-[#DC2626] hover:bg-red-50 transition-colors"
        >
          <LogOut className="w-4 h-4" aria-hidden="true" />
          <span>Sign Out</span>
        </button>
      </div>
    </aside>
  );
};
