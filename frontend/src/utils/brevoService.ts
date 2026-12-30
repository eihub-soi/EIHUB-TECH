import { apiRequest } from "./api";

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

export interface OtpVerifyResult {
  verified: boolean;
  otpVerificationToken?: string;
}

/**
 * Verifies a 6-digit OTP code against server-stored cryptographic hash.
 */
export const verifyBrevoOtp = async (
  email: string,
  code: string,
): Promise<OtpVerifyResult> => {
  try {
    const res = await apiRequest(`/api/auth/otp/verify`, {
      method: "POST",
      body: JSON.stringify({ email, code }),
    });
    const verified = Boolean(res && (res.success === true || res.status === "success"));
    return {
      verified,
      otpVerificationToken:
        typeof res?.otp_verification_token === "string"
          ? res.otp_verification_token
          : undefined,
    };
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
