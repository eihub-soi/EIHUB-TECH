import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Archive,
  Building2,
  CheckCircle2,
  Database,
  Eye,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Shield,
  Trash2,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { apiRequest } from "../../utils/api";
import { useEscapeKey } from "../../hooks/useEscapeKey";

interface TenantRow {
  id: string;
  slug: string;
  name: string;
  status: string;
  plan_id: string;
  brand_name?: string;
  template_key?: string;
  primary_color?: string;
  primary_hostname?: string;
  user_count?: number;
  component_count?: number;
  support_notes?: string;
  created_at: string;
}

interface PlatformOverview {
  tenants: { total: number; active: number; suspended: number; archived: number; provisioning: number };
  totals: { users: number; components: number; requests: number; pending_or_failed_jobs: number; audit_events: number };
  health: {
    status: string;
    zero_billing_mode: boolean;
    d1_daily_write_ceiling: number;
    signed_api_daily_ceiling: number;
    brevo_daily_email_ceiling: number;
  };
}

export const PlatformDashboard: React.FC = () => {
  const [tab, setTab] = useState<"overview" | "tenants" | "audit" | "jobs" | "settings">("overview");
  const [overview, setOverview] = useState<PlatformOverview | null>(null);
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [searchQ, setSearchQ] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [jobsData, setJobsData] = useState<{ account_deletion_jobs: any[]; failed_emails: any[] }>({
    account_deletion_jobs: [],
    failed_emails: [],
  });
  const [platformSettings, setPlatformSettings] = useState<Record<string, any>>({});
  const [selectedTenant, setSelectedTenant] = useState<any | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<TenantRow | null>(null);

  useEscapeKey(() => setShowCreateModal(false), showCreateModal);
  useEscapeKey(() => setSelectedTenant(null), !!selectedTenant);
  useEscapeKey(() => setDeleteTarget(null), !!deleteTarget);
  const [confirmSlug, setConfirmSlug] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [newTenant, setNewTenant] = useState({
    slug: "",
    name: "",
    brand_name: "",
    primary_color: "#0B1F4A",
    template_key: "academic_lab",
    allowed_email_domains: "",
    admin_email: "",
    admin_name: "",
    support_notes: "",
  });

  const loadOverview = useCallback(async () => {
    try {
      const data = await apiRequest("/api/platform/overview");
      setOverview(data);
    } catch (e: any) {
      toast.error(e?.message || "Failed to load platform overview");
    }
  }, []);

  const loadTenants = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (searchQ.trim()) params.set("q", searchQ.trim());
      if (statusFilter) params.set("status", statusFilter);
      const data = await apiRequest(`/api/platform/tenants?${params.toString()}`);
      setTenants(data.items || []);
    } catch (e: any) {
      toast.error(e?.message || "Failed to load tenants");
    }
  }, [searchQ, statusFilter]);

  const loadTabExtras = useCallback(async () => {
    if (tab === "audit") {
      const data = await apiRequest("/api/platform/audit-logs?limit=100");
      setAuditLogs(data.items || []);
    } else if (tab === "jobs") {
      const data = await apiRequest("/api/platform/jobs");
      setJobsData(data);
    } else if (tab === "settings") {
      const data = await apiRequest("/api/platform/settings");
      setPlatformSettings(data.settings || {});
    }
  }, [tab]);

  useEffect(() => {
    setLoading(true);
    Promise.all([loadOverview(), loadTenants()]).finally(() => setLoading(false));
  }, [loadOverview, loadTenants]);

  useEffect(() => {
    loadTabExtras().catch((err: any) => {
      toast.error(err?.message || "Failed to load platform details");
    });
  }, [loadTabExtras]);

  const handleCreateTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await apiRequest("/api/platform/tenants", {
        method: "POST",
        body: JSON.stringify({
          slug: newTenant.slug.trim().toLowerCase(),
          name: newTenant.name.trim(),
          brand_name: newTenant.brand_name.trim() || undefined,
          primary_color: newTenant.primary_color,
          template_key: newTenant.template_key,
          allowed_email_domains: newTenant.allowed_email_domains
            .split(",")
            .map((d) => d.trim().toLowerCase())
            .filter(Boolean),
          admin_email: newTenant.admin_email.trim().toLowerCase() || undefined,
          admin_name: newTenant.admin_name.trim() || undefined,
          support_notes: newTenant.support_notes,
        }),
      });
      toast.success("Tenant created and provisioned.");
      setShowCreateModal(false);
      setNewTenant({
        slug: "",
        name: "",
        brand_name: "",
        primary_color: "#0B1F4A",
        template_key: "academic_lab",
        allowed_email_domains: "",
        admin_email: "",
        admin_name: "",
        support_notes: "",
      });
      loadOverview();
      loadTenants();
    } catch (err: any) {
      toast.error(err?.message || "Failed to create tenant");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleLifecycleAction = async (tenantId: string, action: "activate" | "suspend" | "reactivate" | "archive" | "restore") => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await apiRequest(`/api/platform/tenants/${tenantId}/${action}`, { method: "POST" });
      toast.success(`Tenant ${action} completed.`);
      loadOverview();
      loadTenants();
      if (selectedTenant?.tenant?.id === tenantId) {
        const det = await apiRequest(`/api/platform/tenants/${tenantId}`);
        setSelectedTenant(det);
      }
    } catch (err: any) {
      toast.error(err?.message || `Failed to ${action} tenant`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePermanentDelete = async () => {
    if (!deleteTarget || isSubmitting) return;
    setIsSubmitting(true);
    try {
      await apiRequest(`/api/platform/tenants/${deleteTarget.id}?confirm_slug=${encodeURIComponent(confirmSlug)}`, {
        method: "DELETE",
      });
      toast.success("Tenant permanently deleted.");
      setDeleteTarget(null);
      setConfirmSlug("");
      loadOverview();
      loadTenants();
    } catch (err: any) {
      toast.error(err?.message || "Failed to delete tenant");
    } finally {
      setIsSubmitting(false);
    }
  };

  const openTenantDetail = async (tenantId: string) => {
    try {
      const det = await apiRequest(`/api/platform/tenants/${tenantId}`);
      setSelectedTenant(det);
    } catch (err: any) {
      toast.error(err?.message || "Failed to load tenant details");
    }
  };

  const saveSupportNotes = async () => {
    if (!selectedTenant?.tenant?.id || isSubmitting) return;
    setIsSubmitting(true);
    try {
      await apiRequest(`/api/platform/tenants/${selectedTenant.tenant.id}`, {
        method: "PATCH",
        body: JSON.stringify({ support_notes: selectedTenant.tenant.support_notes || "" }),
      });
      toast.success("Support notes saved.");
      loadTenants();
    } catch (err: any) {
      toast.error(err?.message || "Failed to save support notes");
    } finally {
      setIsSubmitting(false);
    }
  };

  const savePlatformSettings = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await apiRequest("/api/platform/settings", {
        method: "PUT",
        body: JSON.stringify({ settings: platformSettings }),
      });
      toast.success("Platform settings updated.");
    } catch (err: any) {
      toast.error(err?.message || "Failed to update settings");
    } finally {
      setIsSubmitting(false);
    }
  };

  const statusBadge = (status: string) => {
    const map: Record<string, string> = {
      active: "bg-emerald-50 text-emerald-700 border-emerald-200",
      suspended: "bg-amber-50 text-amber-700 border-amber-200",
      archived: "bg-slate-100 text-slate-700 border-slate-300",
      provisioning: "bg-blue-50 text-blue-700 border-blue-200",
    };
    return map[status] || "bg-gray-100 text-gray-700 border-gray-200";
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-white p-6 rounded-2xl border border-[#E5E7EB] shadow-sm">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-indigo-600">
            <Shield className="w-4 h-4" /> Central Super Admin Control Plane
          </div>
          <h1 className="text-2xl font-bold text-[#111827] mt-1">EI HUB Multi-Tenant Platform</h1>
          <p className="text-sm text-[#6B7280] mt-0.5">
            Manage independent customer websites, lifecycle states, quotas, security events, and zero-billing health.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              loadOverview();
              loadTenants();
            }}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-[#E5E7EB] text-xs font-semibold text-[#374151] hover:bg-[#F9FAFB]"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
          <button
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#0B1F4A] text-white text-xs font-semibold hover:bg-[#132E6B]"
          >
            <Plus className="w-4 h-4" /> New Tenant
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2">
        {[
          { id: "overview", label: "Overview", icon: Activity },
          { id: "tenants", label: "Tenants", icon: Building2 },
          { id: "audit", label: "Audit & Security", icon: Shield },
          { id: "jobs", label: "Jobs & Health", icon: AlertTriangle },
          { id: "settings", label: "Platform Settings", icon: Settings },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setTab(item.id as any)}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                active
                  ? "bg-[#0B1F4A] text-white border-[#0B1F4A]"
                  : "bg-white text-[#4B5563] border-[#E5E7EB] hover:bg-[#F9FAFB]"
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {item.label}
            </button>
          );
        })}
      </div>

      {/* Overview Tab */}
      {tab === "overview" && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white p-5 rounded-2xl border border-[#E5E7EB]">
              <p className="text-xs font-semibold text-[#6B7280]">Total Tenants</p>
              <p className="text-3xl font-bold text-[#111827] mt-1">{overview?.tenants.total ?? (loading ? "…" : 0)}</p>
              <p className="text-xs text-emerald-600 mt-1">{overview?.tenants.active ?? 0} active</p>
            </div>
            <div className="bg-white p-5 rounded-2xl border border-[#E5E7EB]">
              <p className="text-xs font-semibold text-[#6B7280]">Suspended / Archived</p>
              <p className="text-3xl font-bold text-[#111827] mt-1">
                {(overview?.tenants.suspended ?? 0) + (overview?.tenants.archived ?? 0)}
              </p>
              <p className="text-xs text-[#6B7280] mt-1">
                {overview?.tenants.suspended ?? 0} suspended · {overview?.tenants.archived ?? 0} archived
              </p>
            </div>
            <div className="bg-white p-5 rounded-2xl border border-[#E5E7EB]">
              <p className="text-xs font-semibold text-[#6B7280]">Platform Users & Inventory</p>
              <p className="text-3xl font-bold text-[#111827] mt-1">{overview?.totals.users ?? 0}</p>
              <p className="text-xs text-[#6B7280] mt-1">
                {overview?.totals.components ?? 0} components · {overview?.totals.requests ?? 0} requests
              </p>
            </div>
            <div className="bg-white p-5 rounded-2xl border border-[#E5E7EB]">
              <p className="text-xs font-semibold text-[#6B7280]">Zero-Billing Status</p>
              <p className="text-xl font-bold text-emerald-700 mt-2 flex items-center gap-1.5">
                <CheckCircle2 className="w-5 h-5" /> ₹0 Active
              </p>
              <p className="text-xs text-[#6B7280] mt-1">
                Ceiling: {overview?.health.signed_api_daily_ceiling?.toLocaleString() || "20,000"} req/day
              </p>
            </div>
          </div>

          <div className="bg-white p-6 rounded-2xl border border-[#E5E7EB]">
            <h2 className="text-sm font-bold text-[#111827] flex items-center gap-2">
              <Database className="w-4 h-4 text-indigo-600" /> Free-Tier Guardrails
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4 text-xs">
              <div className="p-4 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB]">
                <p className="font-bold text-[#111827]">Cloudflare D1 Free</p>
                <p className="text-[#6B7280] mt-1">100,000 rows written/day · 5M reads/day · 5 GB storage</p>
              </div>
              <div className="p-4 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB]">
                <p className="font-bold text-[#111827]">Brevo Free Email</p>
                <p className="text-[#6B7280] mt-1">300 transactional emails/day shared across platform</p>
              </div>
              <div className="p-4 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB]">
                <p className="font-bold text-[#111827]">Vercel Hobby + Render Free</p>
                <p className="text-[#6B7280] mt-1">4.5 MB Edge body limit · 15-min Render inactivity sleep</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tenants Tab */}
      {tab === "tenants" && (
        <div className="bg-white rounded-2xl border border-[#E5E7EB] overflow-hidden">
          <div className="p-4 border-b border-[#E5E7EB] flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#9CA3AF] absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="Search tenants by name, slug, or ID..."
                className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-[#E5E7EB]"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-2 text-xs rounded-xl border border-[#E5E7EB] bg-white"
            >
              <option value="">All Statuses</option>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
              <option value="archived">Archived</option>
            </select>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F9FAFB] text-[#6B7280] border-b border-[#E5E7EB]">
                <tr>
                  <th className="py-3 px-4 font-semibold">Tenant</th>
                  <th className="py-3 px-4 font-semibold">Domain</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold">Users / Items</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB]">
                {tenants.map((t) => (
                  <tr key={t.id} className="hover:bg-[#F9FAFB]">
                    <td className="py-3 px-4">
                      <div className="font-bold text-[#111827]">{t.name}</div>
                      <div className="text-[11px] text-[#6B7280]">
                        {t.id} · slug: <span className="font-mono">{t.slug}</span>
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono text-[11px] text-[#374151]">{t.primary_hostname || "—"}</td>
                    <td className="py-3 px-4">
                      <span className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border capitalize ${statusBadge(t.status)}`}>
                        {t.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-[#374151]">
                      <span className="inline-flex items-center gap-1">
                        <Users className="w-3.5 h-3.5 text-[#6B7280]" /> {t.user_count ?? 0}
                      </span>
                      {" · "}
                      {t.component_count ?? 0} items
                    </td>
                    <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                      <button
                        onClick={() => openTenantDetail(t.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#E5E7EB] hover:bg-white font-semibold"
                        title="Inspect tenant"
                      >
                        <Eye className="w-3.5 h-3.5" /> View
                      </button>
                      {t.status === "active" && t.id !== "tenant_kgisl_eihub" && (
                        <button
                          disabled={isSubmitting}
                          onClick={() => handleLifecycleAction(t.id, "suspend")}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-200 bg-amber-50 text-amber-700 font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <PauseCircle className="w-3.5 h-3.5" /> Suspend
                        </button>
                      )}
                      {t.status === "suspended" && (
                        <button
                          disabled={isSubmitting}
                          onClick={() => handleLifecycleAction(t.id, "reactivate")}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <PlayCircle className="w-3.5 h-3.5" /> Reactivate
                        </button>
                      )}
                      {t.status !== "archived" && t.id !== "tenant_kgisl_eihub" && (
                        <button
                          disabled={isSubmitting}
                          onClick={() => handleLifecycleAction(t.id, "archive")}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 text-slate-700 font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <Archive className="w-3.5 h-3.5" /> Archive
                        </button>
                      )}
                      {t.status === "archived" && (
                        <>
                          <button
                            disabled={isSubmitting}
                            onClick={() => handleLifecycleAction(t.id, "restore")}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <RotateCcw className="w-3.5 h-3.5" /> Restore
                          </button>
                          <button
                            onClick={() => {
                              setDeleteTarget(t);
                              setConfirmSlug("");
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-red-200 bg-red-50 text-red-700 font-semibold"
                          >
                            <Trash2 className="w-3.5 h-3.5" /> Delete
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {tenants.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-[#6B7280]">
                      No tenants match the current filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Audit & Security Tab */}
      {tab === "audit" && (
        <div className="bg-white rounded-2xl border border-[#E5E7EB] p-5">
          <h2 className="text-sm font-bold text-[#111827] mb-3">Platform Audit & Security Events</h2>
          <div className="space-y-2 max-h-[500px] overflow-y-auto">
            {auditLogs.map((log) => (
              <div key={log.id} className="p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] text-xs flex justify-between gap-4">
                <div>
                  <span className="font-bold text-[#111827]">{log.action}</span>
                  {log.target_tenant_id && <span className="ml-2 font-mono text-indigo-700">{log.target_tenant_id}</span>}
                  <div className="text-[#6B7280] mt-0.5 font-mono text-[11px]">{log.metadata_json}</div>
                </div>
                <div className="text-right text-[11px] text-[#6B7280] whitespace-nowrap">
                  <div>{log.actor_uid}</div>
                  <div>{log.created_at}</div>
                </div>
              </div>
            ))}
            {auditLogs.length === 0 && <p className="text-xs text-[#6B7280]">No platform audit events recorded yet.</p>}
          </div>
        </div>
      )}

      {/* Jobs & Health Tab */}
      {tab === "jobs" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white rounded-2xl border border-[#E5E7EB] p-5">
            <h2 className="text-sm font-bold text-[#111827] mb-3">Account Deletion Jobs</h2>
            <div className="space-y-2 text-xs">
              {jobsData.account_deletion_jobs.map((j) => (
                <div key={j.op_id} className="p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB]">
                  <div className="flex justify-between font-semibold">
                    <span>{j.tenant_id} · {j.profile_id}</span>
                    <span className="uppercase">{j.status}</span>
                  </div>
                  <div className="text-[#6B7280] mt-0.5">Attempts: {j.attempts} · {j.last_error_category || "none"}</div>
                </div>
              ))}
              {jobsData.account_deletion_jobs.length === 0 && <p className="text-[#6B7280]">No deletion jobs.</p>}
            </div>
          </div>
          <div className="bg-white rounded-2xl border border-[#E5E7EB] p-5">
            <h2 className="text-sm font-bold text-[#111827] mb-3">Failed Email Logs</h2>
            <div className="space-y-2 text-xs">
              {jobsData.failed_emails.map((em) => (
                <div key={em.id} className="p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB]">
                  <div className="font-semibold">{em.recipient_email} ({em.tenant_id})</div>
                  <div className="text-[#6B7280]">{em.subject} — {em.error_detail || em.status}</div>
                </div>
              ))}
              {jobsData.failed_emails.length === 0 && <p className="text-[#6B7280]">No failed email deliveries.</p>}
            </div>
          </div>
        </div>
      )}

      {/* Platform Settings Tab */}
      {tab === "settings" && (
        <div className="bg-white rounded-2xl border border-[#E5E7EB] p-6 space-y-4">
          <h2 className="text-sm font-bold text-[#111827]">Platform Configuration</h2>
          <pre className="p-4 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB] text-xs overflow-x-auto">
            {JSON.stringify(platformSettings, null, 2)}
          </pre>
          <button
            onClick={savePlatformSettings}
            disabled={isSubmitting}
            className="px-4 py-2 rounded-xl bg-[#0B1F4A] text-white text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? "Saving..." : "Save Platform Settings"}
          </button>
        </div>
      )}

      {/* Create Tenant Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form onSubmit={handleCreateTenant} className="bg-white rounded-2xl max-w-lg w-full p-6 space-y-3 shadow-xl">
            <h3 className="text-lg font-bold text-[#111827]">Provision New Tenant Website</h3>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="font-semibold block mb-1">Slug *</label>
                <input
                  required
                  value={newTenant.slug}
                  onChange={(e) => setNewTenant({ ...newTenant, slug: e.target.value })}
                  placeholder="acme-lab"
                  className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
                />
              </div>
              <div>
                <label className="font-semibold block mb-1">Organization Name *</label>
                <input
                  required
                  value={newTenant.name}
                  onChange={(e) => setNewTenant({ ...newTenant, name: e.target.value })}
                  placeholder="Acme Robotics Lab"
                  className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
                />
              </div>
              <div>
                <label className="font-semibold block mb-1">Brand Name</label>
                <input
                  value={newTenant.brand_name}
                  onChange={(e) => setNewTenant({ ...newTenant, brand_name: e.target.value })}
                  placeholder="ACME HUB"
                  className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
                />
              </div>
              <div>
                <label className="font-semibold block mb-1">Primary Color</label>
                <input
                  type="color"
                  value={newTenant.primary_color}
                  onChange={(e) => setNewTenant({ ...newTenant, primary_color: e.target.value })}
                  className="w-full h-9 rounded-xl border border-[#E5E7EB]"
                />
              </div>
              <div className="col-span-2">
                <label className="font-semibold block mb-1">Allowed Email Domains (comma-separated)</label>
                <input
                  value={newTenant.allowed_email_domains}
                  onChange={(e) => setNewTenant({ ...newTenant, allowed_email_domains: e.target.value })}
                  placeholder="acme.edu, lab.acme.edu"
                  className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
                />
              </div>
              <div>
                <label className="font-semibold block mb-1">Initial Admin Email</label>
                <input
                  type="email"
                  value={newTenant.admin_email}
                  onChange={(e) => setNewTenant({ ...newTenant, admin_email: e.target.value })}
                  placeholder="admin@acme.edu"
                  className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
                />
              </div>
              <div>
                <label className="font-semibold block mb-1">Template</label>
                <select
                  value={newTenant.template_key}
                  onChange={(e) => setNewTenant({ ...newTenant, template_key: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white"
                >
                  <option value="academic_lab">Academic Lab</option>
                  <option value="research_portal">Research Portal</option>
                  <option value="engineering_dept">Engineering Dept</option>
                  <option value="campus_hub">Campus Hub</option>
                </select>
              </div>
              <div className="col-span-2">
                <label className="font-semibold block mb-1">Support Notes</label>
                <textarea
                  value={newTenant.support_notes}
                  onChange={(e) => setNewTenant({ ...newTenant, support_notes: e.target.value })}
                  rows={2}
                  className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-4 py-2 rounded-xl border border-[#E5E7EB] text-xs font-semibold"
              >
                Cancel
              </button>
              <button type="submit" disabled={isSubmitting} className="px-4 py-2 rounded-xl bg-[#0B1F4A] text-white text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed">
                {isSubmitting ? "Creating..." : "Create Tenant"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Tenant Detail Modal */}
      {selectedTenant && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 space-y-4 shadow-xl max-h-[85vh] overflow-y-auto text-xs">
            <div className="flex justify-between items-start">
              <div>
                <h3 className="text-lg font-bold text-[#111827]">{selectedTenant.tenant?.name}</h3>
                <p className="text-[#6B7280] font-mono">{selectedTenant.tenant?.id}</p>
              </div>
              <button type="button" onClick={() => setSelectedTenant(null)} className="px-3 py-1 rounded-lg border border-[#E5E7EB]">
                Close
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3 rounded-xl bg-[#F8FAFC] border">
                <div className="text-[#6B7280]">Users</div>
                <div className="text-lg font-bold">{selectedTenant.usage?.users ?? 0} / {selectedTenant.plan?.max_users ?? 2000}</div>
              </div>
              <div className="p-3 rounded-xl bg-[#F8FAFC] border">
                <div className="text-[#6B7280]">Components</div>
                <div className="text-lg font-bold">{selectedTenant.usage?.components ?? 0} / {selectedTenant.plan?.max_components ?? 5000}</div>
              </div>
              <div className="p-3 rounded-xl bg-[#F8FAFC] border">
                <div className="text-[#6B7280]">Storage</div>
                <div className="text-lg font-bold">{Math.round((selectedTenant.usage?.storage_bytes ?? 0) / 1024)} KB</div>
              </div>
              <div className="p-3 rounded-xl bg-[#F8FAFC] border">
                <div className="text-[#6B7280]">Emails Sent</div>
                <div className="text-lg font-bold">{selectedTenant.usage?.emails_sent ?? 0}</div>
              </div>
            </div>
            <div>
              <label className="font-semibold block mb-1">Administrative Support Notes</label>
              <textarea
                value={selectedTenant.tenant?.support_notes || ""}
                onChange={(e) =>
                  setSelectedTenant({
                    ...selectedTenant,
                    tenant: { ...selectedTenant.tenant, support_notes: e.target.value },
                  })
                }
                rows={3}
                className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
              />
              <button
                onClick={saveSupportNotes}
                disabled={isSubmitting}
                className="mt-2 px-3.5 py-1.5 rounded-xl bg-[#0B1F4A] text-white font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isSubmitting ? "Saving..." : "Save Notes"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Permanent Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-3 shadow-xl text-xs">
            <h3 className="text-base font-bold text-red-700">Confirm Permanent Tenant Deletion</h3>
            <p className="text-[#4B5563]">
              Type <span className="font-mono font-bold">{deleteTarget.slug}</span> to permanently purge all data for{" "}
              <strong>{deleteTarget.name}</strong>.
            </p>
            <input
              value={confirmSlug}
              onChange={(e) => setConfirmSlug(e.target.value)}
              placeholder={deleteTarget.slug}
              className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDeleteTarget(null)} className="px-3 py-2 rounded-xl border">
                Cancel
              </button>
              <button
                onClick={handlePermanentDelete}
                disabled={isSubmitting || confirmSlug.trim() !== deleteTarget.slug}
                className="px-3 py-2 rounded-xl bg-red-600 text-white font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isSubmitting ? "Deleting..." : "Permanently Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
