import { AppDB } from "./db.ts";

export type RealtimeScope = "all" | "staff" | "user";

export interface RealtimeEventRecord {
  seq: number;
  id: string;
  event_type: string;
  entity: string;
  entity_id: string;
  target_scope: RealtimeScope;
  target_user_id: string;
  actor_id: string;
  created_at: string;
}

const ensuredRealtimeDb = new WeakSet<object>();

export async function ensureRealtimeEventsTable(appDb: AppDB): Promise<void> {
  if (ensuredRealtimeDb.has(appDb as unknown as object)) return;
  await appDb.run(
    `CREATE TABLE IF NOT EXISTS realtime_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      entity TEXT NOT NULL,
      entity_id TEXT NOT NULL DEFAULT '',
      target_scope TEXT NOT NULL DEFAULT 'staff',
      target_user_id TEXT NOT NULL DEFAULT '',
      actor_id TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )`,
  );
  await appDb
    .run(
      "CREATE INDEX IF NOT EXISTS idx_realtime_events_seq_scope ON realtime_events (seq, target_scope, target_user_id)",
    )
    .catch(() => 0);
  ensuredRealtimeDb.add(appDb as unknown as object);
}

export async function publishRealtimeEvent(
  appDb: AppDB,
  params: {
    eventType: string;
    entity: string;
    entityId?: string | null;
    targetScope: RealtimeScope;
    targetUserId?: string | null;
    actorId?: string | null;
  },
): Promise<void> {
  try {
    await ensureRealtimeEventsTable(appDb);
    const id = `evt_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const nowIso = new Date().toISOString();
    await appDb.run(
      `INSERT INTO realtime_events (id, event_type, entity, entity_id, target_scope, target_user_id, actor_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        String(params.eventType || "updated").slice(0, 80),
        String(params.entity || "system").slice(0, 48),
        String(params.entityId || "").slice(0, 120),
        params.targetScope,
        String(params.targetUserId || "").slice(0, 120),
        String(params.actorId || "").slice(0, 120),
        nowIso,
      ],
    );

    if (Math.random() < 0.05) {
      await appDb
        .run(
          "DELETE FROM realtime_events WHERE seq < (SELECT COALESCE(MAX(seq), 0) - 250 FROM realtime_events)",
        )
        .catch(() => 0);
    }
  } catch (err) {
    console.warn("[Realtime] publishRealtimeEvent failed:", err instanceof Error ? err.message : String(err));
  }
}

export async function fetchRealtimeEventsForUser(
  appDb: AppDB,
  user: { id: string; role: string },
  sinceSeq: number,
): Promise<{ latest_seq: number; events: RealtimeEventRecord[] }> {
  await ensureRealtimeEventsTable(appDb);
  const headRow = await appDb
    .first<{ max_seq: number }>("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM realtime_events")
    .catch(() => null);
  const latestSeq = Number(headRow?.max_seq ?? 0);

  if (!Number.isFinite(sinceSeq) || sinceSeq <= 0 || sinceSeq >= latestSeq) {
    return { latest_seq: latestSeq, events: [] };
  }

  const isStaff = user.role === "admin" || user.role === "faculty";
  const rows = isStaff
    ? await appDb.all<RealtimeEventRecord>(
        `SELECT seq, id, event_type, entity, entity_id, target_scope, target_user_id, actor_id, created_at
         FROM realtime_events
         WHERE seq > ? AND (target_scope IN ('all', 'staff') OR target_user_id = ?)
         ORDER BY seq ASC
         LIMIT 50`,
        [sinceSeq, user.id],
      )
    : await appDb.all<RealtimeEventRecord>(
        `SELECT seq, id, event_type, entity, entity_id, target_scope, target_user_id, actor_id, created_at
         FROM realtime_events
         WHERE seq > ? AND (target_scope = 'all' OR target_user_id = ?)
         ORDER BY seq ASC
         LIMIT 50`,
        [sinceSeq, user.id],
      );

  return {
    latest_seq: rows.length > 0 ? Math.max(latestSeq, Number(rows[rows.length - 1].seq)) : latestSeq,
    events: rows,
  };
}

/**
 * Derive a safe, role-scoped realtime event descriptor from an authenticated mutation route.
 */
