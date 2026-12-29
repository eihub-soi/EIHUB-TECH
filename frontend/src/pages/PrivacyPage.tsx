import React from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, Database, Download, Lock, ShieldCheck, Trash2 } from "lucide-react";

export const PrivacyPage: React.FC = () => {
  return (
    <div className="min-h-screen bg-[#F6F7F9] text-[#111827] py-8 px-4 sm:px-6">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex items-center justify-between gap-3">
          <Link
            to="/"
            className="inline-flex items-center gap-2 min-h-[44px] px-3 rounded-lg bg-white border border-[#111827]/10 text-xs font-semibold text-[#0B1F4A] hover:bg-[#ECEFF3] transition-colors"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            Back to EI HUB
          </Link>
          <span className="text-xs font-medium text-[#4B5565]">EI HUB • Privacy &amp; Data Policy</span>
        </div>

        <div className="bg-white border border-[#111827]/10 rounded-2xl p-6 sm:p-8 shadow-card space-y-6">
          <div>
            <h1 className="text-2xl font-bold text-[#0B1F4A] tracking-tight">
              Privacy &amp; Data Protection
            </h1>
            <p className="text-sm text-[#4B5565] mt-1">
              How EI HUB collects, protects, retains, exports, and deletes institutional laboratory records.
            </p>
          </div>

          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-[#111827] flex items-center gap-2">
              <Database className="w-4 h-4 text-[#1D4ED8]" aria-hidden="true" />
              1. Information We Collect
            </h2>
            <p className="text-xs sm:text-sm text-[#4B5565] leading-relaxed">
              EI HUB stores only the institutional information required for laboratory operations: your institutional email address, full name, role (Student, Faculty, or Admin), department, register/roll or faculty ID, optional phone number, component borrow requests, return inspection records, and system notifications.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-[#111827] flex items-center gap-2">
              <Lock className="w-4 h-4 text-[#1D4ED8]" aria-hidden="true" />
              2. Security &amp; Access Controls
            </h2>
            <p className="text-xs sm:text-sm text-[#4B5565] leading-relaxed">
              Authentication is handled via Firebase Authentication over HTTPS with HSTS enabled. All API requests pass through an HMAC-signed edge proxy and are strictly authorized per user role and ownership on the backend. EI HUB does not sell data or run third-party advertising trackers.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-[#111827] flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#1D4ED8]" aria-hidden="true" />
              3. Data Retention
            </h2>
            <p className="text-xs sm:text-sm text-[#4B5565] leading-relaxed">
              Operational notification logs, email delivery logs, OTP verification records, and audit logs are automatically pruned after 90 days. Active borrow and inventory ledger records are retained for institutional accountability.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-[#111827] flex items-center gap-2">
              <Download className="w-4 h-4 text-[#1D4ED8]" aria-hidden="true" />
              4. Exporting Your Data
            </h2>
            <p className="text-xs sm:text-sm text-[#4B5565] leading-relaxed">
              Signed-in users can download a complete JSON copy of their profile, component requests, return records, and notifications anytime from their <strong>Profile</strong> page using the <strong>Export My Data</strong> button.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-[#111827] flex items-center gap-2">
              <Trash2 className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
              5. Account &amp; Data Deletion
            </h2>
            <p className="text-xs sm:text-sm text-[#4B5565] leading-relaxed">
              Signed-in users with no active borrowed components or pending requests can permanently delete their account directly from their <strong>Profile</strong> page using <strong>Delete My Account</strong> and explicit confirmation. Account deletion removes your profile, contact details, and notifications, while retaining anonymized component request/return ledger entries for institutional inventory accountability. You may also contact{" "}
              <a href="mailto:eihubsoi@gmail.com" className="text-[#1D4ED8] font-medium hover:underline">
                eihubsoi@gmail.com
              </a>{" "}
              for assistance.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
};
