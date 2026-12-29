import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { buildApiUrl } from "../utils/api";
import { toast } from "sonner";
import {
  Mail,
  ArrowLeft,
  KeyRound,
  CheckCircle,
  RefreshCw,
} from "lucide-react";
import { validateEmail } from "../utils/emailValidation";

export const ForgotPasswordPage: React.FC = () => {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSent, setIsSent] = useState(false);
  const [emailError, setEmailError] = useState("");
  const isEmailInvalid = !validateEmail(email).isValid;

  const handleSendLink = async (e: React.FormEvent) => {
    e.preventDefault();
    const emailValidation = validateEmail(email);
    if (!emailValidation.isValid) {
      toast.error(emailValidation.error);
      return;
    }
    if (isEmailInvalid || isLoading) {
      return;
    }

    const normalizedEmail = email;
    setIsLoading(true);
    try {
      const res = await fetch(buildApiUrl("/api/auth/reset-link"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: normalizedEmail,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data.error || data.detail || "Failed to generate password reset link.",
        );
      }

      setIsSent(true);
      toast.success(
        "If the email exists, a password reset link has been sent successfully.",
      );
    } catch (err: any) {
      toast.error(err.message || "Failed to process request.");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#F6F7F9] p-4 relative">
      <div className="w-full max-w-md bg-white border border-[#111827]/10 rounded-2xl p-8 shadow-card space-y-6">
        <div className="text-center space-y-2">
          <div className="inline-flex p-3 rounded-xl bg-[#EFF6FF] border border-blue-200 text-[#1D4ED8] mb-2">
            <KeyRound className="w-5 h-5" aria-hidden="true" />
          </div>
          <h1 className="text-xl font-semibold text-[#111827] tracking-tight">
            Forgot Password?
          </h1>
          <p className="text-xs text-[#4B5565]">
            Request a secure credential reset link via email
          </p>
        </div>

        {!isSent ? (
          <form onSubmit={handleSendLink} className="space-y-5 text-xs">
            <div className="space-y-1.5">
              <label className="block text-[#111827] font-semibold mb-1">
                Email Address
              </label>
              <div className="flex items-center gap-2.5 px-3.5 rounded-2xl glass-input focus-within:bg-white focus-within:border-[#1D4ED8] transition-colors">
                <Mail className="w-4 h-4 text-gray-700 shrink-0 pointer-events-none" aria-hidden="true" />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEmail(val);
                    const emailValidation = validateEmail(val);
                    if (!emailValidation.isValid) {
                      setEmailError(emailValidation.error);
                    } else {
                      setEmailError("");
                    }
                  }}
                  onBlur={(e) => {
                    const val = e.target.value;
                    const emailValidation = validateEmail(val);
                    if (!emailValidation.isValid) {
                      setEmailError(emailValidation.error);
                    } else {
                      setEmailError("");
                    }
                  }}
                  onPaste={(e) => {
                    const val = e.clipboardData.getData('text');
                    setEmail(val);
                    const emailValidation = validateEmail(val);
                    if (!emailValidation.isValid) {
                      setEmailError(emailValidation.error);
                    } else {
                      setEmailError("");
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && isEmailInvalid) {
                      e.preventDefault();
                    }
                  }}
                  placeholder="yourname@kgkite.ac.in"
                  className="w-full bg-transparent py-2.5 text-[#111827] text-xs font-medium leading-5 outline-none border-0 placeholder:text-[#4B5565]"
                  required
                  disabled={isLoading}
                  autoFocus
                />
              </div>
              {emailError && (
                <p className="text-rose-900 text-[10px] mt-1 font-bold">
                  {emailError}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={isLoading || isEmailInvalid}
              className="w-full py-2.5 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isLoading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Processing...</span>
                </>
              ) : (
                <span>Send Reset Link</span>
              )}
            </button>
          </form>
        ) : (
          <div className="space-y-6 text-center">
            <div className="flex flex-col items-center p-5 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 space-y-3">
              <CheckCircle className="w-8 h-8 text-emerald-900" />
              <div className="space-y-1">
                <p className="text-xs text-emerald-900 font-semibold leading-relaxed">
                  A password reset link has been sent to your email.
                </p>
                <p className="text-[10px] text-gray-700 leading-normal">
                  Please check your inbox and spam folder. Click the link in the
                  email to set a new password.
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <button
                onClick={handleSendLink}
                disabled={isLoading}
                className="w-full py-3 rounded-2xl bg-white border border-[#E5E7EB] hover:border-slate-500 disabled:border-[#E5E7EB] disabled:text-slate-600 text-[#111827] font-bold text-xs flex items-center justify-center gap-2 transition-colors"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`}
                />
                <span>Resend Reset Link</span>
              </button>
            </div>
          </div>
        )}

        <button
          onClick={() => navigate("/")}
          className="w-full py-3 rounded-2xl bg-[#E6F0FF] border border-[#E5E7EB] hover:bg-[#E6F0FF] text-[#111827] hover:text-[#111827] font-bold text-xs flex items-center justify-center gap-2 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Login</span>
        </button>
      </div>
    </div>
  );
};
