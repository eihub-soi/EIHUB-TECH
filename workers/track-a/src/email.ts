import { AppDB } from "./db.ts";
import { recordEmailDeliveryOutcome } from "./ops_monitor.ts";

export interface EmailEnv {
  BREVO_API_KEY?: string;
  BREVO_SENDER_EMAIL?: string;
  OPS_ALERT_EMAIL?: string;
  DISABLE_EMAIL_SENDING?: string;
  ENVIRONMENT?: string;
}

export interface EmailAttachment {
  name: string;
  content: string;
}

export interface SendEmailOptions {
  cc?: string[];
  bcc?: string[];
  attachments?: EmailAttachment[];
  textContent?: string;
  existingLogId?: string;
}

const BREVO_DAILY_CAP = 300;

export async function sendTrackAEmail(
  appDb: AppDB,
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
  const countRow = await appDb.first<{ cnt: number }>(
    "SELECT COUNT(*) AS cnt FROM email_logs WHERE created_at LIKE ? AND status = 'sent'",
    [`${todayPrefix}%`],
  );

  if ((countRow?.cnt ?? 0) >= BREVO_DAILY_CAP) {
    return { sent: false, mode: "sandbox", status: "daily_limit_reached" };
  }

  const id = `eml_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const now = new Date().toISOString();
  const loggedRecipient = toList.join(",").slice(0, 200);

  if (env.DISABLE_EMAIL_SENDING === "true") {
    if (options.existingLogId) {
      await appDb.run(
        "UPDATE email_logs SET status = 'sandbox_logged', created_at = ? WHERE id = ?",
        [now, options.existingLogId],
      );
    } else {
      await appDb.run(
        "INSERT INTO email_logs (id, recipient_email, subject, template_type, status, created_at) VALUES (?, ?, ?, ?, 'sandbox_logged', ?)",
        [id, loggedRecipient, safeSubject, templateType, now],
      );
    }
    return { sent: true, mode: "sandbox", status: "sandbox_logged" };
  }

  if (!env.BREVO_API_KEY) {
    return { sent: false, mode: "live", status: "missing_api_key" };
  }

  const senderEmail = (env.BREVO_SENDER_EMAIL || "").trim();
  if (!senderEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(senderEmail)) {
    return { sent: false, mode: "live", status: "missing_sender_email" };
  }

  const payload: Record<string, unknown> = {
    sender: { name: "EI HUB", email: senderEmail },
    to: toList.map((email) => ({ email })),
    subject: safeSubject,
    htmlContent,
  };
  if (options.textContent) payload.textContent = options.textContent;
  if (options.cc?.length) payload.cc = options.cc.map((email) => ({ email }));
  if (options.bcc?.length) payload.bcc = options.bcc.map((email) => ({ email }));
  if (options.attachments?.length) payload.attachment = options.attachments;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  let resp: Response | null = null;
  let status = "failed_network";
  try {
    resp = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": env.BREVO_API_KEY,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    status = resp.ok ? "sent" : `failed_${resp.status}`;
  } catch (err) {
    status = err instanceof Error && err.name === "AbortError" ? "failed_timeout" : "failed_network";
  } finally {
    clearTimeout(timer);
  }
  if (options.existingLogId) {
    await appDb.run(
      "UPDATE email_logs SET status = ?, created_at = ? WHERE id = ?",
      [status, now, options.existingLogId],
    );
  } else {
    await appDb.run(
      "INSERT INTO email_logs (id, recipient_email, subject, template_type, status, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      [id, loggedRecipient, safeSubject, templateType, status, now],
    );
  }
  const sentOk = Boolean(resp?.ok);
  void recordEmailDeliveryOutcome(env, sentOk, status);
  return { sent: sentOk, mode: "live", status };
}
