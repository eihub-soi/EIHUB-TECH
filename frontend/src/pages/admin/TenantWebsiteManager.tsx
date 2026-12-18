import React, { useCallback, useEffect, useState } from "react";
import {
  Download,
  ExternalLink,
  FileText,
  Globe,
  HardDrive,
  History,
  KeyRound,
  Mail,
  Palette,
  PauseCircle,
  PlayCircle,
  Plus,
  Save,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { apiRequest, buildApiUrl, fetchAllPaginated, getAuthHeaders } from "../../utils/api";

export const TenantWebsiteManager: React.FC = () => {
  const [tab, setTab] = useState<"branding" | "website" | "roles" | "storage" | "audit">("branding");
  const [overview, setOverview] = useState<any>(null);
  const [settings, setSettings] = useState<any>({
    brand_name: "",
    logo_url: "",
    primary_color: "#0B1F4A",
    template_key: "academic_lab",
    allowed_email_domains: [],
    brevo_sender_name: "",
    brevo_reply_to: "",
  });
  const [domainsInput, setDomainsInput] = useState("");
  const [domains, setDomains] = useState<any[]>([]);
  const [templates, setTemplates] = useState<any[]>([]);
  const [website, setWebsite] = useState<any>({
    template_key: "academic_lab",
    status: "published",
    site_title: "",
    tagline: "",
    hero_title: "",
    hero_subtitle: "",
    secondary_color: "#1E40AF",
    accent_color: "#0EA5E9",
    navigation: [],
    sections: [],
    contact: { email: "", address: "" },
    footer: { copyright: "" },
  });
  const [roles, setRoles] = useState<any[]>([]);
  const [newRole, setNewRole] = useState({ role_key: "", display_name: "", permissions: "components:read,requests:create" });
  const [files, setFiles] = useState<any[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [emailLogs, setEmailLogs] = useState<any[]>([]);

  const loadAll = useCallback(async () => {
    try {
      const [ov, setRes, tplRes, webRes] = await Promise.all([
        apiRequest("/api/tenant-admin/overview"),
        apiRequest("/api/tenant-admin/settings"),
        apiRequest("/api/tenant-admin/website/templates"),
        apiRequest("/api/tenant-admin/website"),
      ]);
      setOverview(ov);
      if (setRes?.settings) {
        setSettings(setRes.settings);
        setDomainsInput((setRes.settings.allowed_email_domains || []).join(", "));
      }
      setDomains(setRes?.domains || []);
      setTemplates(tplRes?.items || []);
      if (webRes?.website) {
        setWebsite(webRes.website);
      }
    } catch (e: any) {
      toast.error(e?.message || "Failed to load tenant configuration");
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (tab === "roles") {
      apiRequest("/api/tenant-admin/roles")
        .then((d) => setRoles(d.items || []))
        .catch((err: any) => toast.error(err?.message || "Failed to load custom roles"));
    } else if (tab === "storage") {
      fetchAllPaginated("/api/storage/files")
        .then((d) => setFiles(d.items || []))
        .catch((err: any) => toast.error(err?.message || "Failed to load storage files"));
    } else if (tab === "audit") {
      Promise.all([
        fetchAllPaginated("/api/tenant-admin/audit-logs"),
        fetchAllPaginated("/api/tenant-admin/email-logs"),
      ])
        .then(([a, e]) => {
          setAuditLogs(a.items || []);
          setEmailLogs(e.items || []);
        })
        .catch((err: any) => toast.error(err?.message || "Failed to load audit and email logs"));
    }
  }, [tab]);

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await apiRequest("/api/tenant-admin/settings", {
        method: "PUT",
        body: JSON.stringify({
          brand_name: settings.brand_name,
          logo_url: settings.logo_url || null,
          primary_color: settings.primary_color,
          template_key: settings.template_key,
          allowed_email_domains: domainsInput
            .split(",")
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
          brevo_sender_name: settings.brevo_sender_name,
          brevo_reply_to: settings.brevo_reply_to || null,
        }),
      });
      toast.success("Branding and domain settings saved.");
      loadAll();
    } catch (err: any) {
      toast.error(err?.message || "Failed to save settings");
    } finally {
      setIsSubmitting(false);
    }
  };

  const saveWebsite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await apiRequest("/api/tenant-admin/website", {
        method: "PUT",
        body: JSON.stringify(website),
      });
      toast.success("Website content saved.");
      loadAll();
    } catch (err: any) {
      toast.error(err?.message || "Failed to save website");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleWebsiteStatus = async (action: "publish" | "suspend" | "restore") => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await apiRequest(`/api/tenant-admin/website/${action}`, { method: "POST" });
      toast.success(`Website ${action}ed.`);
      loadAll();
    } catch (err: any) {
      toast.error(err?.message || `Failed to ${action} website`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCreateRole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await apiRequest("/api/tenant-admin/roles", {
        method: "POST",
        body: JSON.stringify({
          role_key: newRole.role_key,
          display_name: newRole.display_name,
          permissions: newRole.permissions
            .split(",")
            .map((p) => p.trim())
            .filter(Boolean),
        }),
      });
      toast.success("Role saved.");
      setNewRole({ role_key: "", display_name: "", permissions: "components:read,requests:create" });
      const d = await apiRequest("/api/tenant-admin/roles");
      setRoles(d.items || []);
    } catch (err: any) {
      toast.error(err?.message || "Failed to create role");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("purpose", "website_asset");
      const headers = await getAuthHeaders();
      delete headers["Content-Type"];
      const res = await fetch(buildApiUrl("/api/storage/upload"), {
        method: "POST",
        headers,
        body: formData,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Upload failed");
      }
      toast.success("File uploaded to tenant storage.");
      const d = await fetchAllPaginated("/api/storage/files");
      setFiles(d.items || []);
    } catch (err: any) {
      toast.error(err?.message || "Upload failed");
    }
  };

  const handleDeleteFile = async (fileId: string) => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await apiRequest(`/api/storage/files/${fileId}`, { method: "DELETE" });
      toast.success("File deleted.");
      setFiles((prev) => prev.filter((f) => f.id !== fileId));
    } catch (err: any) {
      toast.error(err?.message || "Delete failed");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleExportTenantData = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      const data = await apiRequest("/api/tenant-admin/export");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${overview?.tenant?.slug || "tenant"}-export.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success("Tenant export downloaded.");
    } catch (err: any) {
      toast.error(err?.message || "Export failed");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white p-6 rounded-2xl border border-[#E5E7EB] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#111827]">Tenant Website, Branding & Governance</h1>
          <p className="text-xs text-[#6B7280] mt-0.5">
            Tenant: <span className="font-mono font-semibold">{overview?.tenant?.id || "…"}</span> · Plan:{" "}
            <span className="font-semibold">{overview?.plan?.name || "Starter"}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href="/site?preview=1"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#E5E7EB] text-xs font-semibold hover:bg-[#F9FAFB]"
          >
            <ExternalLink className="w-3.5 h-3.5" /> Preview Website
          </a>
          <button
            onClick={handleExportTenantData}
            disabled={isSubmitting}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0B1F4A] text-white text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Download className="w-3.5 h-3.5" /> Export Tenant Data
          </button>
        </div>
      </div>

      {/* Quota Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
        <div className="bg-white p-4 rounded-2xl border border-[#E5E7EB]">
          <div className="text-[#6B7280]">Users</div>
          <div className="text-xl font-bold mt-1">
            {overview?.usage?.users ?? 0} / {overview?.plan?.max_users ?? 2000}
          </div>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-[#E5E7EB]">
          <div className="text-[#6B7280]">Components</div>
          <div className="text-xl font-bold mt-1">
            {overview?.usage?.components ?? 0} / {overview?.plan?.max_components ?? 5000}
          </div>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-[#E5E7EB]">
          <div className="text-[#6B7280]">Storage Used</div>
          <div className="text-xl font-bold mt-1">
            {Math.round((overview?.usage?.storage_bytes ?? 0) / 1024)} KB / {overview?.plan?.max_storage_mb ?? 2048} MB
          </div>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-[#E5E7EB]">
          <div className="text-[#6B7280]">Website Status</div>
          <div className="text-xl font-bold capitalize mt-1">{website?.status || "published"}</div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2">
        {[
          { id: "branding", label: "Branding & Email", icon: Palette },
          { id: "website", label: "Website Builder", icon: Globe },
          { id: "roles", label: "Roles & Permissions", icon: KeyRound },
          { id: "storage", label: "Storage & Files", icon: HardDrive },
          { id: "audit", label: "Audit & Email Logs", icon: History },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id as any)}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold border ${
                tab === t.id ? "bg-[#0B1F4A] text-white border-[#0B1F4A]" : "bg-white text-[#4B5563] border-[#E5E7EB]"
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {t.label}
            </button>
          );
        })}
      </div>

      {/* Branding & Domains */}
      {tab === "branding" && (
        <form onSubmit={saveSettings} className="bg-white p-6 rounded-2xl border border-[#E5E7EB] space-y-4 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="font-semibold block mb-1">Brand Name</label>
              <input
                value={settings.brand_name || ""}
                onChange={(e) => setSettings({ ...settings, brand_name: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
              />
            </div>
            <div>
              <label className="font-semibold block mb-1">Primary Color</label>
              <input
                type="color"
                value={settings.primary_color || "#0B1F4A"}
                onChange={(e) => setSettings({ ...settings, primary_color: e.target.value })}
                className="w-full h-9 rounded-xl border border-[#E5E7EB]"
              />
            </div>
            <div>
              <label className="font-semibold block mb-1">Logo URL (https:// or /api/storage/public/...)</label>
              <input
                value={settings.logo_url || ""}
                onChange={(e) => setSettings({ ...settings, logo_url: e.target.value })}
                placeholder="https://example.edu/logo.png"
                className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
              />
            </div>
            <div>
              <label className="font-semibold block mb-1">Allowed Email Domains (comma-separated)</label>
              <input
                value={domainsInput}
                onChange={(e) => setDomainsInput(e.target.value)}
                placeholder="kgkite.ac.in, kgisl.com"
                className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
              />
            </div>
            <div>
              <label className="font-semibold block mb-1">Brevo Sender Name</label>
              <input
                value={settings.brevo_sender_name || ""}
                onChange={(e) => setSettings({ ...settings, brevo_sender_name: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
              />
            </div>
            <div>
              <label className="font-semibold block mb-1">Brevo Reply-To Email</label>
              <input
                type="email"
                value={settings.brevo_reply_to || ""}
                onChange={(e) => setSettings({ ...settings, brevo_reply_to: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
              />
            </div>
          </div>
          <div>
            <p className="font-semibold mb-1">Configured Hostnames</p>
            <div className="flex flex-wrap gap-2">
              {domains.map((d) => (
                <span key={d.id} className="px-3 py-1 rounded-full bg-[#F8FAFC] border border-[#E5E7EB] font-mono">
                  {d.hostname} ({d.ssl_status})
                </span>
              ))}
            </div>
          </div>
          <button type="submit" disabled={isSubmitting} className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#0B1F4A] text-white font-semibold disabled:opacity-50 disabled:cursor-not-allowed">
            <Save className="w-3.5 h-3.5" /> {isSubmitting ? "Saving..." : "Save Branding & Email Settings"}
          </button>
        </form>
      )}

      {/* Website Builder */}
      {tab === "website" && (
        <form onSubmit={saveWebsite} className="bg-white p-6 rounded-2xl border border-[#E5E7EB] space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E5E7EB]">
            <div className="font-bold text-sm">Website Content & Template</div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleWebsiteStatus("publish")}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <PlayCircle className="w-3.5 h-3.5" /> Publish
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleWebsiteStatus("suspend")}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-amber-500 text-white font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <PauseCircle className="w-3.5 h-3.5" /> Suspend
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleWebsiteStatus("restore")}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-[#E5E7EB] font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Restore
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="font-semibold block mb-1">Template</label>
              <select
                value={website.template_key || "academic_lab"}
                onChange={(e) => setWebsite({ ...website, template_key: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white"
              >
                {templates.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="font-semibold block mb-1">Secondary Color</label>
              <input
                type="color"
                value={website.secondary_color || "#1E40AF"}
                onChange={(e) => setWebsite({ ...website, secondary_color: e.target.value })}
                className="w-full h-9 rounded-xl border border-[#E5E7EB]"
              />
            </div>
            <div>
              <label className="font-semibold block mb-1">Accent Color</label>
              <input
                type="color"
                value={website.accent_color || "#0EA5E9"}
                onChange={(e) => setWebsite({ ...website, accent_color: e.target.value })}
                className="w-full h-9 rounded-xl border border-[#E5E7EB]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="font-semibold block mb-1">Site Title</label>
              <input
                value={website.site_title || ""}
                onChange={(e) => setWebsite({ ...website, site_title: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
              />
            </div>
            <div>
              <label className="font-semibold block mb-1">Tagline</label>
              <input
                value={website.tagline || ""}
                onChange={(e) => setWebsite({ ...website, tagline: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
              />
            </div>
            <div className="md:col-span-2">
              <label className="font-semibold block mb-1">Hero Headline</label>
              <input
                value={website.hero_title || ""}
                onChange={(e) => setWebsite({ ...website, hero_title: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
              />
            </div>
            <div className="md:col-span-2">
              <label className="font-semibold block mb-1">Hero Subtitle</label>
              <textarea
                rows={2}
                value={website.hero_subtitle || ""}
                onChange={(e) => setWebsite({ ...website, hero_subtitle: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
              />
            </div>
            <div>
              <label className="font-semibold block mb-1">Contact Email</label>
              <input
                value={website.contact?.email || ""}
                onChange={(e) => setWebsite({ ...website, contact: { ...website.contact, email: e.target.value } })}
                className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
              />
            </div>
            <div>
              <label className="font-semibold block mb-1">Footer Copyright</label>
              <input
                value={website.footer?.copyright || ""}
                onChange={(e) => setWebsite({ ...website, footer: { ...website.footer, copyright: e.target.value } })}
                className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
              />
            </div>
          </div>

          <button type="submit" disabled={isSubmitting} className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#0B1F4A] text-white font-semibold disabled:opacity-50 disabled:cursor-not-allowed">
            <Save className="w-3.5 h-3.5" /> {isSubmitting ? "Saving..." : "Save Website Content"}
          </button>
        </form>
      )}

      {/* Roles */}
      {tab === "roles" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          <div className="bg-white p-5 rounded-2xl border border-[#E5E7EB] space-y-2">
            <h3 className="font-bold text-sm">Configured Tenant Roles</h3>
            {roles.map((r) => (
              <div key={r.id} className="p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB]">
                <div className="font-bold">{r.display_name} ({r.role_key})</div>
                <div className="text-[#6B7280] font-mono mt-0.5">{(r.permissions || []).join(", ")}</div>
              </div>
            ))}
          </div>
          <form onSubmit={handleCreateRole} className="bg-white p-5 rounded-2xl border border-[#E5E7EB] space-y-3">
            <h3 className="font-bold text-sm">Create / Update Custom Role</h3>
            <input
              required
              value={newRole.role_key}
              onChange={(e) => setNewRole({ ...newRole, role_key: e.target.value })}
              placeholder="role_key (e.g. lab_assistant)"
              className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
            />
            <input
              required
              value={newRole.display_name}
              onChange={(e) => setNewRole({ ...newRole, display_name: e.target.value })}
              placeholder="Display Name"
              className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
            />
            <input
              value={newRole.permissions}
              onChange={(e) => setNewRole({ ...newRole, permissions: e.target.value })}
              placeholder="comma-separated permissions"
              className="w-full px-3 py-2 rounded-xl border border-[#E5E7EB]"
            />
            <button type="submit" disabled={isSubmitting} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0B1F4A] text-white font-semibold disabled:opacity-50 disabled:cursor-not-allowed">
              <Plus className="w-3.5 h-3.5" /> {isSubmitting ? "Saving..." : "Save Role"}
            </button>
          </form>
        </div>
      )}

      {/* Storage */}
      {tab === "storage" && (
        <div className="bg-white p-6 rounded-2xl border border-[#E5E7EB] space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-bold text-sm">Tenant File Storage (Max 2 MB/file · PNG/JPEG/WEBP/PDF)</h3>
              <p className="text-[#6B7280]">Note: Render Free uses ephemeral disk; use HTTPS logo URLs for permanent CDN assets.</p>
            </div>
            <label className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#0B1F4A] text-white font-semibold cursor-pointer">
              <Upload className="w-3.5 h-3.5" /> Upload File
              <input type="file" accept=".png,.jpg,.jpeg,.webp,.pdf" className="hidden" onChange={handleFileUpload} />
            </label>
          </div>
          <div className="space-y-2">
            {files.map((f) => (
              <div key={f.id} className="p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] flex items-center justify-between">
                <div>
                  <div className="font-semibold flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5" /> {f.original_filename}
                  </div>
                  <div className="text-[#6B7280]">{f.mime_type} · {Math.round((f.size_bytes || 0) / 1024)} KB · purpose: {f.purpose}</div>
                  {(f.purpose === "website_asset" || f.purpose === "website_logo") && (
                    <div className="text-[11px] font-mono text-indigo-700 mt-0.5">Public URL: /api/storage/public/{f.id}</div>
                  )}
                </div>
                <button
                  onClick={() => handleDeleteFile(f.id)}
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-red-200 text-red-700 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete
                </button>
              </div>
            ))}
            {files.length === 0 && <p className="text-[#6B7280]">No files uploaded in this tenant namespace.</p>}
          </div>
        </div>
      )}

      {/* Audit & Email Logs */}
      {tab === "audit" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          <div className="bg-white p-5 rounded-2xl border border-[#E5E7EB] space-y-2">
            <h3 className="font-bold text-sm">Tenant Audit History</h3>
            {auditLogs.map((a, i) => (
              <div key={a.id || i} className="p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB]">
                <div className="font-semibold">{a.action}</div>
                <div className="text-[#6B7280]">{a.details || a.created_at}</div>
              </div>
            ))}
            {auditLogs.length === 0 && <p className="text-[#6B7280]">No audit entries yet.</p>}
          </div>
          <div className="bg-white p-5 rounded-2xl border border-[#E5E7EB] space-y-2">
            <h3 className="font-bold text-sm flex items-center gap-1.5">
              <Mail className="w-4 h-4" /> Tenant Email Logs
            </h3>
            {emailLogs.map((e) => (
              <div key={e.id} className="p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB]">
                <div className="font-semibold">{e.recipient_email} — {e.status}</div>
                <div className="text-[#6B7280]">{e.subject}</div>
              </div>
            ))}
            {emailLogs.length === 0 && <p className="text-[#6B7280]">No email logs yet.</p>}
          </div>
        </div>
      )}
    </div>
  );
};