export function inferRealtimeEventFromRoute(
  path: string,
  method: string,
  userId: string,
): {
  eventType: string;
  entity: string;
  entityId: string;
  targetScope: RealtimeScope;
  targetUserId: string;
} | null {
  const m = method.toUpperCase();
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(m)) return null;

  if (path === "/api/components" || path.startsWith("/api/components/")) {
    const id = path.slice("/api/components/".length).split("/")[0] || "";
    return {
      eventType: path.endsWith("/enable")
        ? "component.enabled"
        : path.endsWith("/disable")
          ? "component.disabled"
          : m === "POST"
            ? "component.created"
            : m === "DELETE"
              ? "component.deleted"
              : "component.updated",
      entity: "component",
      entityId: id,
      targetScope: "all",
      targetUserId: "",
    };
  }

  if (path === "/api/categories" || path.startsWith("/api/categories/")) {
    return { eventType: "category.changed", entity: "category", entityId: "", targetScope: "all", targetUserId: "" };
  }
  if (path === "/api/units" || path.startsWith("/api/units/")) {
    return { eventType: "unit.changed", entity: "unit", entityId: "", targetScope: "all", targetUserId: "" };
  }
  if (path === "/api/departments" || path.startsWith("/api/departments/")) {
    return { eventType: "department.changed", entity: "department", entityId: "", targetScope: "all", targetUserId: "" };
  }
  if (path === "/api/academic-years" || path.startsWith("/api/academic-years/")) {
    return { eventType: "academic_year.changed", entity: "academic_year", entityId: "", targetScope: "all", targetUserId: "" };
  }
  if (path === "/api/batches" || path.startsWith("/api/batches/")) {
    return { eventType: "batch.changed", entity: "batch", entityId: "", targetScope: "all", targetUserId: "" };
  }
  if (path === "/api/settings" || path === "/api/system-settings") {
    return { eventType: "settings.changed", entity: "settings", entityId: "", targetScope: "all", targetUserId: "" };
  }
  if (path === "/api/purchase-orders" || path.startsWith("/api/purchase-orders/")) {
    return { eventType: "purchase.changed", entity: "purchase", entityId: "", targetScope: "all", targetUserId: "" };
  }
  if (path === "/api/stock-entries" || path.startsWith("/api/stock-entries/")) {
    return { eventType: "stock_entry.changed", entity: "stock_entry", entityId: "", targetScope: "all", targetUserId: "" };
  }
  if (
    path.startsWith("/api/imports/") ||
    path.startsWith("/api/admin/components/import/") ||
    path.startsWith("/api/purchases/import/")
  ) {
    return { eventType: "import.changed", entity: "import", entityId: "", targetScope: "all", targetUserId: "" };
  }

  if (path === "/api/requests" || path.startsWith("/api/requests/")) {
    const id = path.slice("/api/requests/".length).split("/")[0] || "";
    const isReturnSubroute =
      path.endsWith("/return") ||
      path.endsWith("/return-request") ||
      path.endsWith("/return-approve") ||
      path.endsWith("/return-reject") ||
      path.endsWith("/return-process");
    return {
      eventType: path.endsWith("/approve")
        ? "request.approved"
        : path.endsWith("/reject")
          ? "request.rejected"
          : path.endsWith("/return-approve")
            ? "return.approved"
            : path.endsWith("/return-reject")
              ? "return.rejected"
              : path.endsWith("/return-process")
                ? "return.processed"
                : isReturnSubroute
                  ? "return.submitted"
                  : "request.changed",
      entity: isReturnSubroute ? "return" : "request",
      entityId: id,
      targetScope: "staff",
      targetUserId: userId,
    };
  }
  if (path.startsWith("/api/return-requests/")) {
    const id = path.slice("/api/return-requests/".length).split("/")[0] || "";
    return {
      eventType: path.endsWith("/approve") ? "return.approved" : path.endsWith("/reject") ? "return.rejected" : "return.changed",
      entity: "return",
      entityId: id,
      targetScope: "staff",
      targetUserId: userId,
    };
  }

  if (path.startsWith("/api/batches/")) {
    const id = path.slice("/api/batches/".length).split("/")[0] || "";
    return {
      eventType: "profile.changed",
      entity: "profile",
      entityId: id,
      targetScope: "staff",
      targetUserId: userId,
    };
  }

  if (
    path === "/api/profiles/sync" ||
    path.startsWith("/api/profiles/") ||
    path.startsWith("/api/account-deletions/")
  ) {
    const id = path.startsWith("/api/profiles/") ? path.slice("/api/profiles/".length).split("/")[0] : "";
    return {
      eventType: "profile.changed",
      entity: "profile",
      entityId: id === "sync" ? userId : id,
      targetScope: "staff",
      targetUserId: id && id !== "sync" ? id : userId,
    };
  }

  if ((path.startsWith("/api/notifications/") && path.endsWith("/read")) || path === "/api/notifications/read-all") {
    return {
      eventType: "notification.read",
      entity: "notification",
      entityId: "",
      targetScope: "user",
      targetUserId: userId,
    };
  }

  return null;
}
