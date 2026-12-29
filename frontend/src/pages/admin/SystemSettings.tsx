import React, { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Shield, Database, Save, RefreshCw, AlertCircle, Settings, Building2, Calendar, GraduationCap, Layers, Ruler } from "lucide-react";
import { apiRequest } from "../../utils/api";
import { formatTimestamp } from "../../utils/timestamp";
import { useAuth } from "../../contexts/AuthContext";
import { AcademicSettingsPanels } from "../../components/common/AcademicSettingsPanels";
import { InventoryTaxonomyPanels } from "../../components/common/InventoryTaxonomyPanels";
import { useRealtimeSubscription } from "../../hooks/useRealtimeSubscription";

type SettingsTab = "system" | "departments" | "years" | "batches" | "categories" | "units";

export const SystemSettings: React.FC = () => {
  const { user } = useAuth();
  const roleLower = (user?.role || "").toLowerCase();
  const isAdmin = roleLower === "admin" || roleLower === "faculty";
  const [maxBorrowDays, setMaxBorrowDays] = useState(14);
  const [maxItemsPerStudent, setMaxItemsPerStudent] = useState(3);
  const [autoApproveConsumables, setAutoApproveConsumables] = useState(true);
  const [emailAlerts, setEmailAlerts] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<SettingsTab>("system");

  useRealtimeSubscription(["settings"], () => {
    if (activeTab === "system" && !isSaving) {
      void loadSettings(true);
    }
  });

  const loadSettings = useCallback(async (silent = false) => {
    if (!silent) {
      setIsLoading(true);
      setLoadError(null);
    }
    try {
      const data = await apiRequest("/api/system-settings");
      if (data) {
        setMaxBorrowDays(Number(data.max_borrow_days ?? 14));
        setMaxItemsPerStudent(Number(data.max_items_per_student ?? 3));
        setAutoApproveConsumables(Boolean(data.auto_approve_consumables ?? true));
        setEmailAlerts(Boolean(data.email_alerts ?? true));
        setUpdatedAt(data.updated_at || null);
      }
    } catch (err: any) {
      if (!silent) {
        setLoadError(err?.message || "Failed to load system settings from Cloudflare D1");
      }
    } finally {
      if (!silent) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    setIsSaving(true);
    try {
      const saved = await apiRequest("/api/system-settings", {
        method: "PUT",
        body: JSON.stringify({
          max_borrow_days: maxBorrowDays,
          max_items_per_student: maxItemsPerStudent,
          auto_approve_consumables: autoApproveConsumables,
          email_alerts: emailAlerts,
        }),
      });
      if (!saved) {
        throw new Error("Database did not confirm settings update.");
      }
      setMaxBorrowDays(Number(saved.max_borrow_days ?? maxBorrowDays));
      setMaxItemsPerStudent(Number(saved.max_items_per_student ?? maxItemsPerStudent));
      setAutoApproveConsumables(Boolean(saved.auto_approve_consumables ?? autoApproveConsumables));
      setEmailAlerts(Boolean(saved.email_alerts ?? emailAlerts));
      setUpdatedAt(saved.updated_at || new Date().toISOString());
      toast.success("System laboratory settings saved to database.");
    } catch (err: any) {
      toast.error(err?.message || "Failed to save system settings");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="w-full max-w-6xl space-y-5 min-w-0">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-[#111827] tracking-tight">
            {isAdmin ? "System Settings" : "Settings"}
          </h1>
          <p className="text-xs text-gray-700 mt-0.5">
            Configure institutional laboratory policies, departments, academic years, and batches
          </p>
        </div>

        {activeTab === "system" && (
          <button
            type="button"
            onClick={() => void loadSettings()}
            disabled={isLoading || isSaving}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-[#111827]/12 hover:bg-[#ECEFF3] text-xs font-medium text-[#111827] transition-colors disabled:opacity-50 self-start sm:self-auto shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} aria-hidden="true" />
            <span>{isLoading ? "Loading..." : "Reload Settings"}</span>
          </button>
        )}
      </div>

      {/* Responsive Tab Bar */}
      <div className="bg-white rounded-xl border border-[#E5E7EB] p-1.5 shadow-card">
        <div
          role="tablist"
          aria-label="Settings sections"
          className="flex items-center gap-1.5 overflow-x-auto no-scrollbar"
        >
          {(
            [
              { key: "system", label: "System Settings", icon: Settings },
              { key: "departments", label: "Department Management", icon: Building2 },
              { key: "years", label: "Academic Year Management", icon: Calendar },
              { key: "batches", label: "Batch Management", icon: GraduationCap },
              { key: "categories", label: "Category Management", icon: Layers },
              { key: "units", label: "Unit Management", icon: Ruler },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveTab(tab.key)}
                className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  isActive
                    ? "bg-[#0B1F4A] text-white shadow-sm"
                    : "text-[#4B5565] hover:bg-[#F6F7F9] hover:text-[#111827]"
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {activeTab === "system" && (
        <>
          {loadError && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-[#DC2626] flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                {loadError}
              </span>
              <button
                type="button"
                onClick={() => void loadSettings()}
                className="font-semibold underline hover:no-underline shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          <form onSubmit={handleSaveSettings} className="space-y-5">
        {/* Borrowing Policies */}
        <div className="p-6 rounded-2xl glass-card border border-[#E5E7EB] space-y-4">
          <h2 className="text-sm font-bold text-[#111827] flex items-center gap-2">
            <Shield className="w-4 h-4 text-blue-900" aria-hidden="true" /> Laboratory Borrowing
            Policies
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <div>
              <label htmlFor="max-borrow-days" className="block text-[#111827] font-semibold mb-1">
                Max Borrow Duration (Days)
              </label>
              <input
                id="max-borrow-days"
                type="number"
                min={1}
                max={365}
                disabled={isLoading || isSaving}
                value={maxBorrowDays}
                onChange={(e) =>
                  setMaxBorrowDays(Math.max(1, parseInt(e.target.value, 10) || 14))
                }
                className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-bold"
              />
            </div>

            <div>
              <label htmlFor="max-items-per-student" className="block text-[#111827] font-semibold mb-1">
                Max Items per Student Request
              </label>
              <input
                id="max-items-per-student"
                type="number"
                min={1}
                max={50}
                disabled={isLoading || isSaving}
                value={maxItemsPerStudent}
                onChange={(e) =>
                  setMaxItemsPerStudent(Math.max(1, parseInt(e.target.value, 10) || 3))
                }
                className="w-full px-3 py-2 rounded-xl glass-input text-[#111827] font-bold"
              />
            </div>
          </div>

          <div className="space-y-3 pt-2 text-xs">
            <label className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                disabled={isLoading || isSaving}
                checked={autoApproveConsumables}
                onChange={(e) => setAutoApproveConsumables(e.target.checked)}
                className="w-4 h-4 rounded text-blue-900 bg-white border-[#E5E7EB]"
              />
              <span className="text-[#111827]">
                Auto-approve passive consumables (e.g. Jumper Wires, Resistors)
              </span>
            </label>

            <label className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                disabled={isLoading || isSaving}
                checked={emailAlerts}
                onChange={(e) => setEmailAlerts(e.target.checked)}
                className="w-4 h-4 rounded text-blue-900 bg-white border-[#E5E7EB]"
              />
              <span className="text-[#111827]">
                Send email notification alerts on low stock levels
              </span>
            </label>
          </div>
        </div>

        {/* Database Connection Status */}
        <div className="p-4 sm:p-6 rounded-2xl bg-white border border-[#111827]/8 shadow-card space-y-4">
          <h2 className="text-sm font-bold text-[#111827] flex items-center gap-2">
            <Database className="w-4 h-4 text-emerald-900" aria-hidden="true" /> Database &amp; D1
            Status
          </h2>

          <div className="p-3.5 sm:p-4 rounded-xl bg-[#F6F7F9] border border-[#111827]/8 space-y-2 text-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
              <span className="text-[#4B5565]">Authoritative Persistence:</span>
              <span className="font-semibold text-[#16A34A]">
                Cloudflare D1 (Backend API Confirmed)
              </span>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
              <span className="text-[#4B5565]">Last Saved to D1:</span>
              <span className="font-mono font-semibold text-[#0B1F4A] tabular-nums">
                {updatedAt ? formatTimestamp(updatedAt) : "Default Policy"}
              </span>
            </div>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={isLoading || isSaving || !isAdmin}
            className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white font-semibold text-xs sm:text-sm transition-colors disabled:opacity-50"
          >
            <Save className="w-4 h-4" /> {isSaving ? "Saving..." : "Save System Settings"}
          </button>
        </div>
          </form>
        </>
      )}

      {/* Centralized Department, Academic Year & Batch Management (kept mounted to preserve search state) */}
      <div className={activeTab === "departments" || activeTab === "years" || activeTab === "batches" ? "" : "hidden"}>
        <AcademicSettingsPanels
          activeSection={activeTab === "departments" || activeTab === "years" || activeTab === "batches" ? activeTab : undefined}
        />
      </div>

      {/* Category & Unit of Measurement Management */}
      <div className={activeTab === "categories" || activeTab === "units" ? "" : "hidden"}>
        <InventoryTaxonomyPanels
          activeSection={activeTab === "categories" || activeTab === "units" ? activeTab : undefined}
        />
      </div>
    </div>
  );
};
