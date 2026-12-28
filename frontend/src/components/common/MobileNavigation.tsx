import React, { useEffect, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import { useCart } from "../../contexts/CartContext";
import { mockEngine } from "../../services/mockEngine";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { Avatar } from "./Avatar";
import {
  Bell,
  Boxes,
  ClipboardList,
  FileText,
  History,
  Home,
  LogOut,
  LucideIcon,
  Mail,
  MoreHorizontal,
  PackageCheck,
  RotateCcw,
  Search,
  Settings,
  ShoppingBag,
  Upload,
  User,
  Users,
  X,
} from "lucide-react";

interface MobileNavigationProps {
  onOpenSearch: () => void;
}

interface BottomTab {
  to: string;
  label: string;
  icon: LucideIcon;
  badgeCount?: number;
}

interface MoreMenuItem {
  to: string;
  label: string;
  description: string;
  icon: LucideIcon;
  badgeCount?: number;
}

export const MOBILE_ROUTE_HEADINGS: Array<[RegExp, string]> = [
  [/\/dashboard$/, "Dashboard"],
  [/\/browse$/, "Browse Components"],
  [/\/cart$/, "Requirements Cart"],
  [/\/requests$/, "My Requests"],
  [/\/return$/, "Return Portal"],
  [/\/history$/, "Request History"],
  [/\/pending-requests$/, "Pending Requests"],
  [/\/return-approvals$/, "Return Approvals"],
  [/\/approval-history$/, "Approval History"],
  [/\/inventory$/, "Inventory"],
  [/\/outstanding$/, "Outstanding"],
  [/\/purchases$/, "Stock Purchases"],
  [/\/stock-entry-history$/, "Stock Entries"],
  [/\/reports\/email$/, "Email Reports"],
  [/\/reports$/, "Reports"],
  [/\/users$/, "Users"],
  [/\/imports$/, "Data Imports"],
  [/\/settings$/, "Settings"],
  [/\/notifications$/, "Notifications"],
  [/\/profile$/, "Profile"],
];

export function getMobilePageTitle(pathname: string): string {
  const match = MOBILE_ROUTE_HEADINGS.find(([re]) => re.test(pathname));
  return match ? match[1] : "EI HUB";
}

export const MobileNavigation: React.FC<MobileNavigationProps> = ({ onOpenSearch }) => {
  const { user, role, logout } = useAuth();
  const { totalItems: cartCount } = useCart();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [moreOpen, setMoreOpen] = useState(false);
  const [, setSyncTick] = useState(0);

  useEffect(() => {
    return mockEngine.subscribe(() => setSyncTick((t) => t + 1));
  }, []);

  // Close More sheet on route change
  useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  useEscapeKey(() => setMoreOpen(false), moreOpen);

  // Prevent background page scroll while sheet is open on mobile
  useEffect(() => {
    if (!moreOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [moreOpen]);

  const activeRole = role === "faculty" || role === "admin" ? role : "student";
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
        r.status !== "rejected")
  ).length;
  const notifications = user ? mockEngine.getNotifications(user.id) : [];
  const unreadNotifsCount = notifications.filter((n) => !n.is_read).length;

  const studentTabs: BottomTab[] = [
    { to: "/student/dashboard", label: "Home", icon: Home },
    { to: "/student/browse", label: "Browse", icon: Boxes },
    { to: "/student/requests", label: "Requests", icon: ClipboardList },
    { to: "/student/notifications", label: "Alerts", icon: Bell, badgeCount: unreadNotifsCount },
    { to: "/student/profile", label: "Profile", icon: User },
  ];

  const facultyTabs: BottomTab[] = [
    { to: "/faculty/dashboard", label: "Home", icon: Home },
    { to: "/faculty/pending-requests", label: "Requests", icon: ClipboardList, badgeCount: pendingRequestsCount },
    { to: "/faculty/return-approvals", label: "Returns", icon: RotateCcw, badgeCount: pendingReturnsCount },
    { to: "/faculty/inventory", label: "Inventory", icon: Boxes },
  ];

  const adminTabs: BottomTab[] = [
    { to: "/admin/dashboard", label: "Home", icon: Home },
    { to: "/admin/users", label: "Users", icon: Users },
    { to: "/admin/pending-requests", label: "Requests", icon: ClipboardList, badgeCount: pendingRequestsCount },
    { to: "/admin/inventory", label: "Inventory", icon: Boxes },
  ];

  const tabs =
    activeRole === "student" ? studentTabs : activeRole === "faculty" ? facultyTabs : adminTabs;

  const studentMoreItems: MoreMenuItem[] = [
    {
      to: "/student/cart",
      label: "Requirements Cart",
      description: "Review selected components and submit request",
      icon: ShoppingBag,
      badgeCount: cartCount,
    },
    {
      to: "/student/return",
      label: "Return Portal",
      description: "Submit return requests for borrowed items",
      icon: RotateCcw,
    },
    {
      to: "/student/history",
      label: "Other Requests & History",
      description: "Completed, returned, and rejected requests",
      icon: History,
    },
  ];

  const staffMoreItems = (prefix: "/faculty" | "/admin"): MoreMenuItem[] => [
    ...(prefix === "/admin"
      ? [
          {
            to: `${prefix}/return-approvals`,
            label: "Return Approvals",
            description: "Inspect and approve student component returns",
            icon: RotateCcw,
            badgeCount: pendingReturnsCount,
          },
        ]
      : []),
    {
      to: `${prefix}/purchases`,
      label: "Stock Purchases",
      description: "Manage purchase orders and OCR bill imports",
      icon: ShoppingBag,
    },
    {
      to: `${prefix}/stock-entry-history`,
      label: "Stock Entry History",
      description: "Audit inventory restocks and adjustments",
      icon: History,
    },
    {
      to: `${prefix}/outstanding`,
      label: "Outstanding Components",
      description: "Track issued items and overdue returns",
      icon: PackageCheck,
    },
    {
      to: `${prefix}/approval-history`,
      label: "Approval History",
      description: "Past request and return decisions",
      icon: ClipboardList,
    },
    {
      to: `${prefix}/reports`,
      label: "Reports & Analytics",
      description: "Usage metrics, exports, and PDF summaries",
      icon: FileText,
    },
    ...(prefix === "/admin"
      ? [
          {
            to: `${prefix}/reports/email`,
            label: "Email Reports",
            description: "Send institutional reports via email",
            icon: Mail,
          },
        ]
      : []),
    {
      to: `${prefix}/imports`,
      label: "Data Imports",
      description: "Bulk import components and records",
      icon: Upload,
    },
    {
      to: `${prefix}/settings`,
      label: "System Settings",
      description: "Departments, categories, units, and academic years",
      icon: Settings,
    },
    {
      to: `${prefix}/notifications`,
      label: "Notifications",
      description: "Alerts and push notification preferences",
      icon: Bell,
      badgeCount: unreadNotifsCount,
    },
    {
      to: `${prefix}/profile`,
      label: "Profile",
      description: "Account credentials and role details",
      icon: User,
    },
  ];

  const moreItems =
    activeRole === "student"
      ? studentMoreItems
      : activeRole === "faculty"
        ? staffMoreItems("/faculty")
        : staffMoreItems("/admin");

  const isMoreRouteActive = moreItems.some((item) => pathname === item.to);
  const moreBadgeTotal =
    activeRole === "student"
      ? cartCount
      : activeRole === "admin"
        ? pendingReturnsCount + unreadNotifsCount
        : unreadNotifsCount;

  return (
    <>
      {/* Mobile More Sheet */}
      {moreOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex flex-col justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="More navigation options"
        >
          <div
            className="fixed inset-0 bg-[#111827]/45 transition-opacity"
            onClick={() => setMoreOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-10 bg-white rounded-t-2xl border-t border-[#111827]/10 shadow-dialog max-h-[82dvh] flex flex-col mobile-sheet-enter pb-[max(1rem,env(safe-area-inset-bottom))]">
            {/* Sheet handle + header */}
            <div className="px-4 pt-2.5 pb-3 border-b border-[#111827]/8 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <Avatar user={user} size="sm" alt={user?.full_name} />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[#111827] truncate">
                    {user?.full_name || "Portal User"}
                  </p>
                  <p className="text-xs text-[#6B7280] capitalize truncate">
                    {user?.role || activeRole} workspace
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                aria-label="Close menu"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-[#4B5565] hover:bg-[#ECEFF3] hover:text-[#111827] transition-colors"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            {/* Scrollable destination list */}
            <div className="overflow-y-auto px-3 py-3 space-y-1.5 overscroll-contain">
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  onOpenSearch();
                }}
                className="w-full flex items-center gap-3 px-3 py-2.5 min-h-[48px] rounded-xl bg-[#F6F7F9] border border-[#111827]/8 text-left hover:bg-[#ECEFF3] transition-colors"
              >
                <span className="w-9 h-9 rounded-lg bg-white border border-[#111827]/8 flex items-center justify-center text-[#1D4ED8] shrink-0">
                  <Search className="w-4 h-4" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-[#111827]">Quick Search</p>
                  <p className="text-xs text-[#6B7280] truncate">Find components or jump to any page</p>
                </div>
              </button>

              {moreItems.map((item) => {
                const Icon = item.icon;
                const isActive = pathname === item.to;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    onClick={() => setMoreOpen(false)}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 min-h-[48px] rounded-xl border text-left transition-colors ${
                      isActive
                        ? "bg-[#EFF6FF] border-blue-200 text-[#1D4ED8]"
                        : "bg-white border-transparent hover:bg-[#F6F7F9] text-[#111827]"
                    }`}
                  >
                    <span
                      className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                        isActive
                          ? "bg-white text-[#1D4ED8] border border-blue-200"
                          : "bg-[#F6F7F9] text-[#4B5565] border border-[#111827]/6"
                      }`}
                    >
                      <Icon className="w-4 h-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className={`text-sm font-medium truncate ${isActive ? "text-[#1D4ED8]" : "text-[#111827]"}`}>
                        {item.label}
                      </p>
                      <p className="text-xs text-[#6B7280] truncate">{item.description}</p>
                    </div>
                    {typeof item.badgeCount === "number" && item.badgeCount > 0 && (
                      <span className="px-2 py-0.5 rounded-md bg-[#0B1F4A] text-white text-xs font-mono font-semibold tabular-nums shrink-0">
                        {item.badgeCount}
                      </span>
                    )}
                  </NavLink>
                );
              })}

              <div className="pt-2 mt-2 border-t border-[#111827]/8">
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    logout();
                    navigate("/");
                  }}
                  className="w-full flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-xl text-sm font-medium text-[#DC2626] hover:bg-red-50 transition-colors"
                >
                  <span className="w-9 h-9 rounded-lg bg-red-50 flex items-center justify-center text-[#DC2626] shrink-0">
                    <LogOut className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <span>Sign Out</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Fixed Bottom Navigation Bar */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden no-print fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-[#111827]/10 pb-[max(0.375rem,env(safe-area-inset-bottom))] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
      >
        <div
          className={`grid ${
            tabs.length === 5 ? "grid-cols-6" : "grid-cols-5"
          } items-stretch max-w-lg mx-auto`}
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <NavLink
                key={tab.to}
                to={tab.to}
                className={({ isActive }) =>
                  `relative flex flex-col items-center justify-center gap-1 py-1.5 px-1 min-h-[52px] text-[10px] font-medium transition-colors ${
                    isActive
                      ? "text-[#1D4ED8] font-semibold"
                      : "text-[#6B7280] hover:text-[#111827]"
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    {isActive && (
                      <span
                        className="absolute top-0 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[#1D4ED8]"
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative inline-flex items-center justify-center">
                      <Icon className="w-[18px] h-[18px]" strokeWidth={isActive ? 2 : 1.75} aria-hidden="true" />
                      {typeof tab.badgeCount === "number" && tab.badgeCount > 0 && (
                        <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-[16px] px-1 rounded-full bg-[#DC2626] text-white text-[9px] font-mono font-semibold tabular-nums flex items-center justify-center leading-none">
                          {tab.badgeCount > 99 ? "99+" : tab.badgeCount}
                        </span>
                      )}
                    </span>
                    <span className="truncate max-w-full leading-none">{tab.label}</span>
                  </>
                )}
              </NavLink>
            );
          })}

          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            aria-expanded={moreOpen}
            aria-label="More navigation options"
            className={`relative flex flex-col items-center justify-center gap-1 py-1.5 px-1 min-h-[52px] text-[10px] font-medium transition-colors ${
              moreOpen || isMoreRouteActive
                ? "text-[#1D4ED8] font-semibold"
                : "text-[#6B7280] hover:text-[#111827]"
            }`}
          >
            {(moreOpen || isMoreRouteActive) && (
              <span
                className="absolute top-0 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[#1D4ED8]"
                aria-hidden="true"
              />
            )}
            <span className="relative inline-flex items-center justify-center">
              <MoreHorizontal className="w-[18px] h-[18px]" strokeWidth={1.75} aria-hidden="true" />
              {moreBadgeTotal > 0 && (
                <span className="absolute -top-1.5 -right-2 min-w-[16px] h-[16px] px-1 rounded-full bg-[#0B1F4A] text-white text-[9px] font-mono font-semibold tabular-nums flex items-center justify-center leading-none">
                  {moreBadgeTotal > 99 ? "99+" : moreBadgeTotal}
                </span>
              )}
            </span>
            <span className="leading-none">More</span>
          </button>
        </div>
      </nav>
    </>
  );
};
