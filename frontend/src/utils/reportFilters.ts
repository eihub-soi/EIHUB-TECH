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
  stockCondition?: string;
}

export const toIsoDateInput = (d: Date): string => {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
};

function parseIstDateStr(dateStr: string, endOfDay = false): Date {
  const clean = dateStr.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return new Date(NaN);
  return new Date(`${clean}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}+05:30`);
}

function shiftIstDate(baseIso: string, deltaDays: number): string {
  const base = parseIstDateStr(baseIso, false);
  base.setUTCDate(base.getUTCDate() + deltaDays);
  return toIsoDateInput(base);
}

export function resolveDatePresetRange(
  preset: DatePreset,
  now: Date = new Date(),
): { fromDate: string; toDate: string } {
  const today = toIsoDateInput(now);
  if (preset === "today") {
    return { fromDate: today, toDate: today };
  }
  if (preset === "last7") {
    return { fromDate: shiftIstDate(today, -6), toDate: today };
  }
  if (preset === "last30") {
    return { fromDate: shiftIstDate(today, -29), toDate: today };
  }
  if (preset === "thisMonth") {
    return { fromDate: `${today.slice(0, 7)}-01`, toDate: today };
  }
  if (preset === "thisYear") {
    return { fromDate: `${today.slice(0, 4)}-01-01`, toDate: today };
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
  const from = fromDate ? parseIstDateStr(fromDate, false) : null;
  const to = toDate ? parseIstDateStr(toDate, true) : null;

  return items.filter((item) => {
    const val = item[dateField];
    if (!val) return false;
    const itemDate = parseUTCDate(val);
    if (Number.isNaN(itemDate.getTime())) return false;

    if (from && !Number.isNaN(from.getTime()) && itemDate < from) return false;
    if (to && !Number.isNaN(to.getTime()) && itemDate > to) return false;
    return true;
  });
}

function isTimestampInRange(val: unknown, from: Date | null, to: Date | null): boolean {
  if (!val) return false;
  const itemDate = parseUTCDate(val as string | number | Date);
  if (Number.isNaN(itemDate.getTime())) return false;
  if (from && !Number.isNaN(from.getTime()) && itemDate < from) return false;
  if (to && !Number.isNaN(to.getTime()) && itemDate > to) return false;
  return true;
}

export function filterReportComponents<T extends Record<string, any>>(
  rawComponents: T[],
  filters: ReportFilterCriteria,
): T[] {
  const category = filters.category || "All";
  const component = filters.component || "All";
  const stockCondition = (filters.stockCondition || "All").trim().toLowerCase();
  // Components that existed up to the selected end date must remain visible;
  // do not exclude components created prior to fromDate.
  const to = filters.toDate ? parseIstDateStr(filters.toDate, true) : null;
  const dateFiltered = !to || Number.isNaN(to.getTime())
    ? rawComponents
    : rawComponents.filter((c) => {
        const createdVal = c.created_at || c.updated_at;
        if (!createdVal) return true;
        const createdDate = parseUTCDate(createdVal);
        if (Number.isNaN(createdDate.getTime())) return true;
        return createdDate <= to;
      });
  return dateFiltered
    .filter((c) => {
      if (category !== "All" && c.category !== category) return false;
      if (component !== "All" && c.name !== component) return false;
      if (stockCondition !== "all") {
        const cond = String(c.stock_condition || "New").trim().toLowerCase();
        if (cond !== stockCondition) return false;
      }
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
  rawComponents?: Array<{ name?: string; stock_condition?: string }>,
): T[] {
  const category = filters.category || "All";
  const component = filters.component || "All";
  const student = filters.student || "All";
  const department = filters.department || "All";
  const faculty = filters.faculty || "All";
  const status = (filters.status || "All").toLowerCase();
  const stockCondition = (filters.stockCondition || "All").trim().toLowerCase();
  const componentConditionByName =
    stockCondition !== "all" && Array.isArray(rawComponents)
      ? new Map(
          rawComponents
            .filter((c) => c?.name)
            .map((c) => [String(c.name).trim().toLowerCase(), String(c.stock_condition || "New").trim().toLowerCase()]),
        )
      : null;

  const from = filters.fromDate ? parseIstDateStr(filters.fromDate, false) : null;
  const to = filters.toDate ? parseIstDateStr(filters.toDate, true) : null;
  const hasDateRange = Boolean((from && !Number.isNaN(from.getTime())) || (to && !Number.isNaN(to.getTime())));

  const dateFiltered = !hasDateRange
    ? rawRequests
    : rawRequests.filter((r) =>
        isTimestampInRange(r.requested_at || r.created_at, from, to) ||
        isTimestampInRange(r.approved_at || r.reviewed_at, from, to) ||
        isTimestampInRange(r.return_requested_at, from, to) ||
        isTimestampInRange(r.returned_at, from, to),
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
    if (stockCondition !== "all") {
      const reqCond = r.stock_condition
        ? String(r.stock_condition).trim().toLowerCase()
        : componentConditionByName?.get(String(r.component_name || "").trim().toLowerCase());
      if (reqCond && reqCond !== stockCondition) return false;
      if (!reqCond && componentConditionByName && componentConditionByName.size > 0) return false;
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
  if (filters.stockCondition && filters.stockCondition !== "All") parts.push(`Condition: ${filters.stockCondition}`);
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
