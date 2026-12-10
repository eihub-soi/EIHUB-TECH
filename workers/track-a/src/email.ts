import { TenantScopedDB } from "./tenant.ts";

export interface EmailEnv {
  BREVO_API_KEY?: string;
  BREVO_SENDER_EMAIL?: string;
  DISABLE_EMAIL_SENDING?: string;
}

export interface EmailAttachment {
  name: string;
  content: string;
}

export interface SendEmailOptions {
  cc?: string[];
  bcc?: string[];
  attachments?: EmailAttachment[];
}

const BREVO_DAILY_CAP = 300;

export async function sendTrackAEmail(
  tdb: TenantScopedDB,
  db: D1Database,
  env: EmailEnv,
  toEmail: string | string[],
  subject: string,
  htmlContent: string,
  templateType = "notification",
  options: SendEmailOptions = {},
): Promise<{ sent: boolean; mode: "sandbox" | "live"; status: string }> {
  const toList = (Array.isArray(toEmail) ? toEmail : [toEmail]).map((e) => e.trim()).filter(Boolean);
  const safeSubject = subject.replace(/[\r\n]+/g, " ").trim().slice(0, 200);
  const todayPrefix = new Date().toISOString().slice(0, 10);
  const countRow = await db
    .prepare("SELECT COUNT(*) AS cnt FROM email_logs WHERE created_at LIKE ? AND status = 'sent'")
    .bind(`${todayPrefix}%`)
    .first<{ cnt: number }>();

  if ((countRow?.cnt ?? 0) >= BREVO_DAILY_CAP) {
    return { sent: false, mode: "sandbox", status: "daily_limit_reached" };
  }

  const id = `eml_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const now = new Date().toISOString();
  const loggedRecipient = toList.join(",").slice(0, 200);

  if (env.DISABLE_EMAIL_SENDING === "true" || !env.BREVO_API_KEY) {
    await tdb.run(
      "INSERT INTO email_logs (id, tenant_id, recipient_email, subject, template_type, status, created_at) VALUES (?, ?, ?, ?, ?, 'sandbox_logged', ?)",
      [id, tdb.tenantId, loggedRecipient, safeSubject, templateType, now],
    );
    return { sent: true, mode: "sandbox", status: "sandbox_logged" };
  }

  const senderEmail = (env.BREVO_SENDER_EMAIL || "").trim();
  if (!senderEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(senderEmail)) {
    return { sent: false, mode: "live", status: "missing_sender_email" };
  }

  const payload: Record<string, unknown> = {
    sender: { name: "EI HUB TECH", email: senderEmail },
    to: toList.map((email) => ({ email })),
    subject: safeSubject,
    htmlContent,
  };
  if (options.cc?.length) payload.cc = options.cc.map((email) => ({ email }));
  if (options.bcc?.length) payload.bcc = options.bcc.map((email) => ({ email }));
  if (options.attachments?.length) payload.attachment = options.attachments;

  const resp = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": env.BREVO_API_KEY,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify(payload),
  });

  const status = resp.ok ? "sent" : `failed_${resp.status}`;
  await tdb.run(
    "INSERT INTO email_logs (id, tenant_id, recipient_email, subject, template_type, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [id, tdb.tenantId, loggedRecipient, safeSubject, templateType, status, now],
  );
  return { sent: resp.ok, mode: "live", status };
}
