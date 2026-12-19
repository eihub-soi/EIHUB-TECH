import React, { useState } from "react";
import { mockEngine } from "../../services/mockEngine";
import { useAuth } from "../../contexts/AuthContext";
import { formatTimestamp, parseUTCDate } from "../../utils/timestamp";
import { NotificationItem } from "../../types";
import { toast } from "sonner";
import {
  Bell,
  CheckCircle2,
  AlertTriangle,
  Info,
  Check,
  Search,
  Filter,
} from "lucide-react";

export const StudentNotifications: React.FC = () => {
  const { user } = useAuth();
  const [notifications, setNotifications] = useState<NotificationItem[]>(
    user ? mockEngine.getNotifications(user.id) : [],
  );

  React.useEffect(() => {
    if (!user) return;
    setNotifications(mockEngine.getNotifications(user.id));
    mockEngine.syncWithD1(true);
    const unsub = mockEngine.subscribe(() => {
      setNotifications(mockEngine.getNotifications(user.id));
    });
    return unsub;
  }, [user?.id]);
  const [filter, setFilter] = useState<"All" | "Unread">("All");
  const [isUpdating, setIsUpdating] = useState(false);

  const sortedNotifs = [...notifications].sort((a, b) => {
    return (
      parseUTCDate(b.created_at).getTime() -
      parseUTCDate(a.created_at).getTime()
    );
  });

  const filteredNotifs = sortedNotifs.filter(
    (n) => filter === "All" || !n.is_read,
  );

  const handleMarkAsRead = async (id: string) => {
    if (isUpdating) return;
    setIsUpdating(true);
    try {
      await mockEngine.markNotificationAsRead(id);
      if (user) {
        setNotifications(mockEngine.getNotifications(user.id));
      }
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
      if (user) {
        setNotifications(mockEngine.getNotifications(user.id));
      }
      toast.success("All notifications marked as read");
    } catch (err: any) {
      toast.error(err?.message || "Failed to mark all notifications as read");
    } finally {
      setIsUpdating(false);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#111827] tracking-tight">
            Notifications
          </h1>
          <p className="text-xs text-gray-700 mt-0.5">
            Stay updated on your request approvals, return confirmations, and
            lab alerts
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1 bg-white p-1 rounded-2xl border border-[#E5E7EB]">
            <button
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
            onClick={handleMarkAllRead}
            disabled={isUpdating}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-2xl bg-white hover:bg-[#E6F0FF] disabled:opacity-50 disabled:cursor-not-allowed text-[#111827] hover:text-[#111827] text-xs font-semibold border border-[#E5E7EB] transition-colors"
          >
            <Check className="w-4 h-4 text-emerald-900" /> Mark all as read
          </button>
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
          filteredNotifs.map((n) => (
            <div
              key={n.id}
              className={`p-4 rounded-xl border transition-colors flex items-start justify-between gap-4 ${
                n.is_read
                  ? "bg-white border-[#111827]/8 opacity-75"
                  : "bg-[#EFF6FF] border-blue-200"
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
                  {n.type === "info" && (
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
                  onClick={() => handleMarkAsRead(n.id)}
                  disabled={isUpdating}
                  className="px-3 py-1.5 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold text-xs border border-[#60A5FA] shrink-0 transition-colors"
                >
                  Mark as read
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
