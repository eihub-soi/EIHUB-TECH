import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { mockEngine } from "../../services/mockEngine";
import { generateEnterpriseReportPdf } from "../../utils/pdfGenerator";
import { exportEnterpriseReportExcel } from "../../utils/excelExport";
import { computeReportAnalytics } from "../../utils/reportAnalytics";
import { downloadReportCsv, downloadReportSql } from "../../services/reportService";
import { formatTimestamp, parseUTCDate } from "../../utils/timestamp";
import { useAuth } from "../../contexts/AuthContext";
import { toast } from "sonner";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import {
  FileText,
  Eye,
  Printer,
  Mail,
  FileSpreadsheet,
  FileCode,
  QrCode,
  Filter,
  RotateCcw,
  X,
} from "lucide-react";
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip as ChartTooltip,
} from "recharts";

type DatePreset =
  | "all"
  | "today"
  | "last7"
  | "last30"
  | "thisMonth"
  | "thisYear"
  | "custom";

const getReportFilename = (
  reportType: string,
  format: "pdf" | "xlsx" | "csv" | "sql",
  fromDate?: string,
  toDate?: string,
) => {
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
};

const toIsoDateInput = (d: Date) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

export const ReportsAnalytics: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [reportType, setReportType] = useState("Inventory Report");
  const [exportingFormat, setExportingFormat] = useState<
    "pdf" | "xlsx" | "csv" | "sql" | null
  >(null);

  // Date & Attribute Filters
  const [datePreset, setDatePreset] = useState<DatePreset>("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [appliedFromDate, setAppliedFromDate] = useState("");
  const [appliedToDate, setAppliedToDate] = useState("");

  const [categoryFilter, setCategoryFilter] = useState("All");
  const [componentFilter, setComponentFilter] = useState("All");
  const [studentFilter, setStudentFilter] = useState("All");
  const [departmentFilter, setDepartmentFilter] = useState("All");
  const [facultyFilter, setFacultyFilter] = useState("All");
  const [statusFilter, setStatusFilter] = useState("All");

  // Modals
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [exportCsv, setExportCsv] = useState(true);
  const [exportPdf, setExportPdf] = useState(true);
  const [previewPdfUrl, setPreviewPdfUrl] = useState<string | null>(null);

  const [rawComponents, setRawComponents] = useState<any[]>([]);
  const [rawRequests, setRawRequests] = useState<any[]>([]);

  useEscapeKey(() => setIsExportModalOpen(false), isExportModalOpen);
  useEscapeKey(() => {
    if (previewPdfUrl) {
      URL.revokeObjectURL(previewPdfUrl);
      setPreviewPdfUrl(null);
    }
  }, previewPdfUrl !== null);

  React.useEffect(() => {
    setRawComponents(mockEngine.getComponents());
    setRawRequests(mockEngine.getRequests());
    mockEngine.syncWithD1(true);

    const unsubscribe = mockEngine.subscribe(() => {
      setRawComponents(mockEngine.getComponents());
      setRawRequests(mockEngine.getRequests());
    });
    return unsubscribe;
  }, []);

  const handleSelectDatePreset = (preset: DatePreset) => {
    setDatePreset(preset);
    const now = new Date();
    if (preset === "all") {
      setFromDate("");
      setToDate("");
      setAppliedFromDate("");
      setAppliedToDate("");
    } else if (preset === "today") {
      const today = toIsoDateInput(now);
      setFromDate(today);
      setToDate(today);
      setAppliedFromDate(today);
      setAppliedToDate(today);
    } else if (preset === "last7") {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
      const from = toIsoDateInput(start);
      const to = toIsoDateInput(now);
      setFromDate(from);
      setToDate(to);
      setAppliedFromDate(from);
      setAppliedToDate(to);
    } else if (preset === "last30") {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29);
      const from = toIsoDateInput(start);
      const to = toIsoDateInput(now);
      setFromDate(from);
      setToDate(to);
      setAppliedFromDate(from);
      setAppliedToDate(to);
    } else if (preset === "thisMonth") {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      const from = toIsoDateInput(start);
      const to = toIsoDateInput(now);
      setFromDate(from);
      setToDate(to);
      setAppliedFromDate(from);
      setAppliedToDate(to);
    } else if (preset === "thisYear") {
      const start = new Date(now.getFullYear(), 0, 1);
      const from = toIsoDateInput(start);
      const to = toIsoDateInput(now);
      setFromDate(from);
      setToDate(to);
      setAppliedFromDate(from);
      setAppliedToDate(to);
    }
  };

  const handleResetFilters = () => {
    setDatePreset("all");
    setFromDate("");
    setToDate("");
    setAppliedFromDate("");
    setAppliedToDate("");
    setCategoryFilter("All");
    setComponentFilter("All");
    setStudentFilter("All");
    setDepartmentFilter("All");
    setFacultyFilter("All");
    setStatusFilter("All");
    toast.info("All report filters reset.");
  };

  // Dynamic Filter Dropdown Options
  const filterOptions = useMemo(() => {
    const categories = Array.from(
      new Set(rawComponents.map((c) => c.category).filter(Boolean)),
    ).sort();
    const componentNames = Array.from(
      new Set(rawComponents.map((c) => c.name).filter(Boolean)),
    ).sort();
    const students = Array.from(
      new Set(rawRequests.map((r) => r.student_name).filter(Boolean)),
    ).sort();
    const departments = Array.from(
      new Set(rawRequests.map((r) => r.student_department).filter(Boolean)),
    ).sort();
    const faculty = Array.from(
      new Set(
        rawRequests
          .flatMap((r) => [r.approved_by_name, r.return_reviewed_by_name])
          .filter(Boolean),
      ),
    ).sort();
    const statuses = Array.from(
      new Set(rawRequests.map((r) => (r.status || "").toLowerCase()).filter(Boolean)),
    ).sort();
    return { categories, componentNames, students, departments, faculty, statuses };
  }, [rawComponents, rawRequests]);

  const filterByDate = (items: any[], dateField: string) => {
    if (!appliedFromDate && !appliedToDate) return items;
    return items.filter((item) => {
      const val = item[dateField];
      if (!val) return false;
      const itemDate = parseUTCDate(val);
      if (Number.isNaN(itemDate.getTime())) return false;

      if (appliedFromDate) {
        const from = new Date(appliedFromDate);
        from.setHours(0, 0, 0, 0);
        if (itemDate < from) return false;
      }
      if (appliedToDate) {
        const to = new Date(appliedToDate);
        to.setHours(23, 59, 59, 999);
        if (itemDate > to) return false;
      }
      return true;
    });
  };

  const filteredComponents = useMemo(() => {
    const dateFiltered = filterByDate(rawComponents, "created_at");
    return dateFiltered
      .filter((c) => {
        if (categoryFilter !== "All" && c.category !== categoryFilter) return false;
        if (componentFilter !== "All" && c.name !== componentFilter) return false;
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
  }, [rawComponents, appliedFromDate, appliedToDate, categoryFilter, componentFilter]);

  const filteredRequests = useMemo(() => {
    const dateFiltered = filterByDate(rawRequests, "requested_at");
    return dateFiltered.filter((r) => {
      if (categoryFilter !== "All" && r.component_category !== categoryFilter) return false;
      if (componentFilter !== "All" && r.component_name !== componentFilter) return false;
      if (studentFilter !== "All" && r.student_name !== studentFilter) return false;
      if (departmentFilter !== "All" && r.student_department !== departmentFilter) return false;
      if (
        facultyFilter !== "All" &&
        r.approved_by_name !== facultyFilter &&
        r.return_reviewed_by_name !== facultyFilter
      ) {
        return false;
      }
      if (statusFilter !== "All" && (r.status || "").toLowerCase() !== statusFilter) {
        return false;
      }
      return true;
    });
  }, [
    rawRequests,
    appliedFromDate,
    appliedToDate,
    categoryFilter,
    componentFilter,
    studentFilter,
    departmentFilter,
    facultyFilter,
    statusFilter,
  ]);

  const analytics = useMemo(
    () => computeReportAnalytics(filteredComponents, filteredRequests),
    [filteredComponents, filteredRequests],
  );

  const dateRangeText = useMemo(() => {
    if (!appliedFromDate && !appliedToDate) return "All Time (First to Latest)";
    const formatDt = (d: string) =>
      new Intl.DateTimeFormat("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      }).format(new Date(d));
    if (appliedFromDate && appliedToDate) {
      return `${formatDt(appliedFromDate)} – ${formatDt(appliedToDate)}`;
    }
    return appliedFromDate
      ? `From ${formatDt(appliedFromDate)}`
      : `Until ${formatDt(appliedToDate)}`;
  }, [appliedFromDate, appliedToDate]);

  const filtersSummary = useMemo(() => {
    const parts: string[] = [];
    if (categoryFilter !== "All") parts.push(`Cat: ${categoryFilter}`);
    if (componentFilter !== "All") parts.push(`Comp: ${componentFilter}`);
    if (studentFilter !== "All") parts.push(`Student: ${studentFilter}`);
    if (departmentFilter !== "All") parts.push(`Dept: ${departmentFilter}`);
    if (facultyFilter !== "All") parts.push(`Faculty: ${facultyFilter}`);
    if (statusFilter !== "All") parts.push(`Status: ${statusFilter}`);
    return parts.length > 0 ? parts.join(", ") : "None";
  }, [
    categoryFilter,
    componentFilter,
    studentFilter,
    departmentFilter,
    facultyFilter,
    statusFilter,
  ]);

  const stats = useMemo(
    () => ({
      ...mockEngine.getSystemStats(),
      totalComponents: analytics.kpis.totalComponents,
      availableStock: analytics.kpis.availableStock,
      borrowedStock: analytics.kpis.borrowedStock,
    }),
    [analytics],
  );

  const buildPdfDoc = (download: boolean) =>
    generateEnterpriseReportPdf(
      reportType,
      filteredComponents,
      filteredRequests,
      stats,
      user?.role || "admin",
      download,
      dateRangeText,
      {
        generatedBy: user?.full_name
          ? `${user.full_name} (${user.role})`
          : undefined,
        filtersSummary,
        filename: getReportFilename(reportType, "pdf", appliedFromDate, appliedToDate),
      },
    );

  const handlePreviewPdf = () => {
    try {
      if (previewPdfUrl) URL.revokeObjectURL(previewPdfUrl);
      const doc = buildPdfDoc(false);
      const blob = doc.output("blob");
      const url = URL.createObjectURL(blob);
      setPreviewPdfUrl(url);
    } catch (err: any) {
      toast.error(err?.message || "Failed to generate PDF preview.");
    }
  };

  const handleExportPdf = async () => {
    if (exportingFormat) return;
    setExportingFormat("pdf");
    try {
      buildPdfDoc(true);
      toast.success(`Downloaded ${reportType} PDF!`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to generate PDF report.");
    } finally {
      setExportingFormat(null);
    }
  };

  const handleExportExcel = async () => {
    if (exportingFormat) return;
    setExportingFormat("xlsx");
    try {
      exportEnterpriseReportExcel(reportType, filteredComponents, filteredRequests, {
        generatedBy: user?.full_name
          ? `${user.full_name} (${user.role})`
          : "Authorized User",
        dateRangeText,
        filtersSummary,
        filename: getReportFilename(reportType, "xlsx", appliedFromDate, appliedToDate),
      });
      toast.success(`Exported ${reportType} Excel (.xlsx) workbook!`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to export Excel workbook.");
    } finally {
      setExportingFormat(null);
    }
  };

  const handlePrintReport = () => {
    try {
      const doc = buildPdfDoc(false);
      doc.autoPrint();
      const blob = doc.output("blob");
      const url = URL.createObjectURL(blob);
      const printWin = window.open(url, "_blank");
      if (!printWin) {
        window.print();
      }
    } catch {
      window.print();
    }
  };

  const handleExportCsv = async () => {
    if (exportingFormat) return;
    setExportingFormat("csv");
    toast.info("Generating CSV report...");
    try {
      const url = await downloadReportCsv(reportType, {
        from_date: appliedFromDate,
        to_date: appliedToDate,
      });
      const link = document.createElement("a");
      link.setAttribute("href", url);
      link.setAttribute(
        "download",
        getReportFilename(reportType, "csv", appliedFromDate, appliedToDate),
      );
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      toast.success(`Exported ${reportType} CSV successfully!`);
    } catch (err: any) {
      toast.error(err.message || "Failed to export CSV.");
    } finally {
      setExportingFormat(null);
    }
  };

  const handleExportSql = async () => {
    if (exportingFormat) return;
    setExportingFormat("sql");
    toast.info("Generating SQL report...");
    try {
      const url = await downloadReportSql(reportType, {
        from_date: appliedFromDate,
        to_date: appliedToDate,
      });
      const link = document.createElement("a");
      link.setAttribute("href", url);
      link.setAttribute(
        "download",
        getReportFilename(reportType, "sql", appliedFromDate, appliedToDate),
      );
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      toast.success(`Exported ${reportType} SQL successfully!`);
    } catch (err: any) {
      toast.error(err.message || "Failed to export SQL.");
    } finally {
      setExportingFormat(null);
    }
  };

  const handleEmailSelected = () => {
    if (!user) {
      toast.error("You must be logged in to email reports.");
      return;
    }
    if (!exportCsv && !exportPdf) {
      toast.error("Please select at least one format to email.");
      return;
    }
    const rolePath = user.role === "admin" ? "admin" : "faculty";
    setIsExportModalOpen(false);
    navigate(
      `/${rolePath}/reports/email?reportType=${reportType}&from_date=${appliedFromDate}&to_date=${appliedToDate}&attach_pdf=${exportPdf ? "1" : "0"}&attach_csv=${exportCsv ? "1" : "0"}&attach_sql=0`,
    );
  };

  const COLORS = [
    "#0B1F4A",
    "#1D4ED8",
    "#16A34A",
    "#F59E0B",
    "#DC2626",
    "#7C3AED",
    "#06B6D4",
  ];
  const totalCategoryStock = analytics.charts.componentDistribution.reduce(
    (acc, item) => acc + item.value,
    0,
  );
  const categoryChartData = analytics.charts.componentDistribution.map(
    (item, idx) => ({
      name: item.label,
      value: item.value,
      percentage:
        totalCategoryStock > 0
          ? ((item.value / totalCategoryStock) * 100).toFixed(1)
          : "0.0",
      color: COLORS[idx % COLORS.length],
    }),
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#111827] tracking-tight">
            Reports &amp; Analytics
          </h1>
          <p className="text-xs text-gray-700 mt-0.5">
            Generate institutional 9-section inventory &amp; transaction reports (PDF, Excel, CSV, Print) from live Cloudflare D1 data
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handlePreviewPdf}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#EFF6FF] border border-blue-200 hover:bg-[#0B1F4A] hover:text-white text-[#0B1F4A] font-bold text-xs transition-colors"
          >
            <Eye className="w-4 h-4" /> Preview Report
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            disabled={exportingFormat !== null}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] disabled:opacity-50 text-white font-bold text-xs transition-colors"
          >
            <FileText className="w-4 h-4" /> {exportingFormat === "pdf" ? "Generating..." : "Download PDF"}
          </button>
          <button
            type="button"
            onClick={handleExportExcel}
            disabled={exportingFormat !== null}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold text-xs transition-colors"
          >
            <FileSpreadsheet className="w-4 h-4" /> {exportingFormat === "xlsx" ? "Exporting..." : "Export Excel"}
          </button>
          <button
            type="button"
            onClick={handlePrintReport}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl border border-[#111827]/12 bg-white hover:bg-[#ECEFF3] text-[#111827] font-bold text-xs transition-colors"
          >
            <Printer className="w-4 h-4" /> Print Report
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={exportingFormat !== null}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#111827]/12 bg-white hover:bg-[#ECEFF3] disabled:opacity-50 text-[#111827] font-semibold text-xs transition-colors"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" /> CSV
          </button>
          <button
            type="button"
            onClick={handleExportSql}
            disabled={exportingFormat !== null}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#111827]/12 bg-white hover:bg-[#ECEFF3] disabled:opacity-50 text-[#111827] font-semibold text-xs transition-colors"
          >
            <FileCode className="w-3.5 h-3.5" /> SQL
          </button>
          <button
            type="button"
            onClick={() => {
              setExportCsv(true);
              setExportPdf(true);
              setIsExportModalOpen(true);
            }}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs transition-colors"
          >
            <Mail className="w-3.5 h-3.5" /> Email
          </button>
        </div>
      </div>

      {/* Report Filter Panel */}
      <div className="p-5 rounded-2xl bg-white border border-[#E5E7EB] shadow-card space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#E5E7EB] pb-3">
          <div className="flex items-center gap-2 text-xs font-bold text-[#0B1F4A]">
            <Filter className="w-4 h-4" /> Report Configuration &amp; Filters
          </div>
          <button
            type="button"
            onClick={handleResetFilters}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F6F7F9] hover:bg-gray-200 text-gray-800 text-xs font-semibold self-start sm:self-auto"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset All Filters
          </button>
        </div>

        {/* Date Presets */}
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { key: "all", label: "All Time" },
              { key: "today", label: "Today" },
              { key: "last7", label: "Last 7 Days" },
              { key: "last30", label: "Last 30 Days" },
              { key: "thisMonth", label: "This Month" },
              { key: "thisYear", label: "This Year" },
              { key: "custom", label: "Custom Range" },
            ] as const
          ).map((p) => (
            <button
              key={p.key}
              type="button"
              onClick={() => handleSelectDatePreset(p.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                datePreset === p.key
                  ? "bg-[#0B1F4A] text-white"
                  : "bg-[#F6F7F9] text-[#4B5565] hover:bg-[#ECEFF3]"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block text-[10px] text-gray-700 font-bold uppercase mb-1">
              Report Type
            </label>
            <select
              value={reportType}
              onChange={(e) => setReportType(e.target.value)}
              className="w-full px-3 py-2 rounded-xl glass-input font-semibold text-[#111827]"
            >
              <option value="Inventory Report">Inventory Report</option>
              <option value="Transaction Report">Transaction Report</option>
              <option value="Department Report">Department Report</option>
              <option value="Faculty Report">Faculty Report</option>
              <option value="Usage Report">Usage Report</option>
            </select>
          </div>

          <div>
            <label className="block text-[10px] text-gray-700 font-bold uppercase mb-1">
              Category
            </label>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl glass-input font-semibold text-[#111827]"
            >
              <option value="All">All Categories</option>
              {filterOptions.categories.map((cat) => (
                <option key={cat} value={cat}>{cat}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] text-gray-700 font-bold uppercase mb-1">
              Component
            </label>
            <select
              value={componentFilter}
              onChange={(e) => setComponentFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl glass-input font-semibold text-[#111827]"
            >
              <option value="All">All Components</option>
              {filterOptions.componentNames.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] text-gray-700 font-bold uppercase mb-1">
              Department
            </label>
            <select
              value={departmentFilter}
              onChange={(e) => setDepartmentFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl glass-input font-semibold text-[#111827]"
            >
              <option value="All">All Departments</option>
              {filterOptions.departments.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] text-gray-700 font-bold uppercase mb-1">
              Student
            </label>
            <select
              value={studentFilter}
              onChange={(e) => setStudentFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl glass-input font-semibold text-[#111827]"
            >
              <option value="All">All Students</option>
              {filterOptions.students.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] text-gray-700 font-bold uppercase mb-1">
              Faculty / Approver
            </label>
            <select
              value={facultyFilter}
              onChange={(e) => setFacultyFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl glass-input font-semibold text-[#111827]"
            >
              <option value="All">All Faculty</option>
              {filterOptions.faculty.map((f) => (
                <option key={f} value={f}>{f}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] text-gray-700 font-bold uppercase mb-1">
              Transaction Status
            </label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl glass-input font-semibold text-[#111827]"
            >
              <option value="All">All Statuses</option>
              {filterOptions.statuses.map((st) => (
                <option key={st} value={st} className="capitalize">{st}</option>
              ))}
            </select>
          </div>

          {datePreset === "custom" && (
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <label className="block text-[10px] text-gray-700 font-bold uppercase mb-1">
                  From
                </label>
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl glass-input text-[#111827]"
                />
              </div>
              <div className="flex-1">
                <label className="block text-[10px] text-gray-700 font-bold uppercase mb-1">
                  To
                </label>
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl glass-input text-[#111827]"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!fromDate || !toDate) {
                    toast.error("Select both From and To dates.");
                    return;
                  }
                  if (new Date(fromDate) > new Date(toDate)) {
                    toast.error("From date cannot be after To date.");
                    return;
                  }
                  setAppliedFromDate(fromDate);
                  setAppliedToDate(toDate);
                  toast.success("Custom date range applied.");
                }}
                className="px-3 py-2 rounded-xl bg-[#0B1F4A] text-white font-bold"
              >
                Apply
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Live Enterprise Report Preview Card */}
      <div className="p-8 rounded-2xl bg-white border border-[#111827]/10 shadow-card space-y-8 max-w-5xl mx-auto">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-[#E5E7EB] pb-6 gap-4">
          <div className="flex items-center gap-4">
            <img
              src="/logo.png"
              alt="EI HUB Logo"
              className="w-14 h-14 rounded-2xl object-contain bg-white p-1"
            />
            <div>
              <h2 className="text-xl font-semibold tracking-tight text-[#111827]">
                EI HUB — INNOVATION SOI
              </h2>
              <p className="text-xs text-[#0B1F4A] font-bold">
                KGISL Institute of Technology · Comprehensive Inventory &amp; Analytics Report
              </p>
              <p className="text-[11px] text-gray-700 font-semibold uppercase tracking-wider mt-0.5">
                {reportType} · {dateRangeText}
              </p>
            </div>
          </div>

          <div className="text-right text-xs text-gray-600 space-y-0.5">
            <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-amber-50 text-[#B45309] border border-amber-200 inline-block">
              OFFICIAL DOCUMENT
            </span>
            <p className="text-[11px]">Filters: {filtersSummary}</p>
          </div>
        </div>

        {/* 11 Live KPI Cards matching PDF Page 1 */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
          {[
            { label: "CATEGORIES", val: analytics.kpis.totalCategories, cls: "border-blue-600 text-[#111827]" },
            { label: "COMPONENTS", val: analytics.kpis.totalComponents, cls: "border-emerald-600 text-[#111827]" },
            { label: "AVAILABLE", val: analytics.kpis.availableStock, cls: "border-emerald-600 text-emerald-900" },
            { label: "BORROWED", val: analytics.kpis.borrowedStock, cls: "border-amber-500 text-amber-900" },
            { label: "RETURNED", val: analytics.kpis.totalReturnTransactions, cls: "border-amber-500 text-amber-900" },
            { label: "LOW STOCK", val: analytics.kpis.lowStockCount, cls: "border-amber-500 text-amber-900" },
            { label: "OUT OF STOCK", val: analytics.kpis.outOfStockCount, cls: "border-rose-600 text-rose-900" },
            { label: "PENDING REQ", val: analytics.kpis.pendingRequests, cls: "border-sky-500 text-[#111827]" },
            { label: "APPROVED REQ", val: analytics.kpis.approvedRequests, cls: "border-emerald-600 text-emerald-900" },
            { label: "REJECTED REQ", val: analytics.kpis.rejectedRequests, cls: "border-rose-600 text-rose-900" },
            { label: "TOTAL TRANS", val: analytics.kpis.totalRequests, cls: "border-blue-600 text-[#111827]" },
          ].map((k) => (
            <div
              key={k.label}
              className={`p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] border-l-4 text-center ${k.cls}`}
            >
              <p className="text-[10px] text-gray-600 font-bold uppercase">{k.label}</p>
              <h4 className="text-xl font-semibold mt-0.5 tabular-nums">{k.val}</h4>
            </div>
          ))}
        </div>

        {/* Category Distribution Chart */}
        <div className="border-t border-[#E5E7EB] pt-6 space-y-4">
          <p className="text-[10px] font-bold text-gray-700 uppercase tracking-wider">
            Category Stock Distribution
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
            <div className="h-56 w-full flex items-center justify-center">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={categoryChartData}
                    cx="50%"
                    cy="50%"
                    innerRadius={55}
                    outerRadius={85}
                    paddingAngle={3}
                    dataKey="value"
                  >
                    {categoryChartData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.color} />
                    ))}
                  </Pie>
                  <ChartTooltip
                    contentStyle={{
                      backgroundColor: "#FFFFFF",
                      borderColor: "rgba(17, 24, 39, 0.12)",
                      borderRadius: "10px",
                      fontSize: "12px",
                      color: "#111827",
                    }}
                    formatter={(value: any, name: any, props: any) => [
                      `${value} units (${props.payload.percentage}%)`,
                      name,
                    ]}
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              {categoryChartData.map((item, index) => (
                <div
                  key={index}
                  className="p-3 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB] flex flex-col justify-between"
                >
                  <div className="flex items-center gap-2 mb-1">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: item.color }}
                    />
                    <span className="font-bold text-[#111827] truncate">{item.name}</span>
                  </div>
                  <div className="flex justify-between items-baseline mt-1">
                    <span className="text-[10px] text-gray-700 font-semibold">
                      {item.value} units
                    </span>
                    <span className="text-xs font-semibold text-[#111827]">{item.percentage}%</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Summary Breakdown Preview */}
        <div className="border-t border-[#E5E7EB] pt-6 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
          <div className="p-4 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB]">
            <p className="text-[10px] text-gray-600 font-bold uppercase">Borrow Transactions</p>
            <p className="text-lg font-semibold text-[#0B1F4A] mt-1">
              {analytics.borrowTransactions.length}
            </p>
          </div>
          <div className="p-4 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB]">
            <p className="text-[10px] text-gray-600 font-bold uppercase">Return Transactions</p>
            <p className="text-lg font-semibold text-emerald-700 mt-1">
              {analytics.returnTransactions.length}
            </p>
          </div>
          <div className="p-4 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB]">
            <p className="text-[10px] text-gray-600 font-bold uppercase">Estimated Inventory Value</p>
            <p className="text-lg font-semibold text-[#0B1F4A] mt-1 font-mono">
              ₹{analytics.kpis.estimatedInventoryValue.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </p>
          </div>
        </div>

        {/* Footer Metadata */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between border-t border-[#E5E7EB] pt-6 text-xs text-gray-700 gap-4">
          <div>
            <p>
              <span className="font-bold text-[#111827]">Generated By:</span>{" "}
              {user?.full_name || "EI HUB Institutional Engine"} ({user?.role || "admin"})
            </p>
            <p>
              <span className="font-bold text-[#111827]">Generated On:</span>{" "}
              {formatTimestamp(new Date())}
            </p>
          </div>

          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-xl bg-white p-1 flex items-center justify-center shrink-0 border border-[#E5E7EB]">
              <QrCode className="w-9 h-9 text-slate-950" />
            </div>
            <div>
              <p className="text-[10px] font-bold text-[#111827]">INSTITUTIONAL REPORT</p>
              <p className="text-[9px] text-gray-700">
                Click Preview Report to inspect all pages
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Actual Generated PDF Preview Modal */}
      {previewPdfUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/55 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              URL.revokeObjectURL(previewPdfUrl);
              setPreviewPdfUrl(null);
            }
          }}
        >
          <div className="bg-white rounded-2xl border border-[#111827]/10 w-full max-w-5xl h-[90vh] flex flex-col shadow-dialog overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#E5E7EB]">
              <div>
                <h3 className="text-sm font-bold text-[#0B1F4A]">
                  Enterprise Report Preview — {reportType}
                </h3>
                <p className="text-[11px] text-gray-600">
                  {dateRangeText} · Filters: {filtersSummary}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportPdf}
                  className="px-3 py-1.5 rounded-lg bg-[#0B1F4A] text-white text-xs font-semibold flex items-center gap-1.5"
                >
                  <FileText className="w-3.5 h-3.5" /> Download PDF
                </button>
                <button
                  type="button"
                  onClick={handleExportExcel}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold flex items-center gap-1.5"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" /> Export Excel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    URL.revokeObjectURL(previewPdfUrl);
                    setPreviewPdfUrl(null);
                  }}
                  aria-label="Close report preview"
                  className="p-1.5 rounded-lg text-gray-500 hover:text-[#111827] hover:bg-gray-100"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <iframe
              src={previewPdfUrl}
              title="Enterprise Report PDF Preview"
              className="flex-1 w-full bg-gray-100"
            />
          </div>
        </div>
      )}

      {/* Email Selection Modal */}
      {isExportModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]">
          <div className="bg-white rounded-2xl border border-[#111827]/10 max-w-md w-full p-6 sm:p-8 shadow-dialog space-y-6 text-left">
            <div>
              <h2 className="text-xl font-semibold text-[#111827]">Select Report Attachments</h2>
              <p className="text-xs text-gray-500 font-semibold mt-1">
                Select report formats to attach to your email
              </p>
            </div>

            <div className="space-y-3 p-4 bg-slate-50 rounded-2xl border border-[#E5E7EB]">
              <label className="flex items-center gap-3 cursor-pointer pb-2 border-b border-dashed border-gray-200">
                <input
                  type="checkbox"
                  checked={exportCsv && exportPdf}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setExportCsv(checked);
                    setExportPdf(checked);
                  }}
                  className="w-4 h-4 rounded text-blue-600 bg-white border-[#E5E7EB] focus:ring-blue-500"
                />
                <span className="text-xs font-bold text-[#111827]">Select All Formats</span>
              </label>

              <label className="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={exportPdf}
                  onChange={(e) => setExportPdf(e.target.checked)}
                  className="w-4 h-4 rounded text-blue-600 bg-white border-[#E5E7EB] focus:ring-blue-500"
                />
                <span className="text-xs font-bold text-[#111827] flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-red-500" /> PDF Report
                </span>
              </label>

              <label className="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={exportCsv}
                  onChange={(e) => setExportCsv(e.target.checked)}
                  className="w-4 h-4 rounded text-blue-600 bg-white border-[#E5E7EB] focus:ring-blue-500"
                />
                <span className="text-xs font-bold text-[#111827] flex items-center gap-1.5">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-600" /> CSV Report
                </span>
              </label>
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setIsExportModalOpen(false)}
                className="flex-1 py-3 rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleEmailSelected}
                className="flex-1 py-3 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs transition-colors flex items-center justify-center gap-1.5"
              >
                Continue
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
