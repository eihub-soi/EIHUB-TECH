import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth, setRegistrationInProgress } from '../contexts/AuthContext';
import { mockEngine } from '../services/mockEngine';
import { UserRole } from '../types';
import { toast } from 'sonner';
import { apiRequest, buildApiUrl } from '../utils/api';
import { useEscapeKey } from '../hooks/useEscapeKey';

import { auth as firebaseAuth, isFirebaseConfigured, firebaseConfig } from '../firebase/client';
import { initializeApp, deleteApp } from 'firebase/app';
import { createUserWithEmailAndPassword, sendPasswordResetEmail, getAuth } from 'firebase/auth';
import { sendBrevoOtp, verifyBrevoOtp } from '../utils/brevoService';
import { EMAIL_REGEX, LOWERCASE_EMAIL_ERROR, hasUppercase, validateEmail } from '../utils/emailValidation';
import {
  Sparkles,
  GraduationCap,
  Briefcase,
  Shield,
  Mail,
  ArrowRight,
  Eye,
  EyeOff,
  KeyRound,
  User,
  Building2,
  BookOpen,
  Calendar,
  ShieldCheck,
  X,
  CheckCircle2,
  Phone,
  Hash,
  Package,
  ClipboardList,
  BarChart3,
  AlertCircle,
  Loader2
} from 'lucide-react';

const REMEMBER_ME_STORAGE_KEY = 'eihub_remember_me';

function readRememberedLogin(): { enabled: boolean; email: string; role?: UserRole } {
  try {
    const raw = localStorage.getItem(REMEMBER_ME_STORAGE_KEY);
    if (!raw) return { enabled: false, email: '' };
    const parsed = JSON.parse(raw) as { enabled?: boolean; email?: string; role?: UserRole };
    if (parsed?.enabled && typeof parsed.email === 'string' && parsed.email.trim()) {
      const savedRole =
        parsed.role === 'student' || parsed.role === 'faculty' || parsed.role === 'admin'
          ? parsed.role
          : 'student';
      return { enabled: true, email: parsed.email.trim(), role: savedRole };
    }
  } catch {
    // Ignore malformed storage
  }
  return { enabled: false, email: '' };
}

