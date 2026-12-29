import {
  ComponentItem,
  Profile,
  BorrowRequest,
  NotificationItem,
  SystemOverviewStats,
  PurchaseOrder,
} from "../types";
import { apiRequest, fetchAllPaginated } from "../utils/api";
import { normalizeListResponse } from "../utils/apiResponse";
import { calculateOutstandingStock, calculateOutstandingStockBreakdown } from "../utils/inventoryStats";
import { auth as firebaseAuth } from "../firebase/client";
import { generateStudentReceiptPdf } from "../utils/pdfGenerator";
import { invalidateAdminProfilesCache } from "./adminProfilesCache";
import { realtimeClient } from "./realtimeClient";

const DEFAULT_SYNC_POLL_INTERVAL_MS = 30_000;

function resolveSyncPollIntervalMs(overrideMs?: number): number {
  if (typeof overrideMs === "number" && Number.isFinite(overrideMs) && overrideMs > 0) {
    return overrideMs;
  }
  const raw =
    typeof import.meta !== "undefined"
      ? (import.meta as { env?: { VITE_SYNC_POLL_INTERVAL_MS?: string } }).env?.VITE_SYNC_POLL_INTERVAL_MS
      : undefined;
  const parsed = Number.parseInt(String(raw ?? "").trim(), 10);
  if (Number.isFinite(parsed) && parsed >= 10_000 && parsed <= 15_000) {
    return parsed;
  }
  return DEFAULT_SYNC_POLL_INTERVAL_MS;
}

const IS_DEV = Boolean(
  typeof import.meta !== "undefined" &&
    (import.meta as { env?: { DEV?: boolean } }).env?.DEV,
);

const STORAGE_KEYS = {
  COMPONENTS: "ei_hub_components_v2",
  PROFILES: "ei_hub_profiles_v2",
  REQUESTS: "ei_hub_requests_v2",
  LOGS: "ei_hub_logs_v2",
  NOTIFS: "ei_hub_notifications_v2",
  PURCHASES: "ei_hub_purchases_v2",
};

class MockEngine {
  private listeners: Array<() => void> = [];
  private syncPromise: Promise<void> | null = null;
  private syncGeneration: number = 0;
  private lastSyncTime: number = 0;
  private isSyncing: boolean = false;
  private hasSyncedOnce: boolean = false;
  private lastSyncError: string | null = null;
  private failedDatasets: string[] = [];
  private categoriesCache: string[] = [];
  private academicOptionsCache: { departments: any[]; academicYears: any[]; batches: any[] } | null = null;
  private systemOverviewCache: any | null = null;
  private systemSettingsCache: any | null = null;
  private stockEntriesPreviewCache: any | null = null;
  private importHistoryCache: any | null = null;
  private metadataLastFetchedAt: number = 0;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private visibilityListener: (() => void) | null = null;
  private focusListener: (() => void) | null = null;

  public getSyncState() {
    return {
      isSyncing: this.isSyncing,
      hasSyncedOnce: this.hasSyncedOnce,
      lastSyncError: this.lastSyncError,
      failedDatasets: [...this.failedDatasets],
      isAutoSyncActive: this.pollTimer !== null,
    };
  }

