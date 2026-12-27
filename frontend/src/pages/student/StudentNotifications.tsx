import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { mockEngine } from "../../services/mockEngine";
import { useD1SyncState } from "../../hooks/useD1SyncState";
import { PageErrorBanner } from "../../components/common/PageDataStatus";
import { useAuth } from "../../contexts/AuthContext";
import { formatTimestamp, parseUTCDate } from "../../utils/timestamp";
import { NotificationItem } from "../../types";
import { PaginationBar } from "../../components/common/PaginationBar";
import { usePagination } from "../../hooks/usePagination";
import {
  fetchNotificationPreferences,
  getActivePushSubscription,
  getPushSupportState,
  NotificationPreferences,
  resolveSafeNotificationRoute,
  subscribeToWebPush,
  unsubscribeFromWebPush,
  updateNotificationPreferences,
} from "../../utils/pushNotifications";
import { toast } from "sonner";
import {
  AlertTriangle,
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  Info,
  SlidersHorizontal,
  Smartphone,
} from "lucide-react";

export const StudentNotifications: React.FC = () => {
  const { user, role } = useAuth();
  const navigate = useNavigate();
  const [notifications, setNotifications] = useState<NotificationItem[]>(
    user ? mockEngine.getNotifications(user.id) : [],
  );
  const [filter, setFilter] = useState<"All" | "Unread">("All");
  const [isUpdating, setIsUpdating] = useState(false);

  const [prefs, setPrefs] = useState<NotificationPreferences>({
    pushEnabled: true,
    requestUpdates: true,
    returnUpdates: true,
    dueSoonReminders: true,
    overdueReminders: true,
    emailUpdates: true,
  });
  const [prefsLoading, setPrefsLoading] = useState(true);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const pushSupport = getPushSupportState();

  const { isLoading: isSyncLoading, error: syncError, retry: retrySync } = useD1SyncState(() => {
    if (!user) return;
    setNotifications(mockEngine.getNotifications(user.id));
  });

  useEffect(() => {
    if (!user) return;
    let active = true;
    setPrefsLoading(true);
    Promise.all([
      fetchNotificationPreferences().catch(() => null),
      getActivePushSubscription().catch(() => null),
    ]).then(([loadedPrefs, sub]) => {
      if (!active) return;
      if (loadedPrefs) setPrefs(loadedPrefs);
      setPushSubscribed(Boolean(sub));
      setPrefsLoading(false);
    });
    return () => {
      active = false;
    };
  }, [user?.id]);

  const sortedNotifs = [...notifications].sort(
    (a, b) => parseUTCDate(b.created_at).getTime() - parseUTCDate(a.created_at).getTime(),
  );

  const filteredNotifs = sortedNotifs.filter((n) => filter === "All" || !n.is_read);

  const {
    currentPage,
    totalPages,
    totalItems,
    pageSize,
    pageItems: pagedNotifs,
    goPrev,
    goNext,
  } = usePagination(filteredNotifs, [filter, user?.id]);

  const handleMarkAsRead = async (id: string) => {
    if (isUpdating) return;
    setIsUpdating(true);
    try {
      await mockEngine.markNotificationAsRead(id);
      if (user) setNotifications(mockEngine.getNotifications(user.id));
      toast.success("Notification marked as read");
    } catch (err: any) {
      toast.error(err?.message || "Failed to update notification in database");
    } finally {
      setIsUpdating(false);
    }
  };

  const handleMarkAllRead = async () => {
    if (isUpdating) return;
    setIsUpdating(true);
    try {
      await mockEngine.markAllNotificationsAsRead();
      if (user) setNotifications(mockEngine.getNotifications(user.id));
      toast.success("All notifications marked as read");
    } catch (err: any) {
      toast.error(err?.message || "Failed to mark all notifications as read");
    } finally {
      setIsUpdating(false);
    }
  };

  const handleTogglePushDevice = async () => {
    if (pushBusy) return;
    setPushBusy(true);
    try {
      if (pushSubscribed) {
        await unsubscribeFromWebPush();
        const next = await updateNotificationPreferences({ pushEnabled: false });
        setPrefs(next);
        setPushSubscribed(false);
        toast.success("Push notifications disabled on this device.");
      } else {
        const res = await subscribeToWebPush();
        if (res.subscribed) {
          const next = await updateNotificationPreferences({ pushEnabled: true });
          setPrefs(next);
          setPushSubscribed(true);
          toast.success("Push notifications enabled for this device.");
        } else {
          toast.warning(res.reason || "Could not enable push notifications.");
        }
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to update push notification settings.");
    } finally {
      setPushBusy(false);
    }
  };

  const handleTogglePref = async (key: keyof NotificationPreferences) => {
    const nextVal = !prefs[key];
    setPrefs((p) => ({ ...p, [key]: nextVal }));
    try {
      const saved = await updateNotificationPreferences({ [key]: nextVal });
      setPrefs(saved);
    } catch (err: any) {
      setPrefs((p) => ({ ...p, [key]: !nextVal }));
      toast.error(err?.message || "Failed to save preference.");
    }
  };

  const handleOpenNotification = async (n: NotificationItem) => {
    if (!n.is_read) {
      await mockEngine.markNotificationAsRead(n.id).catch(() => {});
    }
    const dest = resolveSafeNotificationRoute(n.link || n.link_url, role);
    navigate(dest);
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <PageErrorBanner error={syncError} onRetry={retrySync} isRetrying={isSyncLoading} />
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#111827] tracking-tight">
            Notifications
          </h1>
          <p className="text-xs text-gray-700 mt-0.5">
            Real-time request approvals, return confirmations, due-date reminders, and PWA push alerts
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1 bg-white p-1 rounded-2xl border border-[#E5E7EB]">
            <button
              type="button"
              onClick={() => setFilter("All")}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                filter === "All"
                  ? "bg-[#0B1F4A] text-white shadow-sm"
                  : "text-gray-700 hover:text-[#111827]"
              }`}
            >
              All ({notifications.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter("Unread")}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                filter === "Unread"
                  ? "bg-[#0B1F4A] text-white shadow-sm"
                  : "text-gray-700 hover:text-[#111827]"
              }`}
            >
              Unread ({notifications.filter((n) => !n.is_read).length})
            </button>
          </div>

          <button
            type="button"
            onClick={handleMarkAllRead}
            disabled={isUpdating || notifications.every((n) => n.is_read)}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-2xl bg-white hover:bg-[#E6F0FF] disabled:opacity-50 disabled:cursor-not-allowed text-[#111827] text-xs font-semibold border border-[#E5E7EB] transition-colors"
          >
            <Check className="w-4 h-4 text-emerald-900" /> Mark all as read
          </button>
        </div>
      </div>

      {/* Push & Notification Preferences Card */}
      <div className="p-5 bg-white rounded-2xl border border-[#111827]/10 shadow-card space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#111827]/8">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#EFF6FF] text-[#0B1F4A] flex items-center justify-center">
              <Smartphone className="w-4 h-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#111827]">
                Browser &amp; Mobile PWA Push Alerts
              </h2>
              <p className="text-xs text-[#6B7280]">
                Receive instant alerts even when the app is closed or running in the background
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleTogglePushDevice}
            disabled={pushBusy || pushSupport === "unsupported" || pushSupport === "permission-denied"}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition-colors disabled:opacity-50 ${
              pushSubscribed
                ? "bg-emerald-50 text-[#16A34A] border border-emerald-200 hover:bg-emerald-100"
                : "bg-[#0B1F4A] text-white hover:bg-[#163570]"
            }`}
          >
            {pushSubscribed ? (
              <>
                <Bell className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{pushBusy ? "Updating..." : "Push Enabled (Disable)"}</span>
              </>
            ) : (
              <>
                <BellOff className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{pushBusy ? "Enabling..." : "Enable Push Notifications"}</span>
              </>
            )}
          </button>
        </div>

        {pushSupport === "ios-install-required" && (
          <p className="text-xs text-[#B45309] bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            On iPhone/iPad (iOS 16.4+), tap <strong>Share → Add to Home Screen</strong> and open the installed PWA to enable push notifications.
          </p>
        )}
        {pushSupport === "permission-denied" && (
          <p className="text-xs text-[#DC2626] bg-red-50 border border-red-200 rounded-lg px-3 py-2">
            Notifications are blocked in your browser site settings. Re-enable permission there to receive push alerts.
          </p>
        )}
        {pushSupport === "unsupported" && (
          <p className="text-xs text-[#4B5565] bg-[#F6F7F9] border border-[#111827]/8 rounded-lg px-3 py-2">
            Web Push is not supported in this browser; in-app and email notifications remain active.
          </p>
        )}

        <div className="pt-1">
          <p className="text-xs font-semibold text-[#111827] flex items-center gap-1.5 mb-2.5">
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#1D4ED8]" aria-hidden="true" />
            Notification Preferences
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
            {[
              { key: "requestUpdates" as const, label: "Request Status Updates" },
              { key: "returnUpdates" as const, label: "Return & Inspection Updates" },
              { key: "dueSoonReminders" as const, label: "Due-Date Reminders (3d)" },
              { key: "overdueReminders" as const, label: "Overdue Component Alerts" },
              { key: "emailUpdates" as const, label: "Email Notifications" },
            ].map((item) => (
              <label
                key={item.key}
                className="flex items-center justify-between p-2.5 rounded-xl bg-[#F6F7F9] border border-[#111827]/8 cursor-pointer"
              >
                <span className="font-medium text-[#111827]">{item.label}</span>
                <input
                  type="checkbox"
                  disabled={prefsLoading}
                  checked={prefs[item.key]}
                  onChange={() => handleTogglePref(item.key)}
                  className="h-4 w-4 accent-[#0B1F4A] rounded"
                />
              </label>
            ))}
          </div>
        </div>
      </div>

      {/* Notifications List */}
      <div className="space-y-3">
        {filteredNotifs.length === 0 ? (
          <div className="p-12 text-center bg-white rounded-2xl border border-[#111827]/8 shadow-card space-y-2">
            <Bell className="w-9 h-9 text-[#6B7280] mx-auto" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-[#111827]">No Notifications</h3>
            <p className="text-xs text-[#4B5565]">You are all caught up.</p>
          </div>
        ) : (
          <>
          {pagedNotifs.map((n) => (
            <div
              key={n.id}
              onClick={() => handleOpenNotification(n)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  handleOpenNotification(n);
                }
              }}
              className={`p-4 rounded-xl border transition-colors flex items-start justify-between gap-4 cursor-pointer ${
                n.is_read
                  ? "bg-white border-[#111827]/8 opacity-75 hover:opacity-100"
                  : "bg-[#EFF6FF] border-blue-200 hover:border-[#1D4ED8]/50"
              }`}
            >
              <div className="flex items-start gap-3.5">
                <div className="mt-0.5">
                  {n.type === "success" && (
                    <div className="w-9 h-9 rounded-2xl bg-emerald-500/20 text-emerald-900 flex items-center justify-center border border-emerald-500/30">
                      <CheckCircle2 className="w-5 h-5" />
                    </div>
                  )}
                  {n.type === "warning" && (
                    <div className="w-9 h-9 rounded-2xl bg-amber-500/20 text-amber-900 flex items-center justify-center border border-amber-500/30">
                      <AlertTriangle className="w-5 h-5" />
                    </div>
                  )}
                  {n.type !== "success" && n.type !== "warning" && (
                    <div className="w-9 h-9 rounded-2xl bg-[#E6F0FF] text-blue-900 flex items-center justify-center border border-[#60A5FA]">
                      <Info className="w-5 h-5" />
                    </div>
                  )}
                </div>

                <div>
                  <h4 className="text-sm font-bold text-[#111827]">{n.title}</h4>
                  <p className="text-xs text-[#111827] mt-0.5 leading-relaxed">
                    {n.message}
                  </p>
                  <span className="text-[11px] text-[#6B7280] block mt-2 font-mono tabular-nums">
                    {formatTimestamp(n.created_at)}
                  </span>
                </div>
              </div>

              {!n.is_read && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleMarkAsRead(n.id);
                  }}
                  disabled={isUpdating}
                  className="px-3 py-1.5 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold text-xs border border-[#60A5FA] shrink-0 transition-colors"
                >
                  Mark as read
                </button>
              )}
            </div>
          ))}
          <div className="rounded-xl bg-white border border-[#111827]/8 shadow-card overflow-hidden">
            <PaginationBar
              currentPage={currentPage}
              totalPages={totalPages}
              totalItems={totalItems}
              pageSize={pageSize}
              onPrev={goPrev}
              onNext={goNext}
              itemLabel="notifications"
            />
          </div>
          </>
        )}
      </div>
    </div>
  );
};
