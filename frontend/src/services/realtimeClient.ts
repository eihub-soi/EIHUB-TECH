import { apiRequest } from "../utils/api";
import { invalidateAdminProfilesCache } from "./adminProfilesCache";

export type RealtimeTopic =
  | "inventory"
  | "requests"
  | "returns"
  | "users"
  | "purchases"
  | "stock_entries"
  | "academic"
  | "settings"
  | "notifications"
  | "dashboard"
  | "reports"
  | "imports";

export interface RealtimeEventPayload {
  seq?: number;
  id: string;
  event_type: string;
  entity: string;
  entity_id?: string;
  created_at?: string;
}

const ACTIVE_POLL_MS = 2500;
const HIDDEN_POLL_MS = 20000;
const MAX_BACKOFF_MS = 30000;
const BC_CHANNEL_NAME = "ei_hub_realtime_v1";

function mapEntityToTopics(entity: string): RealtimeTopic[] {
  switch (entity) {
    case "component":
    case "category":
    case "unit":
      return ["inventory", "dashboard", "reports"];
    case "request":
      return ["requests", "inventory", "dashboard", "notifications", "reports"];
    case "return":
      return ["returns", "requests", "inventory", "dashboard", "notifications", "reports"];
    case "purchase":
      return ["purchases", "inventory", "stock_entries", "dashboard", "reports"];
    case "stock_entry":
      return ["stock_entries", "inventory", "dashboard", "reports"];
    case "import":
      return ["imports", "inventory", "purchases", "stock_entries", "users", "dashboard"];
    case "profile":
      return ["users", "dashboard", "reports"];
    case "department":
    case "academic_year":
    case "batch":
      return ["academic", "users", "settings", "dashboard"];
    case "settings":
      return ["settings", "dashboard"];
    case "notification":
      return ["notifications"];
    default:
      return ["dashboard"];
  }
}

type TopicListener = (topics: Set<RealtimeTopic>) => void;

class RealtimeClient {
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private sinceSeq = 0;
  private backoffMs = ACTIVE_POLL_MS;
  private seenIds = new Set<string>();
  private seenOrder: string[] = [];
  private listeners = new Set<TopicListener>();
  private bc: BroadcastChannel | null = null;
  private onSyncNeeded: ((topics: Set<RealtimeTopic>) => void) | null = null;
  private visibilityHandler: (() => void) | null = null;
  private onlineHandler: (() => void) | null = null;
  private focusHandler: (() => void) | null = null;
  private localMutationHandler: ((ev: Event) => void) | null = null;
  private inFlight = false;

  public configureSyncHandler(handler: (topics: Set<RealtimeTopic>) => void): void {
    this.onSyncNeeded = handler;
  }

  public start(): void {
    if (typeof window === "undefined" || this.running) return;
    this.running = true;
    this.backoffMs = ACTIVE_POLL_MS;

    if (typeof BroadcastChannel !== "undefined" && !this.bc) {
      try {
        this.bc = new BroadcastChannel(BC_CHANNEL_NAME);
        this.bc.onmessage = (ev) => {
          const msg = ev.data as { id?: string; entity?: string; event_type?: string } | null;
          if (!msg?.id || !msg?.entity) return;
          this.processEvents([
            {
              id: msg.id,
              entity: msg.entity,
              event_type: msg.event_type || "local.mutation",
            },
          ]);
        };
      } catch {
        this.bc = null;
      }
    }

    this.visibilityHandler = () => {
      if (document.visibilityState === "visible") {
        this.backoffMs = ACTIVE_POLL_MS;
        this.scheduleNext(150);
      }
    };
    this.onlineHandler = () => {
      this.backoffMs = ACTIVE_POLL_MS;
      this.scheduleNext(150);
    };
    this.focusHandler = () => {
      this.backoffMs = ACTIVE_POLL_MS;
      this.scheduleNext(200);
    };
    this.localMutationHandler = (ev: Event) => {
      const url = String((ev as CustomEvent<{ url?: string }>).detail?.url || "");
      const entity = url.includes("/components")
        ? "component"
        : url.includes("/categories")
          ? "category"
          : url.includes("/units")
            ? "unit"
            : url.includes("/requests")
              ? "request"
              : url.includes("/return-requests")
                ? "return"
                : url.includes("/purchase-orders")
                  ? "purchase"
                  : url.includes("/stock-entries")
                    ? "stock_entry"
                    : url.includes("/profiles")
                      ? "profile"
                      : url.includes("/departments")
                        ? "department"
                        : url.includes("/academic-years")
                          ? "academic_year"
                          : url.includes("/batches")
                            ? "batch"
                            : url.includes("/settings")
                              ? "settings"
                              : url.includes("/imports")
                                ? "import"
                                : url.includes("/notifications")
                                  ? "notification"
                                  : "system";
      this.notifyLocalMutation(entity);
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.visibilityHandler);
    }
    window.addEventListener("online", this.onlineHandler);
    window.addEventListener("focus", this.focusHandler);
    window.addEventListener("ei_hub_local_mutation", this.localMutationHandler);