  public getCategories(): string[] {
    if (this.categoriesCache.length > 0) return this.categoriesCache;
    const fromComponents = Array.from(
      new Set(
        this.getComponents()
          .map((c) => String(c.category || "").trim())
          .filter(Boolean),
      ),
    ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    return fromComponents;
  }

  public setCategories(categories: string[]): void {
    this.categoriesCache = Array.isArray(categories) ? [...categories] : [];
    this.syncGeneration += 1;
    this.notify();
  }

  public getAcademicOptions() {
    return this.academicOptionsCache;
  }

  public getSystemOverview() {
    return this.systemOverviewCache;
  }

  public getSystemSettings() {
    return this.systemSettingsCache;
  }

  public getStockEntriesPreview() {
    return this.stockEntriesPreviewCache;
  }

  public getImportHistoryCache() {
    return this.importHistoryCache;
  }

  private async fetchAllStockEntriesBounded(limit = 50, maxConcurrency = 2): Promise<any> {
    const firstPage = await apiRequest(`/api/stock-entries?page=1&limit=${limit}`);
    const firstItems: any[] = Array.isArray(firstPage?.items) ? firstPage.items : [];
    const totalPages = Math.min(40, Math.max(1, Number(firstPage?.total_pages ?? 1)));
    if (totalPages <= 1) {
      return {
        items: firstItems,
        page: 1,
        limit,
        total: firstItems.length,
        total_pages: totalPages,
        fullyLoaded: true,
      };
    }

    const seen = new Set<string>(firstItems.map((it) => String(it.id || "")).filter(Boolean));
    const merged = [...firstItems];
    const remainingPages = Array.from({ length: totalPages - 1 }, (_, idx) => idx + 2);

    for (let i = 0; i < remainingPages.length; i += maxConcurrency) {
      const batch = remainingPages.slice(i, i + maxConcurrency);
      const results = await Promise.allSettled(
        batch.map((pg) => apiRequest(`/api/stock-entries?page=${pg}&limit=${limit}`)),
      );
      for (const r of results) {
        if (r.status === "fulfilled" && Array.isArray(r.value?.items)) {
          for (const item of r.value.items) {
            const key = String(item?.id || "");
            if (!key || !seen.has(key)) {
              if (key) seen.add(key);
              merged.push(item);
            }
          }
        }
      }
    }

    return {
      items: merged,
      page: 1,
      limit,
      total: merged.length,
      total_pages: totalPages,
      fullyLoaded: true,
    };
  }

  public startAutoSync(
    intervalMsOverride?: number,
    options: { runImmediately?: boolean } = {},
  ): void {
    if (typeof window === "undefined") return;
    this.stopAutoSync();
    const intervalMs = resolveSyncPollIntervalMs(intervalMsOverride);

    const runIfVisibleAndAuthed = (force = false) => {
      if (!this.hasAuthSession()) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void this.syncWithD1(force);
    };

    this.pollTimer = setInterval(() => {
      runIfVisibleAndAuthed(true);
    }, intervalMs);

    if (typeof document !== "undefined") {
      this.visibilityListener = () => {
        if (document.visibilityState === "visible") {
          runIfVisibleAndAuthed(true);
        }
      };
      document.addEventListener("visibilitychange", this.visibilityListener);
    }

    this.focusListener = () => {
      runIfVisibleAndAuthed(false);
    };
    window.addEventListener("focus", this.focusListener);

    if (options.runImmediately !== false) {
      runIfVisibleAndAuthed(!this.hasSyncedOnce);
    }

    realtimeClient.configureSyncHandler((topics) => {
      if (topics.has("academic") || topics.has("settings") || topics.has("inventory")) {
        this.invalidateMetadataCache();
      }
      if (this.hasAuthSession()) {
        void this.syncWithD1(true);
      }
    });
    realtimeClient.start();
  }

  public stopAutoSync(): void {
    realtimeClient.stop();
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.visibilityListener && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.visibilityListener);
      this.visibilityListener = null;
    }
    if (this.focusListener && typeof window !== "undefined") {
      window.removeEventListener("focus", this.focusListener);
      this.focusListener = null;
    }
  }

  constructor() {
    this.initStorage();
  }

  private readStoredList<T>(key: string): T[] {
    const raw = localStorage.getItem(key);
    if (!raw) {
      return [];
    }
    try {
      const parsed = JSON.parse(raw);
      return normalizeListResponse<T>(parsed) ?? [];
    } catch {
      return [];
    }
  }

  private hasAuthSession(): boolean {
    if (firebaseAuth?.currentUser) return true;
    return this.isMockEnabled() && Boolean(localStorage.getItem("ei_hub_active_user_id"));
  }

  private requireAuthSession(): void {
    if (!this.hasAuthSession()) {
      throw new Error("Authentication required. Changes must be saved to the database.");
    }
  }

  private async ensureAuthSession(): Promise<void> {
    if (this.hasAuthSession()) return;
    if (firebaseAuth && typeof (firebaseAuth as { authStateReady?: () => Promise<void> }).authStateReady === "function") {
      try {
        await (firebaseAuth as { authStateReady: () => Promise<void> }).authStateReady();
      } catch {
        // Fall through to requireAuthSession
      }
    }
    this.requireAuthSession();
  }

  public clearCache(): void {
    localStorage.removeItem(STORAGE_KEYS.COMPONENTS);
    localStorage.removeItem(STORAGE_KEYS.PROFILES);
    localStorage.removeItem(STORAGE_KEYS.REQUESTS);
    localStorage.removeItem(STORAGE_KEYS.LOGS);
    localStorage.removeItem(STORAGE_KEYS.NOTIFS);
    localStorage.removeItem(STORAGE_KEYS.PURCHASES);
    localStorage.removeItem("ei_hub_mock_credentials");
    this.lastSyncTime = 0;
    this.isSyncing = false;
    this.hasSyncedOnce = false;
    this.lastSyncError = null;
    this.failedDatasets = [];
    this.categoriesCache = [];
    this.academicOptionsCache = null;
    this.systemOverviewCache = null;
    this.systemSettingsCache = null;
    this.stockEntriesPreviewCache = null;
    this.importHistoryCache = null;
    this.metadataLastFetchedAt = 0;
    this.syncGeneration += 1;
    this.notify();
  }

  public invalidateMetadataCache(): void {
    this.metadataLastFetchedAt = 0;
  }

  /**
   * Synchronizes local cache with the Cloudflare Worker / D1 backend
   */
  public async syncWithD1(force = false): Promise<void> {
    // Check if an authenticated session exists before trying to sync to prevent 401 spam when logged out
    if (!this.hasAuthSession()) return;

    const now = Date.now();
    if (!force && this.hasSyncedOnce && now - this.lastSyncTime < 10_000) {
      return;
    }

    if (this.syncPromise) {
      return this.syncPromise;
    }

    const startGeneration = this.syncGeneration;
    const wasAlreadySynced = this.hasSyncedOnce;
    this.syncPromise = (async () => {
      this.isSyncing = true;
      this.notify();
      try {
        this.lastSyncTime = Date.now();
        if (this.isMockEnabled() && IS_DEV) {
          console.debug("[D1Sync] Synchronizing datasets...");
        }

        const isAuthedNotif =
          typeof window !== "undefined" &&
          (Boolean(firebaseAuth?.currentUser) || Boolean(localStorage.getItem("ei_hub_active_user_id")));

        // Wave 1: Fetch independent core datasets concurrently
        const [profileRes, compsRes, reqsRes, notifsRes] = await Promise.allSettled([
          apiRequest("/api/profiles"),
          apiRequest("/api/components"),
          fetchAllPaginated("/api/requests"),
          isAuthedNotif ? fetchAllPaginated("/api/notifications") : Promise.resolve(null),
        ]);

        if (startGeneration !== this.syncGeneration || !this.hasAuthSession()) {
          return;
        }

        let currentRole = "";
        if (profileRes.status === "fulfilled" && profileRes.value && profileRes.value.id) {
          const profile = profileRes.value;
          currentRole = profile.role ? String(profile.role).toLowerCase() : "";
          const list = this.getProfiles();
          const idx = list.findIndex((p) => p.id === profile.id);
          if (idx !== -1) {
            list[idx] = { ...list[idx], ...profile };
          } else {
            list.push(profile);
          }
          localStorage.setItem(STORAGE_KEYS.PROFILES, JSON.stringify(list));
        } else if (profileRes.status === "rejected" && IS_DEV) {
          console.warn("[D1Sync] Failed to sync current user profile:", profileRes.reason);
        }

        const coreErrors: string[] = [];
        if (compsRes.status === "fulfilled") {
          const comps = normalizeListResponse(compsRes.value);
          if (comps !== null) {
            localStorage.setItem(STORAGE_KEYS.COMPONENTS, JSON.stringify(comps));
          } else if (IS_DEV) {
            console.warn("[D1Sync] Unexpected /api/components response shape.");
          }
        } else {
          if (IS_DEV) console.warn("[D1Sync] Failed to sync components:", compsRes.reason);
          coreErrors.push(compsRes.reason?.message || "Failed to load inventory");
        }

        if (reqsRes.status === "fulfilled") {
          const reqs = normalizeListResponse(reqsRes.value);
          if (reqs !== null) {
            localStorage.setItem(STORAGE_KEYS.REQUESTS, JSON.stringify(reqs));
          } else if (IS_DEV) {
            console.warn("[D1Sync] Unexpected /api/requests response shape.");
          }
        } else {
          if (IS_DEV) console.warn("[D1Sync] Failed to sync requests:", reqsRes.reason);
          coreErrors.push(reqsRes.reason?.message || "Failed to load requests");
        }

        if (isAuthedNotif) {
          if (notifsRes.status === "fulfilled" && notifsRes.value !== null) {
            const notifications = normalizeListResponse(notifsRes.value);
            if (notifications !== null) {
              localStorage.setItem(STORAGE_KEYS.NOTIFS, JSON.stringify(notifications));
            } else if (IS_DEV) {
              console.warn("[D1Sync] Unexpected /api/notifications response shape.");
            }
          } else if (notifsRes.status === "rejected") {
            if (IS_DEV) console.warn("[D1Sync] Failed to sync notifications:", notifsRes.reason);
            coreErrors.push(notifsRes.reason?.message || "Failed to load notifications");
          }
        }

        // Wave 2: Shared metadata (categories, academic options) + role-specific datasets
        const isFacultyOrAdminRole = currentRole === "faculty" || currentRole === "admin";
        const isAdminRole = currentRole === "admin";
        const shouldRefreshStaticMetadata =
          this.metadataLastFetchedAt === 0 || Date.now() - this.metadataLastFetchedAt > 300_000;
        const [
          categoriesRes,
          academicRes,
          poRes,
          logsRes,
          overviewRes,
          settingsRes,
          stockRes,
          importHistRes,
        ] = await Promise.allSettled([
          shouldRefreshStaticMetadata || this.categoriesCache.length === 0
            ? apiRequest("/api/categories")
            : Promise.resolve(null),
          shouldRefreshStaticMetadata || !this.academicOptionsCache
            ? apiRequest("/api/public/academic-options")
            : Promise.resolve(null),
          isFacultyOrAdminRole ? fetchAllPaginated("/api/purchase-orders") : Promise.resolve(null),
          isAdminRole ? fetchAllPaginated("/api/activity-logs") : Promise.resolve(null),
          isAdminRole ? apiRequest("/api/admin/system-overview") : Promise.resolve(null),
          isFacultyOrAdminRole && (shouldRefreshStaticMetadata || !this.systemSettingsCache)
            ? apiRequest("/api/system-settings")
            : Promise.resolve(null),
          isFacultyOrAdminRole ? this.fetchAllStockEntriesBounded(50, 2) : Promise.resolve(null),
          isFacultyOrAdminRole ? apiRequest("/api/imports/history?page=1&limit=50") : Promise.resolve(null),
        ]);
        if (shouldRefreshStaticMetadata) {
          this.metadataLastFetchedAt = Date.now();
        }

        if (startGeneration !== this.syncGeneration || !this.hasAuthSession()) {
          return;
        }

        if (categoriesRes.status === "fulfilled" && categoriesRes.value) {
          const cats = Array.isArray(categoriesRes.value?.categories)
            ? categoriesRes.value.categories
            : Array.isArray(categoriesRes.value?.items)
              ? categoriesRes.value.items
              : null;
          if (cats) {
            this.categoriesCache = cats.map((c: unknown) => String(c || "").trim()).filter(Boolean);
          }
        } else if (categoriesRes.status === "rejected") {
          coreErrors.push("Failed to load categories");
        }

        if (academicRes.status === "fulfilled" && academicRes.value) {
          this.academicOptionsCache = {
            departments: Array.isArray(academicRes.value.departments) ? academicRes.value.departments : [],
            academicYears: Array.isArray(academicRes.value.academicYears)
              ? academicRes.value.academicYears
              : Array.isArray(academicRes.value.academic_years)
                ? academicRes.value.academic_years
                : [],
            batches: Array.isArray(academicRes.value.batches) ? academicRes.value.batches : [],
          };
        }

        if (isFacultyOrAdminRole) {
          if (poRes.status === "fulfilled") {
            const purchases = normalizeListResponse(poRes.value);
            if (purchases !== null) {
              localStorage.setItem(STORAGE_KEYS.PURCHASES, JSON.stringify(purchases));
            } else if (IS_DEV) {
              console.warn("[D1Sync] Unexpected /api/purchase-orders response shape.");
            }
          } else {
            coreErrors.push("Failed to load purchase orders");
            if (IS_DEV) console.warn("[D1Sync] Failed to sync purchase orders:", poRes.reason);
          }

          if (settingsRes.status === "fulfilled" && settingsRes.value) {
            this.systemSettingsCache = settingsRes.value;
          }

          if (stockRes.status === "fulfilled" && stockRes.value) {
            this.stockEntriesPreviewCache = stockRes.value;
          }

          if (importHistRes.status === "fulfilled" && importHistRes.value) {
            this.importHistoryCache = importHistRes.value;
          }

          if (isAdminRole) {
            if (logsRes.status === "fulfilled") {
              const logs = normalizeListResponse(logsRes.value);
              if (logs !== null) {
                localStorage.setItem(STORAGE_KEYS.LOGS, JSON.stringify(logs));
              } else if (IS_DEV) {
                console.warn("[D1Sync] Unexpected /api/activity-logs response shape.");
              }
            } else {
              coreErrors.push("Failed to load activity logs");
              if (IS_DEV) console.warn("[D1Sync] Failed to sync activity logs:", logsRes.reason);
            }

            if (overviewRes.status === "fulfilled" && overviewRes.value) {
              this.systemOverviewCache = overviewRes.value;
            }
          }
        }

        if (startGeneration !== this.syncGeneration || !this.hasAuthSession()) {
          return;
        }
        this.failedDatasets = [...coreErrors];
        this.lastSyncError = coreErrors.length > 0 ? coreErrors.join("; ") : null;
        if (coreErrors.length === 0) {
          this.hasSyncedOnce = true;
          if (currentRole === "admin" && wasAlreadySynced) {
            invalidateAdminProfilesCache();
          }
          if (typeof window !== "undefined") {
            window.dispatchEvent(
              new CustomEvent("ei_hub_d1_synced", {
                detail: { role: currentRole, at: Date.now() },
              }),
            );
          }
        }
      } catch (e: any) {
        this.lastSyncError = e?.message || "Failed to synchronize with backend";
        if (IS_DEV) {
          console.warn("[D1Sync] Connection to backend failed:", e);
        }
      } finally {
        this.isSyncing = false;
        this.syncPromise = null;
        this.notify();
      }
    })();

    return this.syncPromise;
  }

  public isMockEnabled(): boolean {
    if (import.meta.env.PROD || import.meta.env.MODE === "production") {
      return false;
    }
    return import.meta.env.VITE_ENABLE_MOCK_ENGINE === "true";
  }

  private initStorage() {
    if (!this.isMockEnabled() || !this.hasAuthSession()) {
      localStorage.removeItem(STORAGE_KEYS.COMPONENTS);
      localStorage.removeItem(STORAGE_KEYS.PROFILES);
      localStorage.removeItem(STORAGE_KEYS.REQUESTS);
      localStorage.removeItem(STORAGE_KEYS.LOGS);
      localStorage.removeItem(STORAGE_KEYS.NOTIFS);
      localStorage.removeItem(STORAGE_KEYS.PURCHASES);
      localStorage.removeItem("ei_hub_mock_credentials");
    }
  }

  public subscribe(listener: () => void) {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  public notify() {
    this.listeners.forEach((listener) => listener());
  }

  // --- COMPONENTS ---
  public getComponents(): ComponentItem[] {
    const comps = this.readStoredList<ComponentItem>(STORAGE_KEYS.COMPONENTS);
    const requests = this.getRequests();
    const { byComponentId } = calculateOutstandingStockBreakdown(requests);

    return comps.map((c) => {
      const totalStock = Math.max(0, Number(c.total_stock ?? 0));
      const outstanding = byComponentId.get(c.id) ?? 0;
      const availableStock = Math.max(0, totalStock - outstanding);
      return {
        ...c,
        total_stock: totalStock,
        borrowed_stock: outstanding,
        available_stock: availableStock,
      };
    });
  }

  private upsertStoredItem<T extends { id: string }>(key: string, item: T, prepend = false): void {
    const list = this.readStoredList<T>(key);
    const idx = list.findIndex((x) => x.id === item.id);
    if (idx !== -1) {
      list[idx] = { ...list[idx], ...item };
    } else if (prepend) {
      list.unshift(item);
    } else {
      list.push(item);
    }
    localStorage.setItem(key, JSON.stringify(list));
  }

  private removeStoredItem<T extends { id: string }>(key: string, id: string): T[] {
    const prev = this.readStoredList<T>(key);
    localStorage.setItem(key, JSON.stringify(prev.filter((x) => x.id !== id)));
    return prev;
  }

  public async addComponent(
    comp: Omit<
      ComponentItem,
      "id" | "created_at" | "updated_at" | "borrowed_stock" | "available_stock"
    > & { available_stock?: number },
  ): Promise<ComponentItem> {
    this.requireAuthSession();

    const created = await apiRequest("/api/components", {
      method: "POST",
      body: JSON.stringify(comp),
    });
    if (!created || !created.id) {
      throw new Error("Database did not confirm component creation.");
    }

    this.upsertStoredItem<ComponentItem>(STORAGE_KEYS.COMPONENTS, created as ComponentItem, true);
    this.systemOverviewCache = null;
    this.syncGeneration += 1;
    this.notify();
    void this.syncWithD1(true).catch(() => {});

    return created as ComponentItem;
  }

  public async updateComponent(
    id: string,
    formData: Partial<ComponentItem>,
  ): Promise<void> {
    this.requireAuthSession();

    const updated = await apiRequest(`/api/components/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(formData),
    });

    if (updated && updated.id) {
      this.upsertStoredItem<ComponentItem>(STORAGE_KEYS.COMPONENTS, updated as ComponentItem);
    } else {
      const list = this.getComponents().map((c) => (c.id === id ? { ...c, ...formData } : c));
      localStorage.setItem(STORAGE_KEYS.COMPONENTS, JSON.stringify(list));
    }
    this.syncGeneration += 1;
    this.notify();
    void this.syncWithD1(true).catch(() => {});
  }

  public async setComponentStatus(
    id: string,
    isActive: boolean,
  ): Promise<ComponentItem | null> {
    this.requireAuthSession();

    const prev = this.getComponents();
    const optimistic = prev.map((c) => (c.id === id ? { ...c, is_active: isActive } : c));
    localStorage.setItem(STORAGE_KEYS.COMPONENTS, JSON.stringify(optimistic));
    this.syncGeneration += 1;
    this.notify();

    try {
      const updated = await apiRequest(`/api/components/${encodeURIComponent(id)}/status`, {
        method: "PATCH",
        body: JSON.stringify({ is_active: isActive }),
      });
      if (updated && updated.id) {
        this.upsertStoredItem<ComponentItem>(STORAGE_KEYS.COMPONENTS, updated as ComponentItem);
        this.notify();
      }
      return this.getComponents().find((c) => c.id === id) || null;
    } catch (err) {
      localStorage.setItem(STORAGE_KEYS.COMPONENTS, JSON.stringify(prev));
      this.syncGeneration += 1;
      this.notify();
      throw err;
    }
  }

  public async deleteComponent(id: string): Promise<void> {
    this.requireAuthSession();

    const previousComponents = this.getComponents();
    const nextComponents = previousComponents.filter((c) => c.id !== id);
    localStorage.setItem(STORAGE_KEYS.COMPONENTS, JSON.stringify(nextComponents));
    this.syncGeneration += 1;
    this.notify();

    try {
      await apiRequest(`/api/components/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      this.systemOverviewCache = null;
    } catch (err) {
      // Roll back optimistic removal if backend deletion fails
      localStorage.setItem(STORAGE_KEYS.COMPONENTS, JSON.stringify(previousComponents));
      this.syncGeneration += 1;
      this.notify();
      throw err;
    }
  }

  public async restockComponent(
    componentId: string,
    quantity: number,
    _userId: string,
  ): Promise<void> {
    this.requireAuthSession();
    const comp = this.getComponents().find((c) => c.id === componentId);

    const updated = await apiRequest(`/api/components/${encodeURIComponent(componentId)}`, {
      method: "PUT",
      body: JSON.stringify({
        ...(comp
          ? {
              name: comp.name,
              category: comp.category,
              description: comp.description,
              location: comp.location,
              cabinet: comp.cabinet,
              shelf: comp.shelf,
              unit: comp.unit,
              unit_cost: comp.unit_cost,
            }
          : {}),
        stock_delta: quantity,
      }),
    });

    if (updated && updated.id) {
      this.upsertStoredItem<ComponentItem>(STORAGE_KEYS.COMPONENTS, updated as ComponentItem);
    }
    this.syncGeneration += 1;
    this.notify();
    void this.syncWithD1(true).catch(() => {});
  }

  // --- BORROW REQUESTS ---
  public getRequests(): BorrowRequest[] {
    return this.readStoredList<BorrowRequest>(STORAGE_KEYS.REQUESTS);
  }

  public async submitBorrowRequest(
    studentId: string,
    componentId: string,
    quantity: number,
    purpose: string,
    days: number = 14,
  ): Promise<BorrowRequest> {
    this.requireAuthSession();

    const serverRes = await apiRequest("/api/requests/submit", {
      method: "POST",
      body: JSON.stringify({
        student_id: studentId,
        component_id: componentId,
        quantity,
        notes: purpose,
        days,
      }),
    });
    if (!serverRes || !serverRes.id) {
      throw new Error("Database did not confirm borrow request creation.");
    }

    const createdReq: BorrowRequest = {
      ...(serverRes as Partial<BorrowRequest>),
      id: serverRes.id,
      request_code: serverRes.request_code || serverRes.code || serverRes.id,
      verification_token: serverRes.verification_token,
      student_id: studentId,
      student_name: serverRes.student_name || "",
      student_register_no: serverRes.student_register_no || "",
      student_email: serverRes.student_email || "",
      component_id: componentId,
      component_name: serverRes.component_name || "",
      component_category: serverRes.component_category || "",
      quantity,
      purpose,
      status: serverRes.status || "pending",
      requested_at: serverRes.requested_at || new Date().toISOString(),
      expected_return_at:
        serverRes.expected_return_at ||
        new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString(),
      created_at: serverRes.created_at || new Date().toISOString(),
    };
    this.upsertStoredItem<BorrowRequest>(STORAGE_KEYS.REQUESTS, createdReq, true);
    this.syncGeneration += 1;
    this.notify();
    void this.syncWithD1(true).catch(() => {});

    return createdReq;
  }

  public async submitMultiBorrowRequest(
    studentId: string,
    items: Array<{ component_id: string; quantity: number }>,
    purpose: string,
    days: number = 14,
  ): Promise<BorrowRequest> {
    this.requireAuthSession();
    const serverRes = await apiRequest("/api/requests/submit", {
      method: "POST",
      body: JSON.stringify({
        student_id: studentId,
        items,
        notes: purpose,
        days,
      }),
    });
    if (!serverRes || !serverRes.id) {
      throw new Error("Database did not confirm borrow request creation.");
    }

    const createdReq: BorrowRequest = {
      ...(serverRes as Partial<BorrowRequest>),
      id: serverRes.id,
      request_code: serverRes.request_code || serverRes.code || serverRes.id,
      verification_token: serverRes.verification_token,
      student_id: studentId,
      component_id: items[0]?.component_id || "",
      quantity: items.reduce((acc, it) => acc + it.quantity, 0),
      purpose,
      status: serverRes.status || "pending",
      requested_at: serverRes.requested_at || new Date().toISOString(),
      expected_return_at:
        serverRes.expected_return_at ||
        new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString(),
      created_at: serverRes.created_at || new Date().toISOString(),
    };
    this.upsertStoredItem<BorrowRequest>(STORAGE_KEYS.REQUESTS, createdReq, true);
    this.syncGeneration += 1;
    this.notify();
    void this.syncWithD1(true).catch(() => {});

    return createdReq;
  }

  public async fetchRequestDetail(requestId: string): Promise<BorrowRequest> {
    await this.ensureAuthSession();
    const data = await apiRequest(`/api/requests/${requestId}`);
    if (!data || !data.id) {
      throw new Error("Request details not found.");
    }
    return data as BorrowRequest;
  }

  public async fetchReturnRequests(statusFilter: string = "all", search: string = ""): Promise<BorrowRequest[]> {
    await this.ensureAuthSession();
    const params = new URLSearchParams();
    if (statusFilter && statusFilter !== "all") params.set("status", statusFilter);
    if (search.trim()) params.set("search", search.trim());
    const qs = params.toString();
    const res = await fetchAllPaginated(`/api/return-requests${qs ? `?${qs}` : ""}`);
    const list = normalizeListResponse<BorrowRequest>(res);
    return list ?? [];
  }

  public async approveBorrowRequest(
    requestId: string,
    facultyId: string,
    remark?: string,
    itemDecisions?: Array<{ item_id: string; action: "approve" | "reject"; remarks?: string }>,
  ): Promise<BorrowRequest> {
    this.requireAuthSession();
    const req = this.getRequests().find((r) => r.id === requestId);

    let pdfBase64 = "";
    if (req) {
      try {
        const doc = await generateStudentReceiptPdf(req, false);
        pdfBase64 = doc.output("datauristring").split(",")[1];
      } catch (pdfErr) {
        console.warn(
          "[MockEngine] Failed to generate PDF for email attachment:",
          pdfErr,
        );
      }
    }

    const serverRes = await apiRequest(`/api/requests/${encodeURIComponent(requestId)}/approve`, {
      method: "POST",
      body: JSON.stringify({
        reviewed_by: facultyId,
        notes: remark,
        item_decisions: itemDecisions,
        pdf_base64: pdfBase64 || undefined,
      }),
    });

    const nextReq: BorrowRequest = {
      ...(req || ({ id: requestId } as BorrowRequest)),
      ...(serverRes && typeof serverRes === "object" ? serverRes : {}),
      id: requestId,
      status: (serverRes?.status || "approved") as BorrowRequest["status"],
      approved_at: serverRes?.approved_at || new Date().toISOString(),
      approval_remarks: remark ?? req?.approval_remarks,
    };
    this.upsertStoredItem<BorrowRequest>(STORAGE_KEYS.REQUESTS, nextReq);
    this.syncGeneration += 1;
    this.notify();
    void this.syncWithD1(true).catch(() => {});

    return nextReq;
  }

  public async rejectBorrowRequest(
    requestId: string,
    facultyId: string,
    reason: string,
  ): Promise<BorrowRequest> {
    this.requireAuthSession();
    const req = this.getRequests().find((r) => r.id === requestId);

    const serverRes = await apiRequest(`/api/requests/${encodeURIComponent(requestId)}/reject`, {
      method: "POST",
      body: JSON.stringify({
        reviewed_by: facultyId,
        reject_reason: reason,
        reason,
      }),
    });

    const nextReq: BorrowRequest = {
      ...(req || ({ id: requestId } as BorrowRequest)),
      ...(serverRes && typeof serverRes === "object" ? serverRes : {}),
      id: requestId,
      status: "rejected",
      rejection_reason: reason,
    };
    this.upsertStoredItem<BorrowRequest>(STORAGE_KEYS.REQUESTS, nextReq);
    this.syncGeneration += 1;
    this.notify();
    void this.syncWithD1(true).catch(() => {});

    return nextReq;
  }

  public async requestReturnComponent(
    requestId: string,
    studentId: string,
    condition: string,
    description: string,
    items?: Array<{ request_item_id?: string; component_id: string; quantity: number }>,
  ): Promise<any> {
    this.requireAuthSession();

    try {
      const res = await apiRequest(`/api/requests/${encodeURIComponent(requestId)}/return-request`, {
        method: "POST",
        body: JSON.stringify({
          student_id: studentId,
          condition,
          description,
          notes: description,
          ...(Array.isArray(items) && items.length > 0 ? { items } : {}),
        }),
      });

      const existingReq = this.getRequests().find((r) => r.id === requestId);
      if (existingReq) {
        this.upsertStoredItem<BorrowRequest>(STORAGE_KEYS.REQUESTS, {
          ...existingReq,
          status: (res?.status || "return-pending") as BorrowRequest["status"],
        });
      }
      this.syncGeneration += 1;
      this.notify();
      void this.syncWithD1(true).catch(() => {});
      return res;
    } catch (err: any) {
      const msg = String(err?.message || "").toLowerCase();
      if (msg.includes("timed out") || msg.includes("timeout") || err?.name === "AbortError") {
        // Verify whether the server actually committed the return request before timing out
        await this.syncWithD1(true).catch(() => {});
        const refreshed = this.getRequests().find((r) => r.id === requestId);
        const pendingReturn = refreshed?.return_history?.find(
          (ret) => String(ret.status || "").toLowerCase() === "pending",
        );
        if (pendingReturn || refreshed?.status === "return-pending" || refreshed?.status === "return-requested") {
          this.notify();
          return (
            pendingReturn || {
              id: requestId,
              original_request_id: requestId,
              status: refreshed?.status || "return-pending",
              return_status: "pending",
            }
          );
        }
      }
      throw err;
    }
  }

  public async approvePartialReturn(
    returnId: string,
    remarks: string = "",
    options?: { restock?: boolean; condition?: string },
  ): Promise<void> {
    this.requireAuthSession();
    await apiRequest(`/api/return-requests/${encodeURIComponent(returnId)}/approve`, {
      method: "POST",
      body: JSON.stringify({
        remarks,
        restock: options?.restock,
        condition: options?.condition,
      }),
    });
    this.syncGeneration += 1;
    this.notify();
    void this.syncWithD1(true).catch(() => {});
  }

  public async rejectPartialReturn(returnId: string, remarks: string): Promise<void> {
    this.requireAuthSession();
    await apiRequest(`/api/return-requests/${encodeURIComponent(returnId)}/reject`, {
      method: "POST",
      body: JSON.stringify({ remarks }),
    });
    this.syncGeneration += 1;
    this.notify();
    void this.syncWithD1(true).catch(() => {});
  }

  public async approveReturnRequest(
    requestId: string,
    facultyId: string,
    remarks: string = "",
  ): Promise<void> {
    this.requireAuthSession();

    await apiRequest(`/api/requests/${encodeURIComponent(requestId)}/return-approve`, {
      method: "POST",
      body: JSON.stringify({ reviewed_by: facultyId, remarks }),
    });
    const existingReq = this.getRequests().find((r) => r.id === requestId);
    if (existingReq) {
      this.upsertStoredItem<BorrowRequest>(STORAGE_KEYS.REQUESTS, {
        ...existingReq,
        status: "returned",
        returned_at: new Date().toISOString(),
      });
    }
    this.syncGeneration += 1;
    this.notify();
    void this.syncWithD1(true).catch(() => {});
  }

  public async rejectReturnRequest(
    requestId: string,
    facultyId: string,
    remarks: string,
  ): Promise<void> {
    this.requireAuthSession();

    await apiRequest(`/api/requests/${encodeURIComponent(requestId)}/return-reject`, {
      method: "POST",
      body: JSON.stringify({ reviewed_by: facultyId, remarks }),
    });
    const existingReq = this.getRequests().find((r) => r.id === requestId);
    if (existingReq) {
      this.upsertStoredItem<BorrowRequest>(STORAGE_KEYS.REQUESTS, {
        ...existingReq,
        status: "approved",
        rejection_reason: remarks,
      });
    }
    this.syncGeneration += 1;
    this.notify();
    void this.syncWithD1(true).catch(() => {});
  }

  public async processReturnComponent(
    requestId: string,
    facultyId: string,
    condition: string,
    missingDetails: string,
    damagedDetails: string,
    remarks: string,
  ): Promise<void> {
    this.requireAuthSession();

    await apiRequest(`/api/requests/${encodeURIComponent(requestId)}/return-process`, {
      method: "POST",
      body: JSON.stringify({
        reviewed_by: facultyId,
        status: "returned",
        condition,
        remarks,
        missing_details: missingDetails,
        damaged_details: damagedDetails,
      }),
    });

    const existingReq = this.getRequests().find((r) => r.id === requestId);
    if (existingReq) {
      this.upsertStoredItem<BorrowRequest>(STORAGE_KEYS.REQUESTS, {
        ...existingReq,
        status: "returned",
        returned_at: new Date().toISOString(),
      });
    }
    this.syncGeneration += 1;
    this.notify();
    void this.syncWithD1(true).catch(() => {});
  }

  // --- PROFILES ---
  public getProfiles(): Profile[] {
    return this.readStoredList<Profile>(STORAGE_KEYS.PROFILES);
  }

  public async addProfile(
    profile: Omit<Profile, "id" | "created_at" | "updated_at"> & {
      id?: string;
    },
    password?: string,
  ): Promise<Profile> {
    this.requireAuthSession();

    const payload = {
      ...profile,
      id: profile.id || crypto.randomUUID(),
      password: password,
    };

    const createdRes = await apiRequest("/api/profiles/sync", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (!createdRes || !createdRes.id) {
      throw new Error("Database did not confirm profile creation.");
    }

    this.upsertStoredItem<Profile>(STORAGE_KEYS.PROFILES, createdRes as Profile, true);
    this.syncGeneration += 1;
    this.notify();
    return createdRes as Profile;
  }

  public async updateProfile(
    id: string,
    formData: Partial<Profile>,
  ): Promise<void> {
    this.requireAuthSession();

    const updated = await apiRequest(`/api/profiles/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(formData),
    });
    if (updated && updated.id) {
      this.upsertStoredItem<Profile>(STORAGE_KEYS.PROFILES, updated as Profile);
    } else {
      const list = this.getProfiles().map((p) => (p.id === id ? { ...p, ...formData } : p));
      localStorage.setItem(STORAGE_KEYS.PROFILES, JSON.stringify(list));
    }
    this.syncGeneration += 1;
    this.notify();
  }

  public async deleteProfile(id: string): Promise<void> {
    this.requireAuthSession();
    const prev = this.removeStoredItem<Profile>(STORAGE_KEYS.PROFILES, id);
    this.syncGeneration += 1;
    this.notify();

    try {
      await apiRequest(`/api/profiles/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    } catch (err) {
      localStorage.setItem(STORAGE_KEYS.PROFILES, JSON.stringify(prev));
      this.syncGeneration += 1;
      this.notify();
      throw err;
    }
  }

  // --- PROCUREMENT ---
  public getPurchases(): PurchaseOrder[] {
    return this.readStoredList<PurchaseOrder>(STORAGE_KEYS.PURCHASES);
  }

  public async addPurchaseOrder(
    poData: Record<string, unknown>,
  ): Promise<PurchaseOrder> {
    this.requireAuthSession();

    const res = await apiRequest("/api/purchase-orders", {
      method: "POST",
      body: JSON.stringify(poData),
    });
    if (!res || !res.id) {
      throw new Error("Database did not confirm purchase order creation.");
    }

    this.upsertStoredItem<PurchaseOrder>(STORAGE_KEYS.PURCHASES, res as PurchaseOrder, true);
    this.syncGeneration += 1;
    this.notify();
    void this.syncWithD1(true).catch(() => {});

    return res as PurchaseOrder;
  }

  public async updatePurchaseOrder(
    id: string,
    poData: Partial<PurchaseOrder>,
  ): Promise<void> {
    this.requireAuthSession();

    const updated = await apiRequest(`/api/purchase-orders/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(poData),
    });
    if (updated && updated.id) {
      this.upsertStoredItem<PurchaseOrder>(STORAGE_KEYS.PURCHASES, updated as PurchaseOrder);
    }
    this.syncGeneration += 1;
    this.notify();
    void this.syncWithD1(true).catch(() => {});
  }

  public async deletePurchaseOrder(id: string): Promise<void> {
    this.requireAuthSession();
    const prev = this.removeStoredItem<PurchaseOrder>(STORAGE_KEYS.PURCHASES, id);
    this.syncGeneration += 1;
    this.notify();

    try {
      await apiRequest(`/api/purchase-orders/${encodeURIComponent(id)}`, {
        method: "DELETE",
        timeout: 60000,
      });
      void this.syncWithD1(true).catch(() => {});
    } catch (err) {
      localStorage.setItem(STORAGE_KEYS.PURCHASES, JSON.stringify(prev));
      this.syncGeneration += 1;
      this.notify();
      throw err;
    }
  }

  // --- SYSTEM LOGS ---
  public getLogs(): any[] {
    return this.readStoredList<any>(STORAGE_KEYS.LOGS);
  }

  public logActivity(
    action: string,
    entity_type: string,
    entity_id: string,
    details: any,
    severity: string = "info",
  ) {
    let user_id = "system";
    let user_name = "System";
    
    if (typeof window !== "undefined") {
      const activeUserStr = localStorage.getItem("ei_hub_active_user_profile");
      if (activeUserStr) {
        try {
          const activeUser = JSON.parse(activeUserStr);
          user_id = activeUser.id || "system";
          user_name = activeUser.full_name || activeUser.name || "System";
        } catch (e) {}
      }
    }

    apiRequest("/api/activity-logs", {
      method: "POST",
      body: JSON.stringify({
        user_id,
        user_name,
        action,
        entity_type,
        entity_id,
        details,
        severity,
      }),
    })
      .then(() => this.syncWithD1())
      .catch((err) =>
        console.error("[MockEngine] Failed to log activity on backend:", err),
      );
  }

  // --- NOTIFICATIONS ---
  public getNotifications(userId?: string): NotificationItem[] {
    const list = this.readStoredList<NotificationItem>(STORAGE_KEYS.NOTIFS);
    if (userId) {
      return list.filter((n: any) => n.user_id === userId);
    }
    return list;
  }

  public async markNotificationAsRead(id: string): Promise<void> {
    this.requireAuthSession();
    const prev = this.readStoredList<NotificationItem>(STORAGE_KEYS.NOTIFS);
    localStorage.setItem(
      STORAGE_KEYS.NOTIFS,
      JSON.stringify(prev.map((n) => (n.id === id ? { ...n, is_read: true } : n))),
    );
    this.syncGeneration += 1;
    this.notify();

    try {
      await apiRequest(`/api/notifications/${encodeURIComponent(id)}/read`, {
        method: "PUT",
      });
    } catch (err) {
      localStorage.setItem(STORAGE_KEYS.NOTIFS, JSON.stringify(prev));
      this.syncGeneration += 1;
      this.notify();
      throw err;
    }
  }

  public async markAllNotificationsAsRead(): Promise<void> {
    this.requireAuthSession();
    const prev = this.readStoredList<NotificationItem>(STORAGE_KEYS.NOTIFS);
    localStorage.setItem(
      STORAGE_KEYS.NOTIFS,
      JSON.stringify(prev.map((n) => ({ ...n, is_read: true }))),
    );
    this.syncGeneration += 1;
    this.notify();

    try {
      await apiRequest(`/api/notifications/read-all`, {
        method: "PUT",
      });
    } catch (err) {
      localStorage.setItem(STORAGE_KEYS.NOTIFS, JSON.stringify(prev));
      this.syncGeneration += 1;
      this.notify();
      throw err;
    }
  }

  // --- STATS OVERVIEW ---

  public getSystemStats(): SystemOverviewStats {
    const profiles = this.getProfiles();
    const components = this.getComponents();
    const requests = this.getRequests();
    const purchases = this.getPurchases();

    const totalStudents = profiles.filter((p) => p.role === "student").length;
    const totalFaculty = profiles.filter((p) => p.role === "faculty").length;
    const totalAdmins = profiles.filter((p) => p.role === "admin").length;

    const totalComponents = components.reduce(
      (acc, c) => acc + c.total_stock,
      0,
    );
    const outstandingStock = calculateOutstandingStock(requests);
    const availableStock = Math.max(0, totalComponents - outstandingStock);
    const borrowedStock = outstandingStock;
    const lowStockItemsCount = components.filter(
      (c) => c.available_stock > 0 && c.available_stock <= 5,
    ).length;
    const outOfStockItemsCount = components.filter(
      (c) => c.available_stock === 0,
    ).length;

    const pendingRequestsCount = requests.filter(
      (r) => r.status === "pending",
    ).length;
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
    const activeLoansCount = requests.filter(
      (r) =>
        (r.status === "approved" ||
          r.status === "overdue" ||
          r.status === "partially-returned" ||
          r.status === "return-pending" ||
          r.status === "return-requested" ||
          r.status === "return_requested" ||
          r.status === "return-approved" ||
          r.status === "return-rejected") &&
        !r.returned_at,
    ).length;

    return {
      totalUsers: profiles.length,
      totalStudents,
      totalFaculty,
      totalAdmins,
      totalComponents,
      availableStock,
      borrowedStock,
      outstandingStock,
      lowStockItemsCount,
      outOfStockItemsCount,
      pendingRequestsCount,
      pendingReturnsCount,
      activeLoansCount,
      totalPurchasesCount: purchases.length,
    };
  }
}

export const mockEngine = new MockEngine();
export const dataService = mockEngine;
export const syncEngine = mockEngine;
