import { parseUTCDate } from "./timestamp";

export type DatePreset =
  | "all"
  | "today"
  | "last7"
  | "last30"
  | "thisMonth"
  | "thisYear"
  | "custom";

export interface ReportFilterCriteria {
  fromDate?: string;
  toDate?: string;
  category?: string;
  component?: string;
  department?: string;
  student?: string;
  faculty?: string;
  status?: string;
}

export const toIsoDateInput = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

export function resolveDatePresetRange(
  preset: DatePreset,
  now: Date = new Date(),
): { fromDate: string; toDate: string } {
  if (preset === "today") {
    const today = toIsoDateInput(now);
    return { fromDate: today, toDate: today };
  }
  if (preset === "last7") {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
    return { fromDate: toIsoDateInput(start), toDate: toIsoDateInput(now) };
  }
  if (preset === "last30") {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29);
    return { fromDate: toIsoDateInput(start), toDate: toIsoDateInput(now) };
  }
  if (preset === "thisMonth") {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    return { fromDate: toIsoDateInput(start), toDate: toIsoDateInput(now) };
  }
  if (preset === "thisYear") {
    const start = new Date(now.getFullYear(), 0, 1);
    return { fromDate: toIsoDateInput(start), toDate: toIsoDateInput(now) };
  }
  return { fromDate: "", toDate: "" };
}

export function filterByDate<T extends Record<string, any>>(
  items: T[],
  dateField: string,
  fromDate?: string,
  toDate?: string,
): T[] {
  if (!fromDate && !toDate) return items;
  return items.filter((item) => {
    const val = item[dateField];
    if (!val) return false;
    const itemDate = parseUTCDate(val);
    if (Number.isNaN(itemDate.getTime())) return false;

    if (fromDate) {
      const from = new Date(fromDate);
      from.setHours(0, 0, 0, 0);
      if (itemDate < from) return false;
    }
    if (toDate) {
      const to = new Date(toDate);
      to.setHours(23, 59, 59, 999);
      if (itemDate > to) return false;
    }
    return true;
  });
}

export function filterReportComponents<T extends Record<string, any>>(
  rawComponents: T[],
  filters: ReportFilterCriteria,
): T[] {
  const category = filters.category || "All";
  const component = filters.component || "All";
  const dateFiltered = filterByDate(
    rawComponents,
    "created_at",
    filters.fromDate,
    filters.toDate,
  );
  return dateFiltered
    .filter((c) => {
      if (category !== "All" && c.category !== category) return false;
      if (component !== "All" && c.name !== component) return false;
      return true;
    })
    .map((c) => {
      const total = Number(c.total_stock ?? 0);
      const avail =
        typeof c.available_stock === "number" && Number.isFinite(c.available_stock)
          ? Math.max(0, Math.min(total, c.available_stock))
          : total;
      const borrowed =
        typeof c.borrowed_stock === "number" && Number.isFinite(c.borrowed_stock)
          ? Math.max(0, c.borrowed_stock)
          : Math.max(0, total - avail);
      return {
        ...c,
        total_stock: total,
        available_stock: avail,
        borrowed_stock: borrowed,
      };
    });
}

export function filterReportRequests<T extends Record<string, any>>(
  rawRequests: T[],
  filters: ReportFilterCriteria,
): T[] {
  const category = filters.category || "All";
  const component = filters.component || "All";
  const student = filters.student || "All";
  const department = filters.department || "All";
  const faculty = filters.faculty || "All";
  const status = (filters.status || "All").toLowerCase();

  const dateFiltered = filterByDate(
    rawRequests,
    "requested_at",
    filters.fromDate,
    filters.toDate,
  );
  return dateFiltered.filter((r) => {
    if (category !== "All" && r.component_category !== category) return false;
    if (component !== "All" && r.component_name !== component) return false;
    if (student !== "All" && r.student_name !== student) return false;
    if (department !== "All" && r.student_department !== department) return false;
    if (
      faculty !== "All" &&
      r.approved_by_name !== faculty &&
      r.return_reviewed_by_name !== faculty
    ) {
      return false;
    }
    if (status !== "all" && (r.status || "").toLowerCase() !== status) {
      return false;
    }
    return true;
  });
}

export function formatReportDateRangeText(fromDate?: string, toDate?: string): string {
  if (!fromDate && !toDate) return "All Time (First to Latest)";
  const formatDt = (d: string) =>
    new Intl.DateTimeFormat("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(new Date(d));
  if (fromDate && toDate) {
    return `${formatDt(fromDate)} – ${formatDt(toDate)}`;
  }
  return fromDate ? `From ${formatDt(fromDate)}` : toDate ? `Until ${formatDt(toDate)}` : "All Time (First to Latest)";
}

export function formatReportFiltersSummary(filters: ReportFilterCriteria): string {
  const parts: string[] = [];
  if (filters.category && filters.category !== "All") parts.push(`Cat: ${filters.category}`);
  if (filters.component && filters.component !== "All") parts.push(`Comp: ${filters.component}`);
  if (filters.student && filters.student !== "All") parts.push(`Student: ${filters.student}`);
  if (filters.department && filters.department !== "All") parts.push(`Dept: ${filters.department}`);
  if (filters.faculty && filters.faculty !== "All") parts.push(`Faculty: ${filters.faculty}`);
  if (filters.status && filters.status !== "All") parts.push(`Status: ${filters.status}`);
  return parts.length > 0 ? parts.join(", ") : "None";
}

export function getReportFilename(
  reportType: string,
  format: "pdf" | "xlsx",
  fromDate?: string,
  toDate?: string,
): string {
  const formatDateForName = (dateStr?: string) => {
    if (!dateStr) return "";
    const parts = dateStr.split("-");
    if (parts.length !== 3) return "";
    return `${parts[2]}-${parts[1]}-${parts[0]}`;
  };

  const prefix = reportType.includes("Inventory")
    ? "EIHUB_Enterprise_Report"
    : "EIHUB_Transaction_Report";
  const formattedFrom = formatDateForName(fromDate);
  const formattedTo = formatDateForName(toDate);
  if (formattedFrom && formattedTo) {
    return `${prefix}_(${formattedFrom}_to_${formattedTo}).${format}`;
  }
  const todayIso = new Date().toISOString().split("T")[0];
  return `${prefix}_${todayIso}.${format}`;
}