    this.scheduleNext(400);
  }

  public stop(): void {
    this.running = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.bc) {
      try {
        this.bc.close();
      } catch {}
      this.bc = null;
    }
    if (this.visibilityHandler && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.visibilityHandler);
      this.visibilityHandler = null;
    }
    if (this.onlineHandler && typeof window !== "undefined") {
      window.removeEventListener("online", this.onlineHandler);
      this.onlineHandler = null;
    }
    if (this.focusHandler && typeof window !== "undefined") {
      window.removeEventListener("focus", this.focusHandler);
      this.focusHandler = null;
    }
    if (this.localMutationHandler && typeof window !== "undefined") {
      window.removeEventListener("ei_hub_local_mutation", this.localMutationHandler);
      this.localMutationHandler = null;
    }
    this.sinceSeq = 0;
    this.seenIds.clear();
    this.seenOrder = [];
  }

  public subscribe(topics: RealtimeTopic[], callback: () => void): () => void {
    const topicSet = new Set(topics);
    const wrapped: TopicListener = (incoming) => {
      for (const t of incoming) {
        if (topicSet.has(t)) {
          callback();
          return;
        }
      }
    };
    this.listeners.add(wrapped);
    return () => {
      this.listeners.delete(wrapped);
    };
  }

  public notifyLocalMutation(entity: string, eventType = "local.mutation"): void {
    const id = `loc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    if (this.bc) {
      try {
        this.bc.postMessage({ id, entity, event_type: eventType });
      } catch {}
    }
    this.processEvents([{ id, entity, event_type: eventType }]);
  }

  private markSeen(id: string): boolean {
    if (this.seenIds.has(id)) return false;
    this.seenIds.add(id);
    this.seenOrder.push(id);
    if (this.seenOrder.length > 250) {
      const oldest = this.seenOrder.shift();
      if (oldest) this.seenIds.delete(oldest);
    }
    return true;
  }

  private processEvents(events: RealtimeEventPayload[]): void {
    const topics = new Set<RealtimeTopic>();
    let hasNew = false;

    for (const ev of events) {
      if (typeof ev.seq === "number" && ev.seq > this.sinceSeq) {
        this.sinceSeq = ev.seq;
      }
      if (!ev.id || !this.markSeen(ev.id)) continue;
      hasNew = true;
      for (const t of mapEntityToTopics(ev.entity)) {
        topics.add(t);
      }
    }

    if (!hasNew || topics.size === 0) return;

    if (topics.has("users")) {
      invalidateAdminProfilesCache();
    }

    this.onSyncNeeded?.(topics);
    for (const listener of this.listeners) {
      try {
        listener(topics);
      } catch {}
    }
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) return;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.timer = setTimeout(() => {
      void this.pollOnce();
    }, delayMs);
  }

  private async pollOnce(): Promise<void> {
    if (!this.running || this.inFlight) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      this.scheduleNext(HIDDEN_POLL_MS);
      return;
    }

    this.inFlight = true;
    try {
      const data = (await apiRequest(`/api/realtime/events?since=${this.sinceSeq}`, {
        silent: true,
      } as any)) as { latest_seq?: number; events?: RealtimeEventPayload[] } | null;

      if (data && typeof data.latest_seq === "number" && data.latest_seq > this.sinceSeq) {
        if (this.sinceSeq === 0 && (!data.events || data.events.length === 0)) {
          this.sinceSeq = data.latest_seq;
        }
      }
      if (data && Array.isArray(data.events) && data.events.length > 0) {
        this.processEvents(data.events);
      }

      const isHidden = typeof document !== "undefined" && document.visibilityState === "hidden";
      this.backoffMs = isHidden ? HIDDEN_POLL_MS : ACTIVE_POLL_MS;
      this.scheduleNext(this.backoffMs);
    } catch {
      this.backoffMs = Math.min(MAX_BACKOFF_MS, Math.max(ACTIVE_POLL_MS, this.backoffMs * 2));
      this.scheduleNext(this.backoffMs);
    } finally {
      this.inFlight = false;
    }
  }
}

export const realtimeClient = new RealtimeClient();
