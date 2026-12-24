import React from "react";
import { Phone } from "lucide-react";

interface StudentPhoneLinkProps {
  phone?: string | null;
  className?: string;
  showIcon?: boolean;
}

/**
 * Formats a student's registered phone number as a clickable `tel:` link
 * for Admin and Faculty, or displays "Not Provided" when unavailable.
 */
export const StudentPhoneLink: React.FC<StudentPhoneLinkProps> = ({
  phone,
  className = "",
  showIcon = true,
}) => {
  const raw = typeof phone === "string" ? phone.trim() : "";
  const sanitizedTel = raw.replace(/[^+\d]/g, "");
  const digitCount = sanitizedTel.replace(/\D/g, "").length;

  if (!raw || digitCount < 3) {
    return <span className={`text-[#6B7280] italic ${className}`}>Not Provided</span>;
  }

  return (
    <a
      href={`tel:${sanitizedTel}`}
      className={`inline-flex items-center gap-1 font-mono font-semibold text-[#1D4ED8] hover:text-[#0B1F4A] hover:underline ${className}`}
      title={`Call ${raw}`}
    >
      {showIcon && <Phone className="w-3 h-3 shrink-0" aria-hidden="true" />}
      <span>{raw}</span>
    </a>
  );
};
