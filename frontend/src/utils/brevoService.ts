import { toast } from "sonner";
import { apiRequest } from "./api";
import { formatDateOnly } from "./timestamp";

/**
 * Sends a 6-digit OTP verification email to the user via backend.
 */
export const sendBrevoOtp = async (
  email: string,
  code?: string,
): Promise<void> => {
  try {
    await apiRequest(`/api/auth/otp`, {
      method: "POST",
      body: JSON.stringify({ email, ...(code ? { code } : {}) }),
    });
    console.log("[Brevo Tech] OTP email successfully dispatched via backend!");
  } catch (error: any) {
    console.error("[Brevo Error Response]", error);
    throw new Error(error.message || "Failed to send OTP email.");
  }
};

export interface OtpVerifyError extends Error {
  status?: number;
  code?: string;
}

/**
 * Verifies a 6-digit OTP code against server-stored cryptographic hash.
 */
export const verifyBrevoOtp = async (
  email: string,
  code: string,
): Promise<boolean> => {
  try {
    const res = await apiRequest(`/api/auth/otp/verify`, {
      method: "POST",
      body: JSON.stringify({ email, code }),
    });
    return Boolean(res && (res.success === true || res.status === "success"));
  } catch (error: any) {
    console.error("[Brevo OTP Verify Error]", error);
    const wrapped = new Error(
      error?.data?.message || error?.message || "Invalid or expired OTP code.",
    ) as OtpVerifyError;
    wrapped.status = typeof error?.status === "number" ? error.status : undefined;
    wrapped.code = typeof error?.data?.code === "string" ? error.data.code : undefined;
    throw wrapped;
  }
};

/**
 * The backend handles borrowing alerts directly in /approve, /reject, /submit endpoints.
 * This is left here as a no-op just in case it's still called synchronously.
 */
export const sendBrevoAlertAndPdf = async (
  email: string,
  request: any,
  status: "approved" | "rejected" | "pending" | "returned" | "reminder",
  pdfBase64?: string,
): Promise<void> => {
  console.log(`[Brevo Tech] Email alert for ${status} is handled by the backend.`);
  return;
};

/**
 * Sends an inventory report email via backend.
 */
export const sendBrevoReportEmail = async (
  email: string,
  pdfBase64: string,
  reportType: string = "Inventory Report",
): Promise<void> => {
  try {
    const dateSlug = new Date().toISOString().slice(0, 10);
    const safeName = `${reportType.replace(/\s+/g, "_")}_${dateSlug}.pdf`;
    await apiRequest(`/api/admin/reports/email-pdf`, {
      method: "POST",
      body: JSON.stringify({
        report_type: reportType,
        to: [email],
        subject: `EI HUB ${reportType} (${dateSlug})`,
        message: `Please find attached the ${reportType} generated on ${dateSlug}.`,
        attachments: pdfBase64 ? [{ name: safeName, content: pdfBase64 }] : undefined,
      }),
    });
    toast.success("Report emailed successfully!");
  } catch (error) {
    console.error("[Brevo Error]", error);
    toast.error("Failed to email report.");
  }
};

/**
 * Sends a consolidated return reminder via backend.
 */
export const sendBrevoConsolidatedReminder = async (
  email: string,
  studentName: string,
  items: any[],
): Promise<void> => {
  // Reminders are triggered by the cron job on the backend. No-op here.
  console.log(`[Brevo Tech] Reminders are handled by the backend cron job.`);
};

/**
 * Sends a password reset link to the user via backend.
 */
export const sendBrevoPasswordReset = async (
  email: string,
  token: string,
): Promise<void> => {
  // Handled by sendBrevoPasswordResetLink below
};

export const sendBrevoPasswordResetLink = async (
  email: string,
  name?: string,
  link?: string,
): Promise<void> => {
  try {
    await apiRequest(`/api/auth/reset-link`, {
      method: "POST",
      body: JSON.stringify({ email }),
    });
    console.log("[Brevo Tech] Password reset email successfully dispatched via backend!");
  } catch (error: any) {
    console.error("[Brevo Error Response]", error);
    throw error;
  }
};

export const sendBrevoLowStockAlert = async (component: any) => {};
export const sendBrevoPurchaseAlert = async (po: any, status: string) => {};
