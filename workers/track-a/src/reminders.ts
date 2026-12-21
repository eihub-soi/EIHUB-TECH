import { sendTrackAEmail, type EmailEnv } from "./email.ts";
import {
  getStaffRecipientsForDepartment,
  getUserNotificationPrefs,
  notifyUsers,
  type NotificationEnv,
} from "./notifications.ts";
import { TenantScopedDB } from "./tenant.ts";

export const REMINDER_SUBJECT = "Reminder: Return Your Components to EI HUB";

const ELIGIBLE_STATUSES = new Set([
  "approved",
  "overdue",
  "partially-returned",
  "return-rejected",
]);

export interface ReminderRunSummary {
  date_ist: string;
  evaluated: number;
  sent: number;
  skipped_duplicate: number;
  skipped_schedule: number;
  failed: number;
}

/**
 * Format a Date (or timestamp) as YYYY-MM-DD in Asia/Kolkata (IST, UTC+05:30).
 */
export function getIstDateString(now: Date = new Date()): string {
  const istMs = now.getTime() + 330 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

/**
 * Extract the YYYY-MM-DD return date (`To Date: YYYY-MM-DD`) from request notes/purpose,
 * or fall back to an ISO date prefix if provided in `expected_return_at`.
 */
export function extractReturnDateYmd(
  notes?: string | null,
  purpose?: string | null,
  expectedReturnAt?: string | null,
): string | null {
  for (const raw of [notes, purpose]) {
    if (!raw) continue;
    const m = String(raw).match(/(?:^|\r?\n)\s*To Date:\s*(\d{4}-\d{2}-\d{2})\b/i);
    if (m && isValidYmd(m[1])) {
      return m[1];
    }
  }
  if (expectedReturnAt) {
    const m = String(expectedReturnAt).trim().match(/^(\d{4}-\d{2}-\d{2})\b/);
    if (m && isValidYmd(m[1])) {
      return m[1];
    }
  }
  return null;
}

function isValidYmd(ymd: string): boolean {
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function diffDaysYmd(targetYmd: string, baseYmd: string): number {
  const [ty, tm, td] = targetYmd.split("-").map(Number);
  const [by, bm, bd] = baseYmd.split("-").map(Number);
  const targetMs = Date.UTC(ty, tm - 1, td);
  const baseMs = Date.UTC(by, bm - 1, bd);
  return Math.round((targetMs - baseMs) / 86_400_000);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildReminderEmailContent(params: {
  studentName: string;
  studentEmail: string;
  requestCode: string;
  returnDate: string;
  diffDays: number;
  items: Array<{ name: string; quantity: number }>;
}): { html: string; text: string } {
  const { studentName, studentEmail, requestCode, returnDate, diffDays, items } = params;
  const overdueDays = diffDays < 0 ? Math.abs(diffDays) : 0;

  let timingHeadline = "Component Return Reminder";
  let timingNote = `Your borrowed components are due for return on <strong>${escapeHtml(returnDate)}</strong>.`;
  if (diffDays === 3) {
    timingHeadline = "3 Days Remaining Before Return Date";
    timingNote = `This is a friendly reminder that your borrowed components are due back in <strong>3 days</strong> (${escapeHtml(returnDate)}).`;
  } else if (diffDays === 2) {
    timingHeadline = "2 Days Remaining Before Return Date";
    timingNote = `This is a friendly reminder that your borrowed components are due back in <strong>2 days</strong> (${escapeHtml(returnDate)}).`;
  } else if (diffDays === 1) {
    timingHeadline = "1 Day Remaining Before Return Date";
    timingNote = `This is a reminder that your borrowed components are due back <strong>tomorrow</strong> (${escapeHtml(returnDate)}).`;
  } else if (diffDays === 0) {
    timingHeadline = "Final Due-Date Reminder: Return Today";
    timingNote = `Your borrowed components are due for return <strong>today</strong> (${escapeHtml(returnDate)}).`;
  } else if (overdueDays > 0) {
    timingHeadline = `Overdue Notice (${overdueDays} Day${overdueDays === 1 ? "" : "s"} Overdue)`;
    timingNote = `Your borrowed components were due on <strong>${escapeHtml(returnDate)}</strong> and are now <strong>${overdueDays} day${overdueDays === 1 ? "" : "s"} overdue</strong>. Please return them to EI HUB immediately.`;
  }

  const itemRowsHtml = items
    .map(
      (it) =>
        `<tr><td style="padding: 6px 10px; border: 1px solid #E5E7EB;">${escapeHtml(it.name)}</td><td style="padding: 6px 10px; border: 1px solid #E5E7EB; text-align: center; font-weight: 600;">${it.quantity}</td></tr>`,
    )
    .join("");

  const html = `
    <div style="font-family: Arial, sans-serif; color: #111827; max-width: 600px; margin: 0 auto; line-height: 1.55;">
      <div style="background-color: #0B1F4A; color: #FFFFFF; padding: 14px 18px; border-radius: 8px 8px 0 0;">
        <h2 style="margin: 0; font-size: 16px;">EI HUB — ${escapeHtml(timingHeadline)}</h2>
      </div>
      <div style="border: 1px solid #E5E7EB; border-top: none; padding: 18px; border-radius: 0 0 8px 8px;">
        <p style="margin-top: 0;">Dear <strong>${escapeHtml(studentName)}</strong>,</p>
        <p>${timingNote}</p>
        <table style="width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 13px;">
          <tr><td style="padding: 5px 0; color: #4B5565; width: 140px;">Student Name:</td><td style="padding: 5px 0; font-weight: 600;">${escapeHtml(studentName)}</td></tr>
          <tr><td style="padding: 5px 0; color: #4B5565;">Student Email:</td><td style="padding: 5px 0;">${escapeHtml(studentEmail)}</td></tr>
          <tr><td style="padding: 5px 0; color: #4B5565;">Request ID:</td><td style="padding: 5px 0; font-family: monospace; font-weight: 600;">${escapeHtml(requestCode)}</td></tr>
          <tr><td style="padding: 5px 0; color: #4B5565;">Return Date:</td><td style="padding: 5px 0; font-weight: 600;">${escapeHtml(returnDate)}</td></tr>
          ${
            overdueDays > 0
              ? `<tr><td style="padding: 5px 0; color: #DC2626;">Overdue Days:</td><td style="padding: 5px 0; color: #DC2626; font-weight: 700;">${overdueDays} day${overdueDays === 1 ? "" : "s"}</td></tr>`
              : ""
          }
        </table>
        <p style="font-weight: 600; margin-bottom: 6px; font-size: 13px;">Borrowed Components Pending Return:</p>
        <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
          <thead>
            <tr style="background-color: #F6F7F9;">
              <th style="padding: 6px 10px; border: 1px solid #E5E7EB; text-align: left;">Component Name</th>
              <th style="padding: 6px 10px; border: 1px solid #E5E7EB; text-align: center; width: 90px;">Quantity</th>
            </tr>
          </thead>
          <tbody>${itemRowsHtml}</tbody>
        </table>
        <p style="margin-top: 16px; font-size: 13px; color: #4B5565;">
          Please submit your return through the EI HUB Return Portal and hand over the components to the laboratory coordinator.
        </p>
      </div>
    </div>
  `.trim();

  const textLines = [
    `EI HUB — ${timingHeadline}`,
    "",
    `Dear ${studentName},`,
    "",
    diffDays === 3
      ? `Friendly reminder: your borrowed components are due for return in 3 days (${returnDate}).`
      : diffDays === 2
      ? `Friendly reminder: your borrowed components are due for return in 2 days (${returnDate}).`
      : diffDays === 1
        ? `Reminder: your borrowed components are due for return tomorrow (${returnDate}).`
        : diffDays === 0
          ? `Final due-date reminder: your borrowed components are due for return today (${returnDate}).`
          : `Overdue notice: your borrowed components were due on ${returnDate} and are now ${overdueDays} day${overdueDays === 1 ? "" : "s"} overdue.`,
    "",
    `Student Name: ${studentName}`,
    `Student Email: ${studentEmail}`,
    `Request ID: ${requestCode}`,
    `Return Date: ${returnDate}`,
    ...(overdueDays > 0 ? [`Overdue Days: ${overdueDays}`] : []),
    "",
    "Components Pending Return:",
    ...items.map((it) => `- ${it.name} (Qty: ${it.quantity})`),
    "",
    "Please return the borrowed components to EI HUB at the earliest.",
  ];

  return { html, text: textLines.join("\n") };
}

/**
 * Evaluate all active approved/overdue/partially-returned requests and send due/overdue
 * reminder emails via Brevo (`sendTrackAEmail`), preventing duplicate sends on the same IST date.
 */
export async function processComponentReturnReminders(
  db: D1Database,
  env: EmailEnv & NotificationEnv,
  now: Date = new Date(),
): Promise<ReminderRunSummary> {
  const todayIst = getIstDateString(now);
  const summary: ReminderRunSummary = {
    date_ist: todayIst,
    evaluated: 0,
    sent: 0,
    skipped_duplicate: 0,
    skipped_schedule: 0,
    failed: 0,
  };

  // Batch 1: Fetch all active approved/overdue/partially-returned requests with student & fallback component info
  const reqRes = await db
    .prepare(
      `SELECT
        r.id,
        r.tenant_id,
        r.request_code,
        r.student_id,
        r.component_id,
        r.quantity,
        r.status,
        r.notes,
        r.returned_at,
        p.full_name AS student_name,
        p.email AS student_email,
        p.is_active AS student_active,
        c.name AS single_component_name
      FROM requests r
      JOIN profiles p ON p.id = r.student_id AND p.tenant_id = r.tenant_id
      LEFT JOIN components c ON c.id = r.component_id AND c.tenant_id = r.tenant_id
      WHERE LOWER(r.status) IN ('approved', 'overdue', 'partially-returned', 'return-rejected')
        AND r.returned_at IS NULL`,
    )
    .all<{
      id: string;
      tenant_id: string;
      request_code: string | null;
      student_id: string;
      component_id: string;
      quantity: number;
      status: string;
      notes: string | null;
      returned_at: string | null;
      student_name: string | null;
      student_email: string | null;
      student_active: number | boolean;
      single_component_name: string | null;
    }>();

  const candidateRows = (reqRes.results || []).filter(
    (r) =>
      ELIGIBLE_STATUSES.has(String(r.status || "").toLowerCase()) &&
      Boolean(r.student_email) &&
      Number(r.student_active ?? 1) !== 0,
  );
  if (candidateRows.length === 0) {
    return summary;
  }

  // Batch 2: Fetch request_items for all candidate requests (chunked by 80 to stay within SQLite bind limits)
  const itemsByReqId = new Map<string, Array<{ name: string; quantity: number }>>();
  const reqIds = candidateRows.map((r) => r.id);
  for (let i = 0; i < reqIds.length; i += 80) {
    const chunk = reqIds.slice(i, i + 80);
    const placeholders = chunk.map(() => "?").join(",");
    const riRes = await db
      .prepare(
        `SELECT
          ri.request_id,
          ri.requested_qty,
          ri.approved_qty,
          ri.returned_qty,
          ri.status,
          c.name AS component_name
        FROM request_items ri
        LEFT JOIN components c ON c.id = ri.component_id AND c.tenant_id = ri.tenant_id
        WHERE ri.request_id IN (${placeholders})`,
      )
      .bind(...chunk)
      .all<{
        request_id: string;
        requested_qty: number;
        approved_qty: number;
        returned_qty: number;
        status: string;
        component_name: string | null;
      }>()
      .catch(() => ({ results: [] }));

    for (const ri of riRes.results || []) {
      const list = itemsByReqId.get(ri.request_id) || [];
      if (String(ri.status || "").toLowerCase() === "rejected") {
        itemsByReqId.set(ri.request_id, list);
        continue;
      }
      const approved = Number(ri.approved_qty || ri.requested_qty || 0);
      const returned = Number(ri.returned_qty || 0);
      const outstanding = Math.max(0, approved - returned);
      if (outstanding > 0) {
        list.push({
          name: ri.component_name || "Lab Component",
          quantity: outstanding,
        });
      }
      itemsByReqId.set(ri.request_id, list);
    }
  }

  // Batch 3: Fetch already-delivered reminder keys for today (IST) to prevent duplicate sends
  const sentTodayRes = await db
    .prepare(
      "SELECT template_type FROM email_logs WHERE template_type LIKE ? AND status IN ('sent', 'sandbox_logged')",
    )
    .bind(`return_reminder:%:${todayIst}`)
    .all<{ template_type: string }>();
  const alreadySentKeys = new Set((sentTodayRes.results || []).map((r) => r.template_type));

  for (const row of candidateRows) {
    summary.evaluated++;

    const returnDate = extractReturnDateYmd(row.notes, null, null);
    if (!returnDate) {
      summary.skipped_schedule++;
      continue;
    }

    const diffDays = diffDaysYmd(returnDate, todayIst);
    // Schedule: 3 days before (3), 2 days before (2), 1 day before (1), on return date (0), or overdue (< 0)
    if (diffDays > 3) {
      summary.skipped_schedule++;
      continue;
    }

    const itemsFromTable = itemsByReqId.get(row.id);
    const outstandingItems =
      itemsFromTable !== undefined
        ? itemsFromTable
        : Number(row.quantity || 0) > 0
          ? [{ name: row.single_component_name || "Lab Component", quantity: Number(row.quantity || 1) }]
          : [];

    if (outstandingItems.length === 0) {
      summary.skipped_schedule++;
      continue;
    }

    const reminderKey = `return_reminder:${row.id}:${todayIst}`;
    if (alreadySentKeys.has(reminderKey)) {
      summary.skipped_duplicate++;
      continue;
    }

    const studentEmail = String(row.student_email || "").trim().toLowerCase();
    const studentName = String(row.student_name || "Student").trim();
    const requestCode = String(row.request_code || row.id);
    const claimId = `claim_${reminderKey}`;
    const claimTs = now.toISOString();
    const tdb = new TenantScopedDB(row.tenant_id, db);

    // Atomic D1 claim lock prevents duplicate emails during concurrent cron executions
    let claimed = 0;
    try {
      claimed = await tdb.run(
        "INSERT INTO email_logs (id, tenant_id, recipient_email, subject, template_type, status, created_at) VALUES (?, ?, ?, ?, ?, 'sending', ?)",
        [claimId, row.tenant_id, studentEmail, REMINDER_SUBJECT, reminderKey, claimTs],
      );
    } catch {
      // Primary-key collision means another runner already claimed or completed this key
      claimed = 0;
    }
    if (claimed === 0) {
      // Allow atomic retry only if the previous attempt ended in a failed_* status
      claimed = await tdb.run(
        "UPDATE email_logs SET status = 'sending', created_at = ? WHERE id = ? AND tenant_id = ? AND status LIKE 'failed_%'",
        [claimTs, claimId, row.tenant_id],
      );
    }
    if (claimed === 0) {
      alreadySentKeys.add(reminderKey);
      summary.skipped_duplicate++;
      continue;
    }

    const { html, text } = buildReminderEmailContent({
      studentName,
      studentEmail,
      requestCode,
      returnDate,
      diffDays,
      items: outstandingItems,
    });

    const studentPrefs = await getUserNotificationPrefs(env, row.tenant_id, row.student_id);
    if (!studentPrefs.emailUpdates) {
      await tdb.run(
        "UPDATE email_logs SET status = 'skipped_pref' WHERE id = ? AND tenant_id = ? AND status = 'sending'",
        [claimId, row.tenant_id],
      );
    } else {
      const res = await sendTrackAEmail(
        tdb,
        db,
        env,
        studentEmail,
        REMINDER_SUBJECT,
        html,
        reminderKey,
        { textContent: text, existingLogId: claimId },
      );

      if (res.sent) {
        alreadySentKeys.add(reminderKey);
        summary.sent++;
      } else {
        await tdb.run(
          "UPDATE email_logs SET status = ? WHERE id = ? AND tenant_id = ? AND status = 'sending'",
          [`failed_${res.status}`, claimId, row.tenant_id],
        );
        summary.failed++;
      }
    }

    const totalOutstandingQty = outstandingItems.reduce((s, it) => s + Number(it.quantity || 0), 0);
    const primaryItemName =
      outstandingItems.length > 1
        ? `${outstandingItems[0].name} (+${outstandingItems.length - 1} more)`
        : outstandingItems[0]?.name || "Lab Component";
    const isOverdue = diffDays < 0;
    const overdueDays = isOverdue ? Math.abs(diffDays) : 0;
    const studentNotifTitle = isOverdue
      ? `Overdue Return (${overdueDays}d)`
      : diffDays === 0
        ? "Component Due Today"
        : "Upcoming Return Reminder";
    const studentNotifMsg = isOverdue
      ? `Your ${primaryItemName} (${requestCode}) is overdue. Due Date: ${returnDate}. Outstanding quantity: ${totalOutstandingQty}.`
      : diffDays === 0
        ? `Your ${primaryItemName} (${requestCode}) is due for return today. Please return it to the laboratory.`
        : `Reminder: Your ${primaryItemName} (${requestCode}) is due for return on ${returnDate}.`;

    await notifyUsers({
      tdb,
      env,
      tenantId: row.tenant_id,
      recipients: [{ userId: row.student_id, link: `/student/returns?requestId=${encodeURIComponent(row.id)}` }],
      title: studentNotifTitle,
      message: studentNotifMsg,
      type: "warning",
      eventType: isOverdue ? "overdue" : diffDays === 0 ? "due_today" : "due_reminder",
      category: isOverdue ? "overdue" : "due",
      defaultLink: `/student/returns?requestId=${encodeURIComponent(row.id)}`,
      requestId: row.id,
      componentName: primaryItemName,
      dedupKey: `reminder:${row.id}:${todayIst}`,
    });

    if (isOverdue) {
      const stuProf = await tdb
        .getById<{ department?: string | null }>("profiles", row.student_id)
        .catch(() => null);
      const staffRecs = await getStaffRecipientsForDepartment(tdb, row.tenant_id, stuProf?.department);
      if (staffRecs.length > 0) {
        await notifyUsers({
          tdb,
          env,
          tenantId: row.tenant_id,
          recipients: staffRecs.map((s) => ({
            userId: s.id,
            link: s.role === "admin" ? "/admin/outstanding" : "/faculty/outstanding",
          })),
          title: "Overdue Component Alert",
          message: `${studentName} has ${totalOutstandingQty} overdue unit(s) of ${primaryItemName} (${requestCode}, due ${returnDate}).`,
          type: "warning",
          eventType: "overdue",
          category: "overdue",
          defaultLink: "/faculty/outstanding",
          requestId: row.id,
          componentName: primaryItemName,
          dedupKey: `staff_overdue:${row.id}:${todayIst}`,
        });
      }
    }
  }

  return summary;
}
