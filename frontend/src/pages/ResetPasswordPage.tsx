import React, { useState, useEffect } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import {
  verifyPasswordResetCode,
  confirmPasswordReset,
} from "firebase/auth";
import {
  auth as firebaseAuth,
  isFirebaseConfigured,
} from "../firebase/client";
import { toast } from "sonner";
import {
  KeyRound,
  ShieldAlert,
  CheckCircle,
  ArrowRight,
  Eye,
  EyeOff,
} from "lucide-react";
import { validateEmail } from "../utils/emailValidation";

export const ResetPasswordPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  // Standard Firebase password reset OOB code
  const oobCode = searchParams.get("oobCode") || "";

  const [email, setEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [isValidating, setIsValidating] = useState(true);
  const [isResetting, setIsResetting] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const redirectTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current) {
        clearTimeout(redirectTimerRef.current);
      }
    };
  }, []);

  // 1. Verify Firebase OOB reset code on mount (no Admin session or /api/query required)
  useEffect(() => {
    const verifyReset = async () => {
      if (!oobCode) {
        setErrorMessage(
          "No password reset verification code found in the link. Please request a new password reset link.",
        );
        setIsValidating(false);
        return;
      }

      if (!isFirebaseConfigured || !firebaseAuth) {
        setErrorMessage("Firebase Authentication is not configured.");
        setIsValidating(false);
        return;
      }

      try {
        const userEmail = await verifyPasswordResetCode(
          firebaseAuth,
          oobCode,
        );
        setEmail(userEmail);
      } catch (err: any) {
        console.error("Error verifying Firebase reset code:", err);
        setErrorMessage(
          err.code === "auth/expired-action-code"
            ? "This password reset link has expired. Please request a new link."
            : "The password reset link is invalid or has already been used.",
        );
      } finally {
        setIsValidating(false);
      }
    };

    verifyReset();
  }, [oobCode]);

  // 2. Perform reset and sync
  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const emailValidation = validateEmail(email);
    if (!emailValidation.isValid) {
      toast.error(emailValidation.error);
      return;
    }
    if (!newPassword || newPassword.length < 6) {
      toast.error("Password must be at least 6 characters long");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("Passwords do not match");
      return;
    }

    if (!isFirebaseConfigured || !firebaseAuth || !oobCode) {
      toast.error("Password reset session is invalid or Firebase is not configured.");
      return;
    }

    setIsResetting(true);
    try {
      await confirmPasswordReset(firebaseAuth, oobCode, newPassword);

      // Ensure legacy mock credentials cache is purged
      try {
        localStorage.removeItem("ei_hub_mock_credentials");
      } catch {
        // ignore
      }

      setSuccessMessage(
        "Your password has been successfully reset! You can now sign in with your new password.",
      );
      toast.success("Password reset successfully!");

      // Auto-redirect to login after 3.5 seconds
      redirectTimerRef.current = setTimeout(() => {
        navigate("/");
      }, 3500);
    } catch (err: any) {
      console.error("[ResetPassword] Reset failed:", err);
      toast.error(err.message || "Failed to reset password. Please try again.");
    } finally {
      setIsResetting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#FFFFFF] p-4 relative overflow-hidden select-none">
      {/* Background Gradients */}
      <div className="w-full max-w-md bg-white border border-[#111827]/10 rounded-2xl p-8 shadow-card space-y-6 relative z-10">
        <div className="text-center space-y-2">
          <div className="inline-flex p-3 rounded-2xl bg-[#60A5FA]/15 border border-[#60A5FA] text-blue-900 mb-2">
            <KeyRound className="w-6 h-6" />
          </div>
          <h1 className="text-xl sm:text-2xl font-semibold text-[#111827] tracking-tight">
            EI HUB Password Reset
          </h1>
          <p className="text-xs text-gray-700">
            Secure credential synchronization portal
          </p>
        </div>

        {isValidating ? (
          <div className="flex flex-col items-center justify-center py-10 space-y-3">
            <div className="w-8 h-8 border-2 border-[#0B1F4A] border-t-transparent rounded-full animate-spin" aria-hidden="true" />
            <p className="text-xs text-gray-700 font-medium">
              Verifying reset code...
            </p>
          </div>
        ) : errorMessage ? (
          <div className="space-y-6">
            <div className="flex flex-col items-center text-center p-5 rounded-2xl bg-rose-500/10 border border-rose-500/20 space-y-3">
              <ShieldAlert className="w-8 h-8 text-rose-900" />
              <p className="text-xs text-rose-900 font-semibold leading-relaxed text-center">
                {errorMessage}
              </p>
            </div>
            <button
              onClick={() => navigate("/")}
              className="w-full py-3 rounded-2xl bg-white border border-[#E5E7EB] hover:border-slate-500 text-[#111827] font-bold text-xs flex items-center justify-center gap-2 transition-colors"
            >
              <span>Back to Sign In</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        ) : successMessage ? (
          <div className="flex flex-col items-center text-center p-6 bg-emerald-500/10 border border-emerald-500/20 rounded-2xl space-y-4">
            <div className="p-3 rounded-full bg-emerald-500/20 text-emerald-900">
              <CheckCircle className="w-8 h-8" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-bold text-[#111827]">Reset Complete!</p>
              <p className="text-[11px] text-gray-700 leading-normal">
                {successMessage}
              </p>
            </div>
            <div className="flex items-center gap-2 text-[10px] text-gray-700 pt-2 border-t border-white/5 w-full justify-center">
              <span className="w-1.5 h-1.5 bg-[#16A34A] rounded-full" aria-hidden="true" />
              <span>Redirecting to Login Page...</span>
            </div>
          </div>
        ) : (
          <form onSubmit={handleResetSubmit} className="space-y-4 text-xs">
            <div className="p-3.5 rounded-2xl bg-white border border-white/5 text-[11px] text-[#111827] leading-normal">
              Resetting credentials for:{" "}
              <strong className="text-indigo-900">{email}</strong>
            </div>

            <div className="space-y-3.5">
              <div>
                <label htmlFor="reset-new-password" className="block text-[#111827] font-semibold mb-1">
                  New Password
                </label>
                <div className="relative">
                  <input
                    id="reset-new-password"
                    name="new-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="••••••••••••"
                    className="w-full pl-4 pr-10 py-2.5 rounded-2xl glass-input text-[#111827] text-xs font-medium"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 min-w-[28px] min-h-[28px] flex items-center justify-center text-gray-700 hover:text-[#111827]"
                  >
                    {showPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="reset-confirm-password" className="block text-[#111827] font-semibold mb-1">
                  Confirm Password
                </label>
                <input
                  id="reset-confirm-password"
                  name="confirm-password"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full px-4 py-2.5 rounded-2xl glass-input text-[#111827] text-xs font-medium"
                  required
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={isResetting}
              className="w-full py-2.5 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
            >
              <span>
                {isResetting
                  ? "Saving Credentials..."
                  : "Reset and Synchronize Password"}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
