import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import { Avatar } from "../../components/common/Avatar";
import { apiRequest } from "../../utils/api";
import { toast } from "sonner";
import {
  Download,
  ExternalLink,
  Mail,
  GraduationCap,
  ShieldCheck,
  Phone,
  ShieldAlert,
  Trash2,
  User,
} from "lucide-react";

export const StudentProfile: React.FC = () => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [exporting, setExporting] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  if (!user) return null;

  const handleDeleteMyAccount = async () => {
    if (deleting) return;
    if (deleteConfirmText.trim().toUpperCase() !== "DELETE") {
      setDeleteError("Please type DELETE to confirm permanent account deletion.");
      return;
    }
    setDeleting(true);
    setDeleteError("");
    try {
      await apiRequest("/api/profiles/me/delete", {
        method: "POST",
        body: JSON.stringify({ confirm_text: deleteConfirmText.trim() }),
      });
      toast.success("Your account has been permanently deleted.");
      await logout();
      navigate("/", { replace: true });
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Unable to delete your account.");
    } finally {
      setDeleting(false);
    }
  };

  const handleExportMyData = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const data = await apiRequest("/api/profiles/me/export");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `eihub-my-data-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success("Your data export has been downloaded.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Unable to export your data.");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-[#111827] tracking-tight">
          {user.role === "student"
            ? "Student Profile"
            : user.role === "faculty"
              ? "Faculty Profile"
              : "Administrator Profile"}
        </h1>
        <p className="text-xs text-gray-700 mt-0.5">
          Manage your lab identification credentials and contact details
        </p>
      </div>

      <div className="p-4 sm:p-6 rounded-xl bg-white border border-[#111827]/8 shadow-card space-y-5 sm:space-y-6">
        <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4 border-b border-[#E5E7EB] pb-5 sm:pb-6 text-center sm:text-left">
          <Avatar user={user} size="xl" className="" alt={user.full_name} />
          <div>
            <h2 className="text-xl font-bold text-[#111827]">{user.full_name}</h2>
            {user.role === "student" && (
              <p className="text-xs text-gray-700 font-mono mt-0.5">
                Reg No: {user.register_number || "N/A"}
              </p>
            )}
            {user.role === "faculty" && (
              <p className="text-xs text-gray-700 font-mono mt-0.5">
                Faculty ID: {user.id.slice(0, 8).toUpperCase()}
              </p>
            )}
            <span className="mt-2 inline-block px-3 py-0.5 rounded-full text-[10px] font-bold bg-[#E6F0FF] text-indigo-900 border border-[#60A5FA]">
              Department of{" "}
              {user.department || "Electronics & Instrumentation (EIE)"}
            </span>
          </div>
        </div>

        <div className="p-3 rounded-2xl bg-indigo-950/20 border border-[#60A5FA] text-[10px] text-gray-700 flex items-start gap-2">
          <ShieldAlert className="w-4 h-4 text-blue-900 shrink-0 mt-0.5" />
          <p>
            For security, core identification and contact details (Name,
            Department, Role, Email, Mobile, and ID) are synchronized with
            institutional directories and managed by your administrator.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 text-xs">
          {/* Email Address - Static */}
          <div className="p-3.5 sm:p-4 rounded-xl bg-[#F6F7F9] border border-[#111827]/8 space-y-1 min-w-0">
            <p className="text-[#4B5565] text-[11px] flex items-center gap-1.5">
              <Mail className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" /> Email Address
            </p>
            <p className="font-semibold text-[#111827] break-all">{user.email || "N/A"}</p>
          </div>

          {/* Mobile Number - Read-Only */}
          <div className="p-3.5 sm:p-4 rounded-xl bg-[#F6F7F9] border border-[#111827]/8 space-y-1 min-w-0">
            <p className="text-[#4B5565] text-[11px] flex items-center gap-1.5">
              <Phone className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" /> Mobile Number
            </p>
            <p className="font-semibold text-[#111827]">
              {user.phone || "No mobile number added"}
            </p>
          </div>

          {/* Username - Read-Only */}
          <div className="p-3.5 sm:p-4 rounded-xl bg-[#F6F7F9] border border-[#111827]/8 space-y-1 min-w-0">
            <p className="text-[#4B5565] text-[11px] flex items-center gap-1.5">
              <User className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" /> Username
            </p>
            <p className="font-semibold text-[#111827] break-all">
              {user.username || user.email}
            </p>
          </div>

          {/* Role Privilege */}
          <div className="p-4 rounded-2xl bg-white border border-white/5 space-y-1">
            <p className="text-gray-700 text-[10px] flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-blue-900" /> Role
              Privilege
            </p>
            <p className="font-semibold text-[#111827] capitalize">{user.role}</p>
          </div>

          {/* Department */}
          <div className="p-4 rounded-2xl bg-white border border-white/5 space-y-1">
            <p className="text-gray-700 text-[10px] flex items-center gap-1.5">
              <GraduationCap className="w-3.5 h-3.5 text-blue-900" />{" "}
              Department
            </p>
            <p className="font-semibold text-[#111827]">
              {user.department || "Electronics & Instrumentation (EIE)"}
            </p>
          </div>

          {/* Institution */}
          <div className="p-4 rounded-2xl bg-white border border-white/5 space-y-1">
            <p className="text-gray-700 text-[10px] flex items-center gap-1.5">
              <GraduationCap className="w-3.5 h-3.5 text-blue-900" />{" "}
              Institution / College
            </p>
            <p className="font-semibold text-[#111827]">
              {user.institution || "KGISL Institute of Technology"}
            </p>
          </div>

          {/* Account Status */}
          <div className="p-4 rounded-2xl bg-white border border-white/5 space-y-1">
            <p className="text-gray-700 text-[10px] flex items-center gap-1.5">
              <ShieldCheck
                className={`w-3.5 h-3.5 ${user.is_active ? "text-emerald-900" : "text-rose-900"}`}
              />{" "}
              Account Status
            </p>
            <p
              className={`font-semibold ${user.is_active ? "text-emerald-900" : "text-rose-900"}`}
            >
              {user.is_active ? "Verified & Active" : "Suspended"}
            </p>
          </div>

          {user.role === "student" && (
            <>
              {/* Register Number */}
              <div className="p-4 rounded-2xl bg-white border border-white/5 space-y-1">
                <p className="text-gray-700 text-[10px] flex items-center gap-1.5">
                  <GraduationCap className="w-3.5 h-3.5 text-blue-900" />{" "}
                  Register Number
                </p>
                <p className="font-semibold text-[#111827] font-mono">
                  {user.register_number || "N/A"}
                </p>
              </div>

              {/* Roll Number */}
              <div className="p-4 rounded-2xl bg-white border border-white/5 space-y-1">
                <p className="text-gray-700 text-[10px] flex items-center gap-1.5">
                  <GraduationCap className="w-3.5 h-3.5 text-blue-900" /> Roll
                  Number
                </p>
                <p className="font-semibold text-[#111827] font-mono">
                  {user.roll_number || "N/A"}
                </p>
              </div>

              {/* Assigned Batch */}
              <div className="p-4 rounded-2xl bg-white border border-white/5 space-y-1">
                <p className="text-gray-700 text-[10px] flex items-center gap-1.5">
                  <GraduationCap className="w-3.5 h-3.5 text-blue-900" /> Batch
                </p>
                <p className="font-semibold text-[#111827] font-mono">
                  {user.batch_name || "N/A"}
                </p>
              </div>
            </>
          )}

          {user.role === "faculty" && (
            <div className="p-4 rounded-2xl bg-white border border-white/5 space-y-1">
              <p className="text-gray-700 text-[10px] flex items-center gap-1.5">
                <GraduationCap className="w-3.5 h-3.5 text-blue-900" /> Faculty
                ID
              </p>
              <p className="font-semibold text-[#111827] font-mono">
                {user.faculty_id || "N/A"}
              </p>
            </div>
          )}
        </div>

        <div className="pt-4 border-t border-[#E5E7EB] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-[#111827]">Privacy &amp; Personal Data</p>
            <p className="text-[11px] text-[#4B5565] mt-0.5">
              Download a JSON copy of your profile, requests, returns, and notifications.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/privacy"
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-lg border border-[#111827]/12 bg-white text-xs font-semibold text-[#111827] hover:bg-[#ECEFF3] transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              Privacy Policy
            </Link>
            <button
              type="button"
              onClick={handleExportMyData}
              disabled={exporting}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-semibold transition-colors disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              {exporting ? "Exporting..." : "Export My Data"}
            </button>
          </div>
        </div>

        <div className="pt-4 border-t border-[#E5E7EB] space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-[#DC2626]">Delete Account</p>
              <p className="text-[11px] text-[#4B5565] mt-0.5">
                Permanently removes your profile, contact info, and notifications. Component request/return history is retained for institutional inventory accountability. Requires no active borrowed components or pending requests.
              </p>
            </div>
            {!showDeleteConfirm && (
              <button
                type="button"
                onClick={() => {
                  setShowDeleteConfirm(true);
                  setDeleteConfirmText("");
                  setDeleteError("");
                }}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-[#DC2626] text-xs font-semibold transition-colors shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                Delete My Account
              </button>
            )}
          </div>

          {showDeleteConfirm && (
            <div className="p-4 rounded-xl border border-red-200 bg-red-50/70 space-y-3">
              <p className="text-xs font-semibold text-[#991B1B]">
                Confirm Permanent Account Deletion
              </p>
              <p className="text-xs text-[#7F1D1D]">
                This action cannot be undone. Type <strong>DELETE</strong> below to permanently delete your account.
              </p>
              <input
                type="text"
                value={deleteConfirmText}
                onChange={(e) => {
                  setDeleteConfirmText(e.target.value);
                  if (deleteError) setDeleteError("");
                }}
                placeholder="Type DELETE to confirm"
                aria-label="Type DELETE to confirm account deletion"
                className="w-full sm:max-w-xs px-3 py-2 min-h-[44px] rounded-lg border border-red-300 bg-white text-xs text-[#111827] focus:outline-none focus:ring-2 focus:ring-red-500"
              />
              {deleteError && (
                <p className="text-xs font-medium text-[#DC2626]" role="alert">
                  {deleteError}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowDeleteConfirm(false);
                    setDeleteConfirmText("");
                    setDeleteError("");
                  }}
                  disabled={deleting}
                  className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-lg border border-[#111827]/12 bg-white text-xs font-semibold text-[#111827] hover:bg-[#ECEFF3] transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleDeleteMyAccount}
                  disabled={deleting || deleteConfirmText.trim().toUpperCase() !== "DELETE"}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-semibold transition-colors disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  {deleting ? "Deleting..." : "Permanently Delete Account"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
