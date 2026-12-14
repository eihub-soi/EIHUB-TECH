import React, { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowRight, Cpu, Mail, ShieldCheck } from "lucide-react";
import { apiRequest, buildApiUrl } from "../utils/api";

interface PublicWebsiteConfig {
  tenant_id: string;
  slug: string;
  status: string;
  template_key: string;
  brand_name: string;
  logo_url?: string | null;
  primary_color: string;
  secondary_color: string;
  accent_color: string;
  site_title: string;
  tagline: string;
  hero_title: string;
  hero_subtitle: string;
  navigation: { label: string; href: string }[];
  sections: { title: string; body: string }[];
  contact: { email?: string; address?: string };
  footer: { copyright?: string };
}

export const PublicWebsitePage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const isPreview = searchParams.get("preview") === "1";
  const [site, setSite] = useState<PublicWebsiteConfig | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const normalizeSite = (raw: any): PublicWebsiteConfig => {
      const payload = raw?.website || raw || {};
      return {
        ...payload,
        navigation: Array.isArray(payload.navigation) ? payload.navigation : [],
        sections: Array.isArray(payload.sections) ? payload.sections : [],
        contact: payload.contact && typeof payload.contact === "object" ? payload.contact : {},
        footer: payload.footer && typeof payload.footer === "object" ? payload.footer : {},
      };
    };

    if (isPreview) {
      apiRequest("/api/tenant-admin/website/preview")
        .then((data) => setSite(normalizeSite(data)))
        .catch((err) => setError(err?.message || "Preview unavailable (Tenant Admin login required)"));
      return;
    }
    fetch(buildApiUrl("/api/public/website"), { headers: { Accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          throw new Error(d.detail || "Website unavailable");
        }
        return res.json();
      })
      .then((data) => setSite(normalizeSite(data)))
      .catch((err) => setError(err?.message || "Website unavailable"));
  }, [isPreview]);

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC] p-6">
        <div className="bg-white p-8 rounded-2xl border border-[#E5E7EB] max-w-md text-center space-y-3">
          <h1 className="text-xl font-bold text-[#111827]">Website Temporarily Unavailable</h1>
          <p className="text-sm text-[#6B7280]">{error}</p>
          <Link to="/" className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#0B1F4A] text-white text-xs font-semibold">
            Portal Sign In <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      </div>
    );
  }

  if (!site) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC]">
        <div className="w-10 h-10 border-4 border-[#0B1F4A] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] text-[#111827]">
      {/* Header */}
      <header style={{ backgroundColor: site.primary_color }} className="text-white">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            {site.logo_url ? (
              <img src={site.logo_url} alt={site.brand_name} className="w-9 h-9 rounded-lg object-contain bg-white p-0.5" />
            ) : (
              <Cpu className="w-7 h-7" />
            )}
            <div>
              <div className="font-bold text-sm tracking-wide">{site.brand_name}</div>
              {site.tagline && <div className="text-[11px] opacity-80">{site.tagline}</div>}
            </div>
          </div>
          <nav className="flex items-center gap-4 text-xs font-semibold">
            {site.navigation.map((nav, idx) => (
              <a key={idx} href={nav.href} className="hover:underline opacity-90">
                {nav.label}
              </a>
            ))}
            <Link to="/" className="px-4 py-2 rounded-xl bg-white text-[#111827] font-bold hover:bg-gray-100">
              Sign In
            </Link>
          </nav>
        </div>
      </header>

      {/* Hero */}
      <section style={{ backgroundColor: site.secondary_color }} className="text-white py-16 px-6">
        <div className="max-w-4xl mx-auto text-center space-y-4">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/15 text-xs font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" /> {site.site_title}
          </span>
          <h1 className="text-3xl sm:text-5xl font-extrabold leading-tight">{site.hero_title}</h1>
          {site.hero_subtitle && <p className="text-sm sm:text-base opacity-90 max-w-2xl mx-auto">{site.hero_subtitle}</p>}
          <div className="pt-2">
            <Link
              to="/"
              style={{ backgroundColor: site.accent_color }}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-white text-sm font-bold shadow-lg"
            >
              Access Member Portal <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </section>

      {/* Sections */}
      <main className="flex-1 max-w-6xl mx-auto w-full px-6 py-12 grid grid-cols-1 md:grid-cols-2 gap-6">
        {site.sections.map((sec, idx) => (
          <div key={idx} className="bg-white p-6 rounded-2xl border border-[#E5E7EB] shadow-sm space-y-2">
            <h2 className="text-lg font-bold text-[#111827]">{sec.title}</h2>
            <p className="text-sm text-[#4B5563] leading-relaxed">{sec.body}</p>
          </div>
        ))}
      </main>

      {/* Footer */}
      <footer className="bg-white border-t border-[#E5E7EB] py-6 px-6 text-xs text-[#6B7280]">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <div>{site.footer?.copyright || `© ${site.brand_name}`}</div>
          {site.contact?.email && (
            <div className="flex items-center gap-1.5">
              <Mail className="w-3.5 h-3.5" /> {site.contact.email}
            </div>
          )}
        </div>
      </footer>
    </div>
  );
};
