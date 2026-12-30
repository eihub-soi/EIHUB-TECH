import { cleanupOldFirestoreAuditLogs, parseServiceAccount } from "./firebase_admin.ts";
import { getIstDateString } from "./reminders.ts";

export interface CleanupEnv {
  NOTIFICATION_RETENTION_DAYS?: string;
  EMAIL_LOG_RETENTION_DAYS?: string;
  OTP_RETENTION_DAYS?: string;
  AUDIT_LOG_RETENTION_DAYS?: string;
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
}

export interface D1CleanupSummary {
  edge_nonces_deleted: number;
  notifications_deleted: number;
  email_logs_deleted: number;
  otp_verifications_deleted: number;
  audit_logs_deleted: number;
  firestore_audit_logs_deleted: number;
  errors: Record<string, string>;
  retention: {
    notification_days: number;
    email_log_days: number;
    otp_days: number;
    audit_log_days: number;
  };
}

const DEFAULT_RETENTION_DAYS = 30;

function parseRetentionDays(raw: string | undefined, fallback = DEFAULT_RETENTION_DAYS, min = 1): number {
  const n = Number.parseInt(String(raw ?? "").trim(), 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n < min ? min : n;
}

/**
 * Runs scheduled 30-day UTC retention cleanup across operational D1 tables.
 * Each table runs independently so a failure on one table does not block others.
 * Preserves younger-than-30d records, in-flight email_logs ('sending'),
 * today's UTC/IST reminder deduplication rows, valid/younger-than-30d OTPs, and recent audit_logs.
 */
export async function runScheduledD1Cleanup(
  db: D1Database,
  env: CleanupEnv,
  nowDate: Date = new Date(),
): Promise<D1CleanupSummary> {
  const nowMs = nowDate.getTime();
  const nowSec = Math.floor(nowMs / 1000);
  const nowIso = nowDate.toISOString();
  const todayUtc = nowIso.slice(0, 10);
  const todayIst = getIstDateString(nowDate);

  const notificationDays = parseRetentionDays(env.NOTIFICATION_RETENTION_DAYS, DEFAULT_RETENTION_DAYS, 1);
  const emailLogDays = parseRetentionDays(env.EMAIL_LOG_RETENTION_DAYS, DEFAULT_RETENTION_DAYS, 2);
  const otpDays = parseRetentionDays(env.OTP_RETENTION_DAYS, DEFAULT_RETENTION_DAYS, 1);
  const auditLogDays = parseRetentionDays(env.AUDIT_LOG_RETENTION_DAYS, DEFAULT_RETENTION_DAYS, 1);

  const notifCutoffIso = new Date(nowMs - notificationDays * 86_400_000).toISOString();
  const emailCutoffIso = new Date(nowMs - emailLogDays * 86_400_000).toISOString();
  const otpCutoffIso = new Date(nowMs - otpDays * 86_400_000).toISOString();
  const auditCutoffIso = new Date(nowMs - auditLogDays * 86_400_000).toISOString();

  const summary: D1CleanupSummary = {
    edge_nonces_deleted: 0,
    notifications_deleted: 0,
    email_logs_deleted: 0,
    otp_verifications_deleted: 0,
    audit_logs_deleted: 0,
    firestore_audit_logs_deleted: 0,
    errors: {},
    retention: {
      notification_days: notificationDays,
      email_log_days: emailLogDays,
      otp_days: otpDays,
      audit_log_days: auditLogDays,
    },
  };

  const runTable = async (
    key: "edge_nonces" | "notifications" | "email_logs" | "otp_verifications" | "audit_logs",
    fn: () => Promise<D1Result>,
  ): Promise<number> => {
    try {
      const res = await fn();
      return Number(res?.meta?.changes ?? 0);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      summary.errors[key] = msg;
      console.error(`[D1Cleanup] ${key} failed:`, msg);
      return 0;
    }
  };

  summary.edge_nonces_deleted = await runTable("edge_nonces", () =>
    db.prepare("DELETE FROM edge_nonces WHERE expires_at < ?").bind(nowSec).run(),
  );

  summary.notifications_deleted = await runTable("notifications", () =>
    db.prepare("DELETE FROM notifications WHERE created_at < ?").bind(notifCutoffIso).run(),
  );

  summary.email_logs_deleted = await runTable("email_logs", () =>
    db
      .prepare(
        `DELETE FROM email_logs
         WHERE status != 'sending'
           AND created_at < ?
           AND created_at NOT LIKE ?
           AND template_type NOT LIKE ?`,
      )
      .bind(emailCutoffIso, `${todayUtc}%`, `rem:%:${todayIst}:%`)
      .run(),
  );

  summary.otp_verifications_deleted = await runTable("otp_verifications", () =>
    db
      .prepare(
        `DELETE FROM otp_verifications
         WHERE created_at < ?
           AND (is_used = 1 OR expires_at < ?)`,
      )
      .bind(otpCutoffIso, nowIso)
      .run(),
  );

  summary.audit_logs_deleted = await runTable("audit_logs", () =>
    db.prepare("DELETE FROM audit_logs WHERE created_at < ?").bind(auditCutoffIso).run(),
  );

  if (env.FIREBASE_PROJECT_ID && env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      const sa = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_JSON);
      if (sa) {
        const fsRes = await cleanupOldFirestoreAuditLogs(env.FIREBASE_PROJECT_ID, sa, auditCutoffIso);
        summary.firestore_audit_logs_deleted = fsRes.deleted;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      summary.errors.firestore_audit_logs = msg;
      console.error("[D1Cleanup] firestore_audit_logs failed:", msg);
    }
  }

  console.log("[D1Cleanup]", JSON.stringify(summary));
  return summary;
}
