import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { buildApiUrl } from "../utils/api";

export interface TenantConfig {
  tenant_id: string;
  slug: string;
  brand_name: string;
  template_key: string;
  primary_color: string;
  logo_url?: string | null;
  allowed_email_domains: string[];
}

const DEFAULT_TENANT_CONFIG: TenantConfig = {
  tenant_id: "tenant_kgisl_eihub",
  slug: "kgisl",
  brand_name: "EI HUB TECH",
  template_key: "academic_lab",
  primary_color: "#0B1F4A",
  logo_url: null,
  allowed_email_domains: ["kgkite.ac.in", "kgisl.com"],
};

const TENANT_STORAGE_KEY = "ei_hub_active_tenant_id";
const TENANT_SENSITIVE_KEYS = [
  "ei_hub_auth_token",
  "ei_hub_active_user_id",
  "ei_hub_active_user_profile",
  "ei_hub_profiles_v2",
  "d1_auth_session",
];

export const clearTenantSensitiveStorage = () => {
  try {
    for (const key of TENANT_SENSITIVE_KEYS) {
      localStorage.removeItem(key);
    }
    sessionStorage.clear();
  } catch {
    // Ignore storage access errors in restricted environments
  }
};

interface TenantContextValue {
  tenant: TenantConfig;
  loading: boolean;
}

const TenantContext = createContext<TenantContextValue>({
  tenant: DEFAULT_TENANT_CONFIG,
  loading: false,
});

export const TenantProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [tenant, setTenant] = useState<TenantConfig>(DEFAULT_TENANT_CONFIG);
  const [loading, setLoading] = useState<boolean>(true);
  const queryClient = useQueryClient();
  const prevTenantIdRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    const loadTenantConfig = async () => {
      try {
        const res = await fetch(buildApiUrl("/api/public/tenant-config"), {
          method: "GET",
          headers: { Accept: "application/json" },
        });
        if (res.ok && active) {
          const data = await res.json();
          if (data && typeof data.tenant_id === "string" && data.tenant_id) {
            try {
              const storedTenant = localStorage.getItem(TENANT_STORAGE_KEY);
              if (storedTenant && storedTenant !== data.tenant_id) {
                clearTenantSensitiveStorage();
                queryClient.clear();
              }
              localStorage.setItem(TENANT_STORAGE_KEY, data.tenant_id);
            } catch {
              // Ignore storage access errors
            }
            if (prevTenantIdRef.current && prevTenantIdRef.current !== data.tenant_id) {
              queryClient.clear();
            }
            prevTenantIdRef.current = data.tenant_id;
            setTenant({
              tenant_id: data.tenant_id,
              slug: data.slug || DEFAULT_TENANT_CONFIG.slug,
              brand_name: data.brand_name || DEFAULT_TENANT_CONFIG.brand_name,
              template_key: data.template_key || DEFAULT_TENANT_CONFIG.template_key,
              primary_color: data.primary_color || DEFAULT_TENANT_CONFIG.primary_color,
              logo_url: data.logo_url ?? null,
              allowed_email_domains: Array.isArray(data.allowed_email_domains)
                ? data.allowed_email_domains
                : DEFAULT_TENANT_CONFIG.allowed_email_domains,
            });
          }
        }
      } catch {
        // Preserve default institutional config when offline or during initial local boot
      } finally {
        if (active) setLoading(false);
      }
    };
    loadTenantConfig();
    return () => {
      active = false;
    };
  }, [queryClient]);

  return (
    <TenantContext.Provider value={{ tenant, loading }}>
      {children}
    </TenantContext.Provider>
  );
};

export const useTenant = () => useContext(TenantContext);