export const LoginPage: React.FC = () => {
  const { user, role, isLoading: authLoading, switchRole, loginWithEmail } = useAuth();
  const navigate = useNavigate();
  const [otpSuccessRole, setOtpSuccessRole] = useState<UserRole | null>(null);

  useEffect(() => {
    if (!authLoading && user && !otpSuccessRole) {
      if (role === 'student') navigate('/student/dashboard', { replace: true });
      else if (role === 'faculty') navigate('/faculty/dashboard', { replace: true });
      else if (role === 'admin') navigate('/admin/dashboard', { replace: true });
    }
  }, [authLoading, user, role, navigate, otpSuccessRole]);

  // Mode: 'login' or 'register'
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');

  // Login Form State (Remember Me restores email & role preference only, never passwords or tokens)
  const initialRemembered = readRememberedLogin();
  const [activeTab, setActiveTab] = useState<UserRole>(initialRemembered.role || 'student');
  const [email, setEmail] = useState(initialRemembered.email);
  const [rememberMe, setRememberMe] = useState(initialRemembered.enabled);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const isLoginEmailInvalid = !validateEmail(email).isValid;
  const [isLoading, setIsLoading] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockoutUntil, setLockoutUntil] = useState<number>(0);
  const [lockoutRemainingSec, setLockoutRemainingSec] = useState<number>(0);

  useEffect(() => {
    if (!lockoutUntil || Date.now() >= lockoutUntil) {
      setLockoutRemainingSec(0);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil((lockoutUntil - Date.now()) / 1000));
      setLockoutRemainingSec(rem);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [lockoutUntil]);

  // Student Registration Form State
  const [regFullName, setRegFullName] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regInstitution, setRegInstitution] = useState('KGISL Institute of Technology');
  const [regDepartment, setRegDepartment] = useState('');
  const [regBatchId, setRegBatchId] = useState('');
  const [regYear, setRegYear] = useState('');
  const [deptOptions, setDeptOptions] = useState<Array<{ id: string; name: string }>>([]);
  const [yearOptions, setYearOptions] = useState<Array<{ id: string; name: string; display_order?: number }>>([]);
  const [batchOptions, setBatchOptions] = useState<
    Array<{ id: string; start_year: number; end_year: number; name: string; department_id?: string | null }>
  >([]);
  const [optionsLoading, setOptionsLoading] = useState(false);

  useEffect(() => {
    if (authMode !== 'register' || (deptOptions.length > 0 && yearOptions.length > 0)) {
      return;
    }
    let active = true;
    setOptionsLoading(true);
    fetch(buildApiUrl('/api/public/academic-options'))
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Failed to load academic options'))))
      .then((data) => {
        if (!active) return;
        setDeptOptions(Array.isArray(data?.departments) ? data.departments : []);
        setYearOptions(Array.isArray(data?.academic_years) ? data.academic_years : []);
        setBatchOptions(Array.isArray(data?.batches) ? data.batches : []);
      })
      .catch(() => {
        // Leave empty if API unavailable; UI shows empty state without hardcoded fallbacks
      })
      .finally(() => {
        if (active) setOptionsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [authMode, deptOptions.length, yearOptions.length]);
  const [regEmail, setRegEmail] = useState('');
  const isRegEmailInvalid = !validateEmail(regEmail).isValid;
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [regPhone, setRegPhone] = useState('');
  const [regRegisterNumber, setRegRegisterNumber] = useState('');
  const [regRollNumber, setRegRollNumber] = useState('');
  const [regEmailError, setRegEmailError] = useState('');
  const selectedDeptId = deptOptions.find((d) => d.name === regDepartment)?.id || '';
  const availableBatches = batchOptions.filter(
    (b) => !b.department_id || !selectedDeptId || b.department_id === selectedDeptId,
  );
  const selectedBatch = availableBatches.find((b) => b.id === regBatchId) || null;

  const isRegFormInvalid =
    !regFullName.trim() ||
    !regDepartment ||
    !regBatchId ||
    !regYear ||
    isRegEmailInvalid ||
    !regPassword ||
    regPassword.length < 6 ||
    regPassword !== regConfirmPassword ||
    regPhone.length !== 10 ||
    regRegisterNumber.trim().length < 4 ||
    !regRollNumber.trim() ||
    /[A-Z]/.test(regUsername);

  const showPasswordMismatch = regConfirmPassword.length > 0 && regPassword !== regConfirmPassword;

  // OTP Verification Modal State
  const [showOtpModal, setShowOtpModal] = useState(false);
  const [inputOtp, setInputOtp] = useState('');
  const [otpTimer, setOtpTimer] = useState(60);
  const [otpError, setOtpError] = useState('');
  const isVerifyingOtpRef = useRef(false);

  useEscapeKey(() => {
    if (!isLoading && !otpSuccessRole) {
      setShowOtpModal(false);
    }
  }, showOtpModal);

  useEffect(() => {
    if (!otpSuccessRole) return;
    const dest =
      otpSuccessRole === 'admin'
        ? '/admin/dashboard'
        : otpSuccessRole === 'faculty'
          ? '/faculty/dashboard'
          : '/student/dashboard';
    const timer = window.setTimeout(() => {
      setShowOtpModal(false);
      navigate(dest, { replace: true });
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [otpSuccessRole, navigate]);

  useEffect(() => {
    let interval: any = null;
    if (showOtpModal && otpTimer > 0) {
      interval = setInterval(() => {
        setOtpTimer((prev) => (prev > 0 ? prev - 1 : 0));
      }, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [showOtpModal, otpTimer]);

  const handleResendOtp = async () => {
    if (otpTimer > 0 || isLoading) return;
    setOtpError('');
    setIsLoading(true);
    try {
      await sendBrevoOtp(regEmail);
      toast.success(`New OTP code sent to ${regEmail}!`);
      setOtpTimer(60);
    } catch (err: any) {
      const msg = err?.message || 'Failed to resend OTP.';
      setOtpError(msg);
      toast.error(msg);
    } finally {
      isVerifyingOtpRef.current = false;
      setIsLoading(false);
    }
  };

  // Clear credentials when switching login tabs (restore remembered email if switching back to its role)
  const handleTabChange = (nextRole: UserRole) => {
    setActiveTab(nextRole);
    setLoginError('');
    setPassword('');
    const saved = readRememberedLogin();
    if (rememberMe && saved.enabled && saved.role === nextRole) {
      setEmail(saved.email);
    } else {
      setEmail('');
    }
  };

  const handleForgotPassword = () => {
    navigate('/forgot-password');
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      setLoginError("ID/email cannot be empty.");
      return;
    }
    const emailValidation = validateEmail(email);
    if (!emailValidation.isValid) {
      if (emailValidation.error.includes("lowercase")) {
        setLoginError(emailValidation.error);
        return;
      }
      setLoginError("Invalid ID/password");
      return;
    }
    if (!password) {
      setLoginError("Password cannot be empty.");
      return;
    }
    if (lockoutUntil && Date.now() < lockoutUntil) {
      const rem = Math.max(1, Math.ceil((lockoutUntil - Date.now()) / 1000));
      setLoginError(`Too many failed attempts. Please wait ${rem}s before trying again.`);
      return;
    }
    if (isLoading) {
      return;
    }

    setIsLoading(true);
    setLoginError("");
    try {
      await loginWithEmail(email, password, activeTab);
      try {
        if (rememberMe) {
          localStorage.setItem(
            REMEMBER_ME_STORAGE_KEY,
            JSON.stringify({ enabled: true, email: email.trim(), role: activeTab }),
          );
        } else {
          localStorage.removeItem(REMEMBER_ME_STORAGE_KEY);
        }
      } catch {
        // Ignore storage quota/privacy-mode errors
      }
      setFailedAttempts(0);
      setLockoutUntil(0);
      toast.success(`Successfully logged in as ${activeTab.toUpperCase()}!`);

      // Redirect to respective dashboard
      if (activeTab === "student") navigate("/student/dashboard");
      else if (activeTab === "faculty") navigate("/faculty/dashboard");
      else navigate("/admin/dashboard");
    } catch (err: any) {
      const nextAttempts = failedAttempts + 1;
      setFailedAttempts(nextAttempts);
      if (nextAttempts >= 5) {
        setLockoutUntil(Date.now() + 60_000);
        setLoginError("Too many failed attempts. Please wait 60s before trying again.");
      } else if (nextAttempts >= 3) {
        setLockoutUntil(Date.now() + 15_000);
        setLoginError("Too many failed attempts. Please wait 15s before trying again.");
      } else if (
        err.message === "ID/email cannot be empty." ||
        err.message === "Password cannot be empty." ||
        err.message?.includes("lowercase")
      ) {
        setLoginError(err.message);
      } else {
        setLoginError("Invalid ID/password");
      }
    } finally {
      isVerifyingOtpRef.current = false;
      setIsLoading(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const regEmailValidation = validateEmail(regEmail);
    if (!regEmailValidation.isValid) {
      toast.error(regEmailValidation.error);
      return;
    }
    if (/[A-Z]/.test(regUsername)) {
      toast.error('Username can contain only lowercase letters, numbers, and symbols.');
      return;
    }
    if (isRegFormInvalid || isLoading) {
      return;
    }
    if (regRegisterNumber.trim().length < 4) {
      toast.error('Please enter a valid registration number (at least 4 characters)');
      return;
    }
    if (regPhone.length !== 10) {
      toast.error('Please enter a valid 10-digit mobile number');
      return;
    }
    if (regPassword !== regConfirmPassword) {
      toast.error('Passwords do not match.');
      return;
    }
    if (regPassword.length < 6) {
      toast.error('Password must be at least 6 characters long.');
      return;
    }

    setIsLoading(true);
    try {
      await sendBrevoOtp(regEmail);
      toast.success(`Verification OTP successfully sent to ${regEmail}!`);
      setInputOtp('');
      setOtpError('');
      setOtpSuccessRole(null);
      setOtpTimer(60);
      setShowOtpModal(true);
    } catch (err: any) {
      console.error('[Brevo Error] Failed sending verification email:', err?.message || err);
      toast.error(err?.message || 'Failed to send verification email. Please try again or contact your administrator.');
    } finally {
      isVerifyingOtpRef.current = false;
      setIsLoading(false);
    }
  };

  const mapOtpVerificationError = (err: any): string => {
    const code = String(err?.code || err?.data?.code || '').toUpperCase();
    const status = typeof err?.status === 'number' ? err.status : 0;
    const rawMsg = String(err?.message || '');
    const lower = rawMsg.toLowerCase();

    if (code === 'EMPTY_OTP') return 'Please enter the OTP.';
    if (code === 'INCOMPLETE_OTP') return 'Please enter all 6 digits.';
    if (code === 'INVALID_OTP') return 'Incorrect OTP! Please enter the correct 6-digit verification code.';
    if (code === 'OTP_EXPIRED') return 'Your OTP has expired. Please request a new OTP.';
    if (code === 'OTP_USED') return 'This OTP has already been used. Request a new OTP.';
    if (code === 'TOO_MANY_ATTEMPTS' || status === 429) {
      return 'Too many incorrect attempts. Please try again later.';
    }
    if (
      (typeof navigator !== 'undefined' && navigator.onLine === false) ||
      lower.includes('failed to fetch') ||
      lower.includes('networkerror') ||
      lower.includes('network error') ||
      lower.includes('timed out')
    ) {
      return 'Unable to verify OTP. Please check your internet connection.';
    }
    if (status === 401 || lower.includes('malformed jwt') || lower.includes('jwt') || lower.includes('bearer')) {
      return 'Authentication session could not be verified. Please try again.';
    }
    if (status === 403 && lower.includes('verified institutional email')) {
      return 'Your registration verification session expired. Please request a new OTP and try again.';
    }
    if (lower.includes('email-already-in-use')) {
      return 'An account with this email already exists. Please sign in instead.';
    }
    if (status >= 500) {
      return 'Verification failed. Please try again later.';
    }
    if (lower.includes('expired')) return 'Your OTP has expired. Please request a new OTP.';
    if (lower.includes('already been used')) return 'This OTP has already been used. Request a new OTP.';
    if (lower.includes('too many')) return 'Too many incorrect attempts. Please try again later.';
    if (lower.includes('invalid verification code') || lower.includes('incorrect otp')) {
      return 'Incorrect OTP! Please enter the correct 6-digit verification code.';
    }
    return rawMsg || 'Verification failed. Please try again later.';
  };

  const handleVerifyOtpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading || isVerifyingOtpRef.current || otpSuccessRole) return;
    const trimmedOtp = inputOtp.trim();
    if (!trimmedOtp) {
      const msg = 'Please enter the OTP.';
      setOtpError(msg);
      toast.error(msg);
      return;
    }
    if (trimmedOtp.length !== 6) {
      const msg = 'Please enter all 6 digits.';
      setOtpError(msg);
      toast.error(msg);
      return;
    }

    // Perform validation check again!
    const emailValidation = validateEmail(regEmail);
    if (!emailValidation.isValid) {
      setOtpError(emailValidation.error);
      toast.error(emailValidation.error);
      return;
    }
    if (!regPassword || regPassword.length < 6) {
      const msg = 'Password must be at least 6 characters long.';
      setOtpError(msg);
      toast.error(msg);
      return;
    }

    isVerifyingOtpRef.current = true;
    setIsLoading(true);
    setOtpError('');
    try {
      const otpVerifyResult = await verifyBrevoOtp(regEmail, trimmedOtp);
      let resolvedRole: UserRole = 'student';

      if (isFirebaseConfigured && firebaseAuth) {
        const finalEmailCheck = validateEmail(regEmail);
        if (!finalEmailCheck.isValid) {
          setOtpError(finalEmailCheck.error);
          toast.error(finalEmailCheck.error);
          return;
        }
        setRegistrationInProgress(true);
        try {
          // Sign up with Firebase Auth
          const userCredential = await createUserWithEmailAndPassword(firebaseAuth, regEmail, regPassword);
          if (userCredential.user) {
            const profileId = userCredential.user.uid;

            // 1. Authoritative write to backend D1 database via /api/profiles/sync
            try {
              const token = await userCredential.user.getIdToken();
              localStorage.setItem('ei_hub_auth_token', token);

              const syncedProfile = await apiRequest('/api/profiles/sync', {
                method: 'POST',
                body: JSON.stringify({
                  id: profileId,
                  firebase_uid: userCredential.user.uid,
                  email: regEmail,
                  full_name: regFullName,
                  role: 'student',
                  department: regDepartment,
                  department_id: deptOptions.find((d) => d.name === regDepartment)?.id,
                  phone: regPhone,
                  register_number: regRegisterNumber,
                  roll_number: regRollNumber,
                  institution: regInstitution,
                  year_of_study: regYear,
                  academic_year_id: yearOptions.find((y) => y.name === regYear)?.id,
                  batch_id: regBatchId,
                  batch_name: selectedBatch?.name,
                  username: regUsername,
                  otp_verification_token: otpVerifyResult.otpVerificationToken,
                }),
                headers: {
                  Authorization: `Bearer ${token}`
                }
              });
              if (syncedProfile?.role === 'admin' || syncedProfile?.role === 'faculty' || syncedProfile?.role === 'student') {
                resolvedRole = syncedProfile.role;
              }
            } catch (syncErr: any) {
              console.error('[LoginPage] Failed to persist profile to D1 backend:', syncErr);
              try {
                await userCredential.user.delete();
                localStorage.removeItem('ei_hub_auth_token');
              } catch (delErr) {
                console.warn('[LoginPage] Failed to rollback Firebase account:', delErr);
              }
              throw new Error(syncErr?.message || 'Registration failed: Could not persist profile in authoritative database. Please try again.');
            }
          }
        } finally {
          setRegistrationInProgress(false);
        }
      } else {
        // Create new student profile in mockEngine
        await mockEngine.addProfile({
          email: regEmail,
          full_name: regFullName,
          role: 'student',
          department: regDepartment,
          year_of_study: regYear,
          batch_id: regBatchId,
          batch_name: selectedBatch?.name,
          institution: regInstitution,
          register_number: regRegisterNumber,
          roll_number: regRollNumber,
          phone: regPhone,
          is_active: true,
          username: regUsername,
        });

        if (!import.meta.env.PROD && import.meta.env.VITE_ENABLE_MOCK_ENGINE === 'true') {
          const credentials = JSON.parse(localStorage.getItem('ei_hub_mock_credentials') || '{}');
          credentials[regEmail] = regPassword;
          localStorage.setItem('ei_hub_mock_credentials', JSON.stringify(credentials));
        }
      }

      // Establish authenticated session & verify profile against actual backend role
      await loginWithEmail(regEmail, regPassword, resolvedRole);
      setOtpSuccessRole(resolvedRole);
    } catch (err: any) {
      console.error('Registration error:', err);
      const errMsg = mapOtpVerificationError(err);
      setOtpError(errMsg);
      toast.error(errMsg);
    } finally {
      isVerifyingOtpRef.current = false;
      setIsLoading(false);
    }
  };



  return (
    <div className="min-h-screen w-full bg-[#F6F7F9] text-[#111827] flex flex-col justify-between relative overflow-x-hidden font-sans py-8 px-4">

      {/* Main Content Area */}
      <main className="flex-1 flex items-center justify-center w-full max-w-6xl mx-auto relative z-10">

        {/* Two-Column Container */}
        <div className="w-full grid grid-cols-1 md:grid-cols-12 gap-8 md:gap-12 items-center">

          {/* LEFT COLUMN: PRODUCT SUMMARY */}
          <div className="md:col-span-5 flex flex-col justify-center text-left space-y-8 pr-0 md:pr-6 hidden md:flex shrink-0">
            <div className="space-y-3">
              <h1 className="text-4xl lg:text-5xl font-bold text-[#0B1F4A] tracking-tight leading-tight">
                Manage.
                <br />
                Track.
                <br />
                <span className="text-[#1D4ED8]">Innovate.</span>
              </h1>
              <p className="text-sm lg:text-base text-[#4B5565] max-w-sm leading-relaxed">
                A laboratory inventory &amp; borrowing platform for the{" "}
                <span className="font-semibold text-[#111827]">School of Innovation</span>.
              </p>
            </div>

            <div className="space-y-5">
              {/* Feature 1 */}
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-xl bg-white flex items-center justify-center shrink-0 border border-[#111827]/10 shadow-card">
                  <Package className="w-5 h-5 text-[#1D4ED8]" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-[#111827]">Real-Time Lab Inventory</h2>
                  <p className="text-xs sm:text-sm text-[#4B5565] mt-0.5 leading-relaxed">
                    Track components, SKU stock levels, and cabinet locations cleanly.
                  </p>
                </div>
              </div>

              {/* Feature 2 */}
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-xl bg-white flex items-center justify-center shrink-0 border border-[#111827]/10 shadow-card">
                  <ClipboardList className="w-5 h-5 text-[#16A34A]" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-[#111827]">Requests &amp; Approvals</h2>
                  <p className="text-xs sm:text-sm text-[#4B5565] mt-0.5 leading-relaxed">
                    Streamlined borrow requests, QR receipts, and condition returns.
                  </p>
                </div>
              </div>

              {/* Feature 3 */}
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-xl bg-white flex items-center justify-center shrink-0 border border-[#111827]/10 shadow-card">
                  <BarChart3 className="w-5 h-5 text-[#0B1F4A]" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-[#111827]">Reports &amp; Telemetry</h2>
                  <p className="text-xs sm:text-sm text-[#4B5565] mt-0.5 leading-relaxed">
                    Audit-ready PDF, CSV, and procurement tracking reports.
                  </p>
                </div>
              </div>

              {/* Feature 4 */}
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-xl bg-white flex items-center justify-center shrink-0 border border-[#111827]/10 shadow-card">
                  <ShieldCheck className="w-5 h-5 text-[#B45309]" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-[#111827]">Role-Based Access</h2>
                  <p className="text-xs sm:text-sm text-[#4B5565] mt-0.5 leading-relaxed">
                    Role-based institutional accounts with verified onboarding.
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN: LOGIN CARD */}
          <div className="col-span-1 md:col-span-7 flex flex-col items-center justify-center w-full">

            <div className="w-full max-w-xl bg-white border border-[#111827]/10 rounded-2xl shadow-elevated p-6 sm:p-8 space-y-5 relative flex flex-col">

              {/* Brand Logo & Header */}
              <div className="text-center space-y-2 shrink-0">
                <div className="w-14 h-14 mx-auto rounded-xl bg-white p-1.5 border border-[#111827]/10 shadow-card flex items-center justify-center">
                  <picture className="w-full h-full">
                    <source srcSet="/logo.webp" type="image/webp" />
                    <img src="/logo.png" alt="EI HUB Logo" width={40} height={40} className="w-full h-full object-contain rounded-lg" />
                  </picture>
                </div>

                <div>
                  <h2 className="text-2xl font-bold text-[#0B1F4A] tracking-tight">EI HUB</h2>
                  <p className="text-xs font-medium text-[#4B5565] mt-0.5">
                    KGISL Institute of Technology · School of Innovation
                  </p>
                </div>
              </div>

              {/* Sign In vs Student Register Navigation Tabs */}
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#F6F7F9] border border-[#111827]/10 shrink-0">
                <button
                  type="button"
                  onClick={() => setAuthMode('login')}
                  className={`py-2 px-3 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${authMode === 'login'
                      ? 'bg-[#0B1F4A] text-white shadow-card'
                      : 'text-[#4B5565] hover:text-[#111827]'
                    }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => setAuthMode('register')}
                  className={`py-2 px-3 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${authMode === 'register'
                      ? 'bg-[#0B1F4A] text-white shadow-card'
                      : 'text-[#4B5565] hover:text-[#111827]'
                    }`}
                >
                  Student Register
                </button>
              </div>

              {/* MODE 1: LOGIN FORM */}
              {authMode === 'login' && (
                <div className="space-y-4 flex-grow flex flex-col justify-between">

                  {/* Role Cards Grid */}
                  <div className="grid grid-cols-3 gap-3 sm:gap-4 py-0.5 shrink-0">
                    {/* Student Card */}
                    <button
                      type="button"
                      onClick={() => handleTabChange('student')}
                      className={`flex flex-col items-center justify-center p-3 rounded-xl border transition-colors ${activeTab === 'student'
                          ? 'border-[#2563EB] bg-[#E6F0FF] scale-105 shadow-md shadow-[#2563EB]/10 ring-1 ring-[#2563EB]/20'
                          : 'border-[#E2E8F0] bg-white hover:border-[#2563EB]/50'
                        }`}
                    >
                      <div className="w-9 h-9 rounded-lg flex items-center justify-center transition-colors bg-white text-[#2563EB] shadow-sm">
                        <GraduationCap className="w-full h-full p-2.5 sm:p-3" />
                      </div>
                      <span className={`text-xs sm:text-sm font-semibold mt-2 transition-colors ${activeTab === 'student' ? 'text-[#111827]' : 'text-[#102044]'
                        }`}>
                        Student
                      </span>
                    </button>

                    {/* Faculty Card */}
                    <button
                      type="button"
                      onClick={() => handleTabChange('faculty')}
                      className={`flex flex-col items-center justify-center p-3 rounded-xl border transition-colors ${activeTab === 'faculty'
                          ? 'border-[#10B981] bg-[#E8F8F3] scale-105 shadow-md shadow-[#10B981]/10 ring-1 ring-[#10B981]/20'
                          : 'border-[#E2E8F0] bg-white hover:border-[#10B981]/50'
                        }`}
                    >
                      <div className="w-9 h-9 rounded-lg flex items-center justify-center transition-colors bg-[#F8FAFC] text-[#475569]">
                        <User className="w-full h-full p-2.5 sm:p-3" />
                      </div>
                      <span className={`text-xs sm:text-sm font-semibold mt-2 transition-colors ${activeTab === 'faculty' ? 'text-[#111827]' : 'text-[#102044]'
                        }`}>
                        Faculty
                      </span>
                    </button>

                    {/* Admin Card */}
                    <button
                      type="button"
                      onClick={() => handleTabChange('admin')}
                      className={`flex flex-col items-center justify-center p-3 rounded-xl border transition-colors ${activeTab === 'admin'
                          ? 'border-[#7C3AED] bg-[#F1EEFF] scale-105 shadow-md shadow-[#7C3AED]/10 ring-1 ring-[#7C3AED]/20'
                          : 'border-[#E2E8F0] bg-white hover:border-[#7C3AED]/50'
                        }`}
                    >
                      <div className="w-9 h-9 rounded-lg flex items-center justify-center transition-colors bg-[#F8FAFC] text-[#475569]">
                        <Shield className="w-full h-full p-2.5 sm:p-3" />
                      </div>
                      <span className={`text-xs sm:text-sm font-semibold mt-2 transition-colors ${activeTab === 'admin' ? 'text-[#111827]' : 'text-[#102044]'
                        }`}>
                        Admin
                      </span>
                    </button>
                  </div>

                  {loginError && (
                    <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-600 text-xs font-bold text-center leading-normal animate-in fade-in slide-in-from-top-2 duration-200 shrink-0">
                      {loginError}
                    </div>
                  )}

                  {/* Login Form */}
                  <form onSubmit={handleLoginSubmit} className="space-y-4 flex-grow flex flex-col justify-between mt-2">
                    <div>
                      <label htmlFor="login-email" className="block text-[#102044] font-semibold text-xs mb-1 uppercase tracking-wide">
                        Email
                      </label>
                      <div className="flex items-center gap-2.5 px-3.5 rounded-xl bg-[#F8FAFC] border border-[#D8E4E8] focus-within:border-[#475569] focus-within:ring-1 focus-within:ring-[#475569] transition-colors">
                        <Mail className="w-4 h-4 text-[#475569] shrink-0 pointer-events-none" aria-hidden="true" />
                        <input
                          id="login-email"
                          name="email"
                          type="text"
                          inputMode="email"
                          autoComplete="username"
                          value={email}
                          onChange={(e) => {
                            const val = e.target.value;
                            setEmail(val);
                            const emailValidation = validateEmail(val);
                            if (!emailValidation.isValid) {
                              setLoginError(emailValidation.error);
                            } else {
                              setLoginError('');
                            }
                          }}
                          onBlur={(e) => {
                            const val = e.target.value;
                            const emailValidation = validateEmail(val);
                            if (!emailValidation.isValid) {
                              setLoginError(emailValidation.error);
                            } else {
                              setLoginError('');
                            }
                          }}
                          onPaste={(e) => {
                            const val = e.clipboardData.getData('text');
                            setEmail(val);
                            const emailValidation = validateEmail(val);
                            if (!emailValidation.isValid) {
                              setLoginError(emailValidation.error);
                            } else {
                              setLoginError('');
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && (isLoginEmailInvalid || !password)) {
                              e.preventDefault();
                            }
                          }}
                          placeholder={activeTab === 'student' ? 'studentname@kgkite.ac.in' : activeTab === 'faculty' ? 'facultyname@kgkite.ac.in' : 'adminname@kgkite.ac.in'}
                          className="w-full bg-transparent py-2.5 text-[#102044] text-sm font-semibold leading-5 outline-none border-0 placeholder:text-[#475569]/40"
                          required
                        />
                      </div>
                    </div>

                    <div>
                      <label htmlFor="login-password" className="block text-[#102044] font-semibold text-xs mb-1 uppercase tracking-wide">
                        Password
                      </label>
                      <div className="relative">
                        <KeyRound className="w-4 h-4 text-[#475569] absolute left-4 top-1/2 -translate-y-1/2" aria-hidden="true" />
                        <input
                          id="login-password"
                          name="password"
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="current-password"
                          value={password}
                          onChange={(e) => {
                            setPassword(e.target.value);
                            setLoginError('');
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && (isLoginEmailInvalid || !password)) {
                              e.preventDefault();
                            }
                          }}
                          placeholder="••••••••••••"
                          className="w-full pl-10 pr-10 py-2.5 px-3.5 text-sm rounded-xl bg-[#F8FAFC] border border-[#D8E4E8] text-[#102044] text-sm font-semibold focus:border-[#475569] focus:ring-1 focus:ring-[#475569] outline-none transition-colors placeholder:text-[#475569]/40"
                          required
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword(!showPassword)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 min-w-[28px] min-h-[28px] flex items-center justify-center text-[#475569] hover:text-[#102044]"
                        >
                          {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between -mt-1 pb-1 gap-2">
                      <label className="inline-flex items-center gap-2 text-xs text-[#475569] font-semibold cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={rememberMe}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setRememberMe(checked);
                            if (!checked) {
                              try {
                                localStorage.removeItem(REMEMBER_ME_STORAGE_KEY);
                              } catch {
                                // Ignore storage errors
                              }
                            }
                          }}
                          className="w-3.5 h-3.5 rounded border-[#D8E4E8] text-[#0B1F4A] focus:ring-[#0B1F4A] accent-[#0B1F4A] cursor-pointer"
                        />
                        <span>Remember Me</span>
                      </label>
                      <button
                        type="button"
                        onClick={handleForgotPassword}
                        className="text-xs text-[#475569] hover:text-[#334155] font-bold transition-colors hover:underline"
                      >
                        Forgot Password?
                      </button>
                    </div>

                    <button
                      type="submit"
                      disabled={isLoading || isLoginEmailInvalid || !password || lockoutRemainingSec > 0}
                      className="w-full py-2.5 px-4 text-sm rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-md shadow-[#475569]/10"
                    >
                      <span>
                        {lockoutRemainingSec > 0
                          ? `Try again in ${lockoutRemainingSec}s`
                          : isLoading
                            ? 'Signing In...'
                            : `Sign In to ${activeTab.toUpperCase()} Portal  →`}
                      </span>
                    </button>
                  </form>

                </div>
              )}

              {/* MODE 2: STUDENT REGISTRATION FORM */}
              {authMode === 'register' && (
                <div className="space-y-4 overflow-y-auto pr-1 flex-1">

                  <div className="p-3 rounded-xl bg-[#F6F7F9] border border-[#111827]/10 text-[#4B5565] text-xs shrink-0">
                    <p className="font-semibold flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-[#475569] shrink-0" /> Student Self-Registration
                    </p>
                    <p className="text-[#475569] mt-0.5 font-medium">
                      Faculty and Admin accounts are provisioned exclusively by Institutional System Administrators.
                    </p>
                  </div>

                  <form onSubmit={handleRegisterSubmit} className="space-y-3">

                    {/* Full Name & Institution */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="register-full-name" className="block text-[#102044] font-semibold text-xs mb-1 uppercase tracking-wide">Full Name</label>
                        <div className="relative">
                          <User className="w-3.5 h-3.5 text-[#475569] absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                          <input
                            id="register-full-name"
                            name="fullName"
                            type="text"
                            autoComplete="name"
                            value={regFullName}
                            onChange={(e) => setRegFullName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && isRegFormInvalid) {
                                e.preventDefault();
                              }
                            }}
                            placeholder="E.g. Aravind R"
                            className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#D8E4E8] text-[#102044] text-xs font-semibold focus:border-[#475569] focus:ring-1 focus:ring-[#475569] outline-none transition-colors placeholder:text-[#475569]/40"
                            required
                          />
                        </div>
                      </div>

                      <div>
                        <label htmlFor="register-institution" className="block text-[#102044] font-semibold text-xs mb-1 uppercase tracking-wide">Institution</label>
                        <div className="relative">
                          <Building2 className="w-3.5 h-3.5 text-[#475569] absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                          <input
                            id="register-institution"
                            name="institution"
                            type="text"
                            autoComplete="organization"
                            value={regInstitution}
                            onChange={(e) => setRegInstitution(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && isRegFormInvalid) {
                                e.preventDefault();
                              }
                            }}
                            className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#D8E4E8] text-[#102044] text-xs font-semibold focus:border-[#475569] focus:ring-1 focus:ring-[#475569] outline-none transition-colors placeholder:text-[#475569]/40"
                            required
                          />
                        </div>
                      </div>
                    </div>

                    {/* Student Email ID */}
                    <div>
                      <label htmlFor="register-email" className="block text-[#102044] font-semibold text-xs mb-1 uppercase tracking-wide">Student Email ID</label>
                      <div className="flex items-center gap-2.5 px-3.5 rounded-xl bg-[#F8FAFC] border border-[#D8E4E8] focus-within:border-[#475569] focus-within:ring-1 focus-within:ring-[#475569] transition-colors">
                        <Mail className="w-3.5 h-3.5 text-[#475569] shrink-0 pointer-events-none" aria-hidden="true" />
                        <input
                          id="register-email"
                          name="email"
                          type="email"
                          autoComplete="email"
                          value={regEmail}
                          onChange={(e) => {
                            const val = e.target.value;
                            setRegEmail(val);
                            setRegUsername(val);
                            const regEmailValidation = validateEmail(val);
                            if (!regEmailValidation.isValid) {
                              setRegEmailError(regEmailValidation.error);
                            } else {
                              setRegEmailError('');
                            }
                          }}
                          onBlur={(e) => {
                            const val = e.target.value;
                            const regEmailValidation = validateEmail(val);
                            if (!regEmailValidation.isValid) {
                              setRegEmailError(regEmailValidation.error);
                            } else {
                              setRegEmailError('');
                            }
                          }}
                          onPaste={(e) => {
                            const val = e.clipboardData.getData('text');
                            setRegEmail(val);
                            setRegUsername(val);
                            const regEmailValidation = validateEmail(val);
                            if (!regEmailValidation.isValid) {
                              setRegEmailError(regEmailValidation.error);
                            } else {
                              setRegEmailError('');
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && isRegFormInvalid) {
                              e.preventDefault();
                            }
                          }}
                          placeholder="studentname@kgkite.ac.in"
                          className="w-full bg-transparent py-2.5 text-[#102044] text-xs font-semibold leading-5 outline-none border-0 placeholder:text-[#475569]/40"
                          required
                        />
                      </div>
                      {regEmailError && (
                        <p className="text-rose-500 text-[10px] mt-0.5 font-bold">{regEmailError}</p>
                      )}
                    </div>

                    {/* Department & Year of Study */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="register-department" className="block text-[#102044] font-semibold text-xs mb-1 uppercase tracking-wide">Department</label>
                        <select
                          id="register-department"
                          name="department"
                          value={regDepartment}
                          onChange={(e) => {
                            const nextDept = e.target.value;
                            setRegDepartment(nextDept);
                            const nextDeptId = deptOptions.find((d) => d.name === nextDept)?.id || '';
                            if (
                              regBatchId &&
                              !batchOptions.some(
                                (b) => b.id === regBatchId && (!b.department_id || !nextDeptId || b.department_id === nextDeptId),
                              )
                            ) {
                              setRegBatchId('');
                            }
                          }}
                          disabled={optionsLoading}
                          className="w-full px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#D8E4E8] text-[#102044] text-xs font-semibold focus:border-[#475569] focus:ring-1 focus:ring-[#475569] outline-none transition-colors disabled:opacity-60"
                        >
                          <option value="">
                            {optionsLoading ? "Loading departments..." : "-- Select Department --"}
                          </option>
                          {deptOptions.map((d) => (
                            <option key={d.id} value={d.name}>
                              {d.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor="register-batch" className="block text-[#102044] font-semibold text-xs mb-1 uppercase tracking-wide">Batch</label>
                        <select
                          id="register-batch"
                          name="batchId"
                          value={regBatchId}
                          onChange={(e) => setRegBatchId(e.target.value)}
                          disabled={optionsLoading}
                          required
                          className="w-full px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#D8E4E8] text-[#102044] text-xs font-semibold focus:border-[#475569] focus:ring-1 focus:ring-[#475569] outline-none transition-colors disabled:opacity-60"
                        >
                          <option value="">
                            {optionsLoading
                              ? "Loading batches..."
                              : availableBatches.length === 0
                                ? "No active batches available"
                                : "-- Select Batch --"}
                          </option>
                          {availableBatches.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {/* Year of Study */}
                    <div className="grid grid-cols-1 gap-3">
                      <div>
                        <label htmlFor="register-year" className="block text-[#102044] font-semibold text-xs mb-1 uppercase tracking-wide">Year of Study</label>
                        <select
                          id="register-year"
                          name="yearOfStudy"
                          value={regYear}
                          onChange={(e) => setRegYear(e.target.value)}
                          disabled={optionsLoading}
                          className="w-full px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#D8E4E8] text-[#102044] text-xs font-semibold focus:border-[#475569] focus:ring-1 focus:ring-[#475569] outline-none transition-colors disabled:opacity-60"
                        >
                          <option value="">
                            {optionsLoading ? "Loading years..." : "-- Select Year --"}
                          </option>
                          {yearOptions.map((y) => (
                            <option key={y.id} value={y.name}>
                              {y.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {/* Username (Readonly) & Mobile Number */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="register-username" className="block text-[#102044] font-semibold text-xs mb-1 uppercase tracking-wide">Username</label>
                        <div className="relative">
                          <User className="w-3.5 h-3.5 text-[#475569] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                          <input
                            id="register-username"
                            name="username"
                            type="text"
                            autoComplete="username"
                            value={regEmail}
                            className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#D8E4E8] text-[#475569] text-xs font-semibold select-none cursor-not-allowed"
                            placeholder="user@kgkite.ac.in"
                            readOnly
                          />
                        </div>
                      </div>

                      <div>
                        <label htmlFor="register-phone" className="block text-[#102044] font-semibold text-xs mb-1 uppercase tracking-wide">Mobile Number</label>
                        <div className="relative">
                          <Phone className="w-3.5 h-3.5 text-[#475569] absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                          <input
                            id="register-phone"
                            name="tel"
                            type="tel"
                            autoComplete="tel-national"
                            value={regPhone}
                            onChange={(e) => setRegPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && isRegFormInvalid) {
                                e.preventDefault();
                              }
                            }}
                            placeholder="9876543210"
                            className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#D8E4E8] text-[#102044] text-xs font-semibold focus:border-[#475569] focus:ring-1 focus:ring-[#475569] outline-none transition-colors placeholder:text-[#475569]/40"
                            required
                          />
                        </div>
                      </div>
                    </div>

                    {/* Registration Number & Roll Number */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="register-reg-number" className="block text-[#102044] font-semibold text-xs mb-1 uppercase tracking-wide">Registration Number</label>
                        <div className="relative">
                          <GraduationCap className="w-3.5 h-3.5 text-[#475569] absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                          <input
                            id="register-reg-number"
                            name="registerNumber"
                            type="text"
                            maxLength={15}
                            value={regRegisterNumber}
                            onChange={(e) => setRegRegisterNumber(e.target.value.toUpperCase().slice(0, 15))}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && isRegFormInvalid) {
                                e.preventDefault();
                              }
                            }}
                            placeholder="711721106001"
                            className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#D8E4E8] text-[#102044] text-xs font-semibold focus:border-[#475569] focus:ring-1 focus:ring-[#475569] outline-none transition-colors placeholder:text-[#475569]/40"
                            required
                          />
                        </div>
                      </div>

                      <div>
                        <label htmlFor="register-roll-number" className="block text-[#102044] font-semibold text-xs mb-1 uppercase tracking-wide">Roll Number</label>
                        <div className="relative">
                          <Hash className="w-3.5 h-3.5 text-[#475569] absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                          <input
                            id="register-roll-number"
                            name="rollNumber"
                            type="text"
                            maxLength={10}
                            value={regRollNumber}
                            onChange={(e) => setRegRollNumber(e.target.value.toUpperCase().slice(0, 10))}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && isRegFormInvalid) {
                                e.preventDefault();
                              }
                            }}
                            placeholder="21EC005"
                            className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#D8E4E8] text-[#102044] text-xs font-semibold focus:border-[#475569] focus:ring-1 focus:ring-[#475569] outline-none transition-colors placeholder:text-[#475569]/40"
                            required
                          />
                        </div>
                      </div>
                    </div>

                    {/* Password & Confirm Password */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="register-password" className="block text-[#102044] font-semibold text-xs mb-1 uppercase tracking-wide">Password</label>
                        <div className="relative">
                          <KeyRound className="w-3.5 h-3.5 text-[#475569] absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                          <input
                            id="register-password"
                            name="new-password"
                            type={showRegPassword ? 'text' : 'password'}
                            autoComplete="new-password"
                            value={regPassword}
                            onChange={(e) => setRegPassword(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && isRegFormInvalid) {
                                e.preventDefault();
                              }
                            }}
                            placeholder="••••••••"
                            className={`w-full pl-9 pr-8 py-2.5 py-2.5 rounded-xl bg-[#F8FAFC] border text-[#102044] text-xs font-semibold focus:ring-1 outline-none transition-colors placeholder:text-[#475569]/40 ${showPasswordMismatch
                                ? 'border-[#DC2626] focus:border-[#DC2626] focus:ring-[#DC2626]'
                                : 'border-[#D8E4E8] focus:border-[#475569] focus:ring-[#475569]'
                              }`}
                            required
                          />
                          <button
                            type="button"
                            onClick={() => setShowRegPassword(!showRegPassword)}
                            aria-label={showRegPassword ? 'Hide password' : 'Show password'}
                            className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[28px] min-h-[28px] flex items-center justify-center text-[#475569] hover:text-[#102044]"
                          >
                            {showRegPassword ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label htmlFor="register-confirm-password" className="block text-[#102044] font-semibold text-xs mb-1 uppercase tracking-wide">Re-enter Password</label>
                        <div className="relative">
                          <KeyRound className="w-3.5 h-3.5 text-[#475569] absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                          <input
                            id="register-confirm-password"
                            name="confirm-password"
                            type={showRegPassword ? 'text' : 'password'}
                            autoComplete="new-password"
                            value={regConfirmPassword}
                            onChange={(e) => setRegConfirmPassword(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && isRegFormInvalid) {
                                e.preventDefault();
                              }
                            }}
                            placeholder="••••••••"
                            className={`w-full pl-9 pr-3.5 py-2.5 py-2.5 rounded-xl bg-[#F8FAFC] border text-[#102044] text-xs font-semibold focus:ring-1 outline-none transition-colors placeholder:text-[#475569]/40 ${showPasswordMismatch
                                ? 'border-[#DC2626] focus:border-[#DC2626] focus:ring-[#DC2626]'
                                : 'border-[#D8E4E8] focus:border-[#475569] focus:ring-[#475569]'
                              }`}
                            required
                          />
                        </div>
                      </div>
                    </div>

                    {showPasswordMismatch && (
                      <p className="text-[#DC2626] text-xs font-semibold mt-0.5">
                        Passwords do not match.
                      </p>
                    )}

                    <button
                      type="submit"
                      disabled={isLoading || isRegFormInvalid}
                      className="w-full py-2.5 px-4 text-sm rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-md shadow-[#475569]/10 mt-1"
                    >
                      <span>Register & Send Verification OTP</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </form>

                </div>
              )}

            </div>

          </div>

        </div>

        {/* Main Content Area Close */}
      </main>

      {/* Footer Credits */}
      <footer className="w-full text-center py-4 relative z-10 shrink-0 text-xs text-[#4B5565]">
        <p className="text-xs text-[#334155] font-semibold select-none">
          © 2026 KGISL Institute of Technology • School of Innovation. All rights reserved.
        </p>
      </footer>

      {/* OTP Email Verification Modal */}
      {showOtpModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#102044]/60 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-md bg-white p-6 sm:p-8 border border-[#D8E4E8] shadow-2xl rounded-2xl space-y-5 text-center max-h-[90vh] overflow-y-auto">
            {otpSuccessRole ? (
              <div className="py-4 space-y-4 text-center" role="status" aria-live="polite">
                <div className="w-20 h-20 mx-auto rounded-full bg-[#16A34A]/15 flex items-center justify-center animate-in zoom-in-75 duration-300">
                  <div className="w-14 h-14 rounded-full bg-[#16A34A] flex items-center justify-center shadow-lg shadow-[#16A34A]/25">
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="white"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="w-8 h-8"
                      aria-hidden="true"
                    >
                      <path
                        d="M5 13l4 4L19 7"
                        style={{
                          strokeDasharray: 24,
                          strokeDashoffset: 0,
                          animation: 'otpTickDraw 0.45s ease-out forwards',
                        }}
                      />
                    </svg>
                  </div>
                </div>
                <style>{`@keyframes otpTickDraw { from { stroke-dashoffset: 24; } to { stroke-dashoffset: 0; } }`}</style>
                <div className="space-y-1.5">
                  <h3 className="text-lg font-bold text-[#102044]">Verification Successful!</h3>
                  <p className="text-xs font-medium text-[#374151]">
                    Your email has been successfully verified.
                  </p>
                  <p className="text-xs text-[#4B5565]">
                    Your EI HUB account is ready!
                  </p>
                </div>
                <p className="text-xs font-semibold text-[#16A34A] pt-1">
                  Redirecting to your dashboard...
                </p>
              </div>
            ) : (
              <>
                <div className="w-12 h-12 mx-auto rounded-2xl bg-[#F1F5F9] text-[#475569] flex items-center justify-center border border-[#CBD5E1] shadow-sm">
                  <Mail className="w-6 h-6" />
                </div>

                <div>
                  <h3 className="text-base font-semibold text-[#102044]">Enter OTP Verification Code</h3>
                  <p className="text-xs text-[#475569] mt-1 font-semibold">
                    We sent a 6-digit OTP code to <span className="font-semibold text-[#475569]">{regEmail}</span>
                  </p>
                </div>

                <form onSubmit={handleVerifyOtpSubmit} noValidate className="space-y-4">
                  <div>
                    <input
                      id="register-otp"
                      name="otp"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      aria-label="Enter 6 digit OTP verification code"
                      maxLength={6}
                      value={inputOtp}
                      disabled={isLoading}
                      onChange={(e) => {
                        setOtpError('');
                        setInputOtp(e.target.value.replace(/\D/g, '').slice(0, 6));
                      }}
                      placeholder="ENTER 6 DIGIT OTP"
                      className={`w-full text-center tracking-[0.45em] sm:tracking-[1em] placeholder:tracking-normal text-lg sm:text-xl font-mono py-3 rounded-2xl bg-white border ${
                        otpError ? 'border-red-400 focus:border-red-500 focus:ring-red-500' : 'border-[#D8E4E8] focus:border-[#475569] focus:ring-[#475569]'
                      } text-[#475569] font-semibold placeholder:text-xs placeholder:text-[#475569] placeholder:font-sans focus:ring-1 outline-none disabled:opacity-60`}
                      autoFocus
                    />
                  </div>

                  {otpError && (
                    <div role="alert" className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs font-medium text-[#DC2626] flex items-start gap-2 text-left">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" aria-hidden="true" />
                      <span>{otpError}</span>
                    </div>
                  )}

                  <div className="flex items-center justify-between text-xs text-[#475569] px-1">
                    <span>Didn't receive code?</span>
                    <button
                      type="button"
                      disabled={otpTimer > 0 || isLoading}
                      onClick={handleResendOtp}
                      className={`font-bold transition-colors ${
                        otpTimer > 0 ? 'text-[#94A3B8] cursor-not-allowed' : 'text-[#475569] hover:text-[#102044] underline'
                      }`}
                    >
                      {otpTimer > 0 ? `Resend in ${otpTimer}s` : 'Resend OTP'}
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-3 pt-2">
                    <button
                      type="button"
                      disabled={isLoading}
                      onClick={() => {
                        setOtpError('');
                        setShowOtpModal(false);
                      }}
                      className="px-4 py-2 text-[#475569] hover:text-[#102044] text-xs font-bold transition-colors disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={isLoading}
                      className="px-6 py-2.5 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-semibold text-xs shadow-md shadow-[#475569]/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
                    >
                      {isLoading ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                          <span>Verifying...</span>
                        </>
                      ) : (
                        'Verify OTP & Register'
                      )}
                    </button>
                  </div>
                </form>
              </>
            )}
          </div>
        </div>
      )}

    </div>
  );
};
