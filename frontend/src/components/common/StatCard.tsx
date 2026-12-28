import React from "react";
import { LucideIcon, TrendingDown, TrendingUp } from "lucide-react";

interface StatCardProps {
  title: string;
  value: string | number;
  subtitle?: string;
  icon: LucideIcon;
  colorVariant?: "indigo" | "emerald" | "amber" | "rose" | "gold";
  trend?: { value: string; isPositive: boolean };
  roleTheme?: "student" | "faculty" | "admin";
}

const VARIANT_STYLES: Record<NonNullable<StatCardProps["colorVariant"]>, { iconBg: string; iconColor: string; dot: string }> = {
  indigo: {
    iconBg: "bg-[#EFF6FF] border border-blue-200/70",
    iconColor: "text-[#1D4ED8]",
    dot: "bg-[#1D4ED8]",
  },
  emerald: {
    iconBg: "bg-emerald-50 border border-emerald-200/70",
    iconColor: "text-[#16A34A]",
    dot: "bg-[#16A34A]",
  },
  amber: {
    iconBg: "bg-amber-50 border border-amber-200/70",
    iconColor: "text-[#B45309]",
    dot: "bg-[#B45309]",
  },
  rose: {
    iconBg: "bg-red-50 border border-red-200/70",
    iconColor: "text-[#DC2626]",
    dot: "bg-[#DC2626]",
  },
  gold: {
    iconBg: "bg-amber-50 border border-amber-200/70",
    iconColor: "text-[#B45309]",
    dot: "bg-[#B45309]",
  },
};

export const StatCard: React.FC<StatCardProps> = ({
  title,
  value,
  subtitle,
  icon: Icon,
  colorVariant = "indigo",
  trend,
}) => {
  const styles = VARIANT_STYLES[colorVariant] || VARIANT_STYLES.indigo;

  return (
    <div className="rounded-xl bg-white border border-[#111827]/8 p-4 sm:p-5 shadow-card transition-colors duration-150 hover:border-[#111827]/15">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 sm:gap-2">
            <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${styles.dot}`} aria-hidden="true" />
            <p className="text-[11px] sm:text-xs font-medium text-[#4B5565] leading-snug">{title}</p>
          </div>
          <p className="mt-2 sm:mt-2.5 text-2xl font-semibold tracking-tight text-[#111827] tabular-nums">
            {value}
          </p>
        </div>

        <div className={`flex h-7 w-7 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-lg ${styles.iconBg} ${styles.iconColor}`}>
          <Icon className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
        </div>
      </div>

      {(subtitle || trend) && (
        <div className="mt-3 pt-3 border-t border-[#111827]/6 flex items-center justify-between gap-2 text-xs">
          {subtitle ? (
            <span className="text-[#6B7280] truncate">{subtitle}</span>
          ) : (
            <span />
          )}
          {trend && (
            <span
              className={`inline-flex items-center gap-1 font-medium tabular-nums shrink-0 ${
                trend.isPositive ? "text-[#16A34A]" : "text-[#DC2626]"
              }`}
            >
              {trend.isPositive ? (
                <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <TrendingDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {trend.value}
            </span>
          )}
        </div>
      )}
    </div>
  );
};
