import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { mockEngine } from "../../services/mockEngine";
import {
  generateEnterpriseReportPdf,
  generateComponentListPdf,
} from "../../utils/pdfGenerator";
import {
  exportEnterpriseReportExcel,
  exportLaboratoryComponentListExcel,
} from "../../utils/excelExport";
import { apiRequest, fetchAllPaginated } from "../../utils/api";
import { computeReportAnalytics } from "../../utils/reportAnalytics";
import {
  type DatePreset,
  filterReportComponents,
  filterReportRequests,
  formatReportDateRangeText,
  formatReportFiltersSummary,
  getReportFilename,
  resolveDatePresetRange,
} from "../../utils/reportFilters";
import {
  SearchableSelect,
  type RemoteOptionsPage,
} from "../../components/common/SearchableSelect";
import { formatTimestamp } from "../../utils/timestamp";
import { useAuth } from "../../contexts/AuthContext";
import { toast } from "sonner";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import {
  FileText,
  Eye,
  Printer,
  Mail,
  FileSpreadsheet,
  Download,
  QrCode,
  Filter,
  RotateCcw,
  X,
  ChevronDown,
  SlidersHorizontal,
  Check,
} from "lucide-react";
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip as ChartTooltip,
} from "recharts";

export const ReportsAnalytics: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [reportType, setReportType] = useState("Inventory Report");
  const [exportingFormat, setExportingFormat] = useState<
    "pdf" | "xlsx" | "components" | null
  >(null);

  // Date & Attribute Filters (draft vs applied)
  const [datePreset, setDatePreset] = useState<DatePreset>("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [appliedDatePreset, setAppliedDatePreset] = useState<DatePreset>("all");
  const [appliedFromDate, setAppliedFromDate] = useState("");
  const [appliedToDate, setAppliedToDate] = useState("");

  const [categoryFilter, setCategoryFilter] = useState("All");
  const [componentFilter, setComponentFilter] = useState("All");
  const [studentFilter, setStudentFilter] = useState("All");
  const [departmentFilter, setDepartmentFilter] = useState("All");
  const [facultyFilter, setFacultyFilter] = useState("All");
  const [statusFilter, setStatusFilter] = useState("All");
  const [stockConditionFilter, setStockConditionFilter] = useState("All");

  const [appliedCategory, setAppliedCategory] = useState("All");
  const [appliedComponent, setAppliedComponent] = useState("All");
  const [appliedStudent, setAppliedStudent] = useState("All");
  const [appliedDepartment, setAppliedDepartment] = useState("All");
  const [appliedFaculty, setAppliedFaculty] = useState("All");
  const [appliedStatus, setAppliedStatus] = useState("All");
  const [appliedStockCondition, setAppliedStockCondition] = useState("All");

  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);

  // Modals
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [exportExcel, setExportExcel] = useState(true);
  const [exportPdf, setExportPdf] = useState(true);
  const [isCompListModalOpen, setIsCompListModalOpen] = useState(false);
  const [compListPdf, setCompListPdf] = useState(true);
  const [compListXlsx, setCompListXlsx] = useState(true);
  const [previewPdfUrl, setPreviewPdfUrl] = useState<string | null>(null);
  const previewModalRef = React.useRef<HTMLDivElement>(null);

  useEscapeKey(() => setIsCompListModalOpen(false), isCompListModalOpen);

  const [rawComponents, setRawComponents] = useState<any[]>(() => mockEngine.getComponents());
  const [rawRequests, setRawRequests] = useState<any[]>(() => mockEngine.getRequests());
  const [isLoadingData, setIsLoadingData] = useState(() => !mockEngine.getSyncState().hasSyncedOnce);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const closePreviewModal = React.useCallback(() => {
    setPreviewPdfUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }, []);

  useEscapeKey(() => setIsExportModalOpen(false), isExportModalOpen);
  useEscapeKey(closePreviewModal, previewPdfUrl !== null);

  React.useEffect(() => {
    if (previewPdfUrl) {
      previewModalRef.current?.focus();
    }
  }, [previewPdfUrl]);

  React.useEffect(() => {
    setRawComponents(mockEngine.getComponents());
    setRawRequests(mockEngine.getRequests());
    if (!mockEngine.getSyncState().hasSyncedOnce) {
      setIsLoadingData(true);
    }
    mockEngine.syncWithD1(true).finally(() => {
      const sync = mockEngine.getSyncState();
      setFetchError(sync.lastSyncError);
      setIsLoadingData(false);
    });

    const unsubscribe = mockEngine.subscribe(() => {
      setRawComponents(mockEngine.getComponents());
      setRawRequests(mockEngine.getRequests());
      const sync = mockEngine.getSyncState();
      setFetchError(sync.lastSyncError);
      if (!sync.isSyncing) setIsLoadingData(false);
    });
    return unsubscribe;
  }, []);

  const handleSelectDatePreset = (preset: DatePreset) => {
    setDatePreset(preset);
    if (preset === "custom") return;
    const { fromDate: nextFrom, toDate: nextTo } = resolveDatePresetRange(preset);
    setFromDate(nextFrom);
    setToDate(nextTo);
    setAppliedDatePreset(preset);
    setAppliedFromDate(nextFrom);
    setAppliedToDate(nextTo);
  };

  const handleApplyFilters = () => {
    if (datePreset === "custom") {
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
    } else {
      const { fromDate: nextFrom, toDate: nextTo } = resolveDatePresetRange(datePreset);
      setAppliedFromDate(nextFrom);
      setAppliedToDate(nextTo);
    }
    setAppliedDatePreset(datePreset);
    setAppliedCategory(categoryFilter);
    setAppliedComponent(componentFilter);
    setAppliedStudent(studentFilter);
    setAppliedDepartment(departmentFilter);
    setAppliedFaculty(facultyFilter);
    setAppliedStatus(statusFilter);
    setAppliedStockCondition(stockConditionFilter);
    toast.success("Filters applied.");
  };

  const handleResetFilters = () => {
    setDatePreset("all");
    setFromDate("");
    setToDate("");
    setAppliedDatePreset("all");
    setAppliedFromDate("");
    setAppliedToDate("");
    setCategoryFilter("All");
    setComponentFilter("All");
    setStudentFilter("All");
    setDepartmentFilter("All");
    setFacultyFilter("All");
    setStatusFilter("All");
    setStockConditionFilter("All");
    setAppliedCategory("All");
    setAppliedComponent("All");
    setAppliedStudent("All");
    setAppliedDepartment("All");
    setAppliedFaculty("All");
    setAppliedStatus("All");
    setAppliedStockCondition("All");
    toast.info("All report filters reset.");
  };

  const hasPendingFilterChanges =
    datePreset !== appliedDatePreset ||
    (datePreset === "custom" && (fromDate !== appliedFromDate || toDate !== appliedToDate)) ||
    categoryFilter !== appliedCategory ||
    componentFilter !== appliedComponent ||
    studentFilter !== appliedStudent ||
    departmentFilter !== appliedDepartment ||
    facultyFilter !== appliedFaculty ||
    statusFilter !== appliedStatus ||
    stockConditionFilter !== appliedStockCondition;

  // Dynamic Filter Dropdown Options (local fallback + immediate render)
  const filterOptions = useMemo(() => {
    const categories = Array.from(
      new Set(rawComponents.map((c) => c.category).filter(Boolean)),
    ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    const componentNames = Array.from(
      new Set(rawComponents.map((c) => c.name).filter(Boolean)),
    ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    const students = Array.from(
      new Set(rawRequests.map((r) => r.student_name).filter(Boolean)),
    ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    const departments = Array.from(
      new Set(rawRequests.map((r) => r.student_department).filter(Boolean)),
    ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    const faculty = Array.from(
      new Set(
        rawRequests
          .flatMap((r) => [r.approved_by_name, r.return_reviewed_by_name])
          .filter(Boolean),
      ),
    ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    const statuses = Array.from(
      new Set(rawRequests.map((r) => (r.status || "").toLowerCase()).filter(Boolean)),
    ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    const stockConditions = Array.from(
      new Set([
        "Damaged / Repair",
        "New",
        "Refurbished",
        "Used - Good",
        ...rawComponents.map((c) => c.stock_condition).filter(Boolean),
      ]),
    ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    return {
      categories,
      componentNames,
      students,
      departments,
      faculty,
      statuses,
      stockConditions,
    };
  }, [rawComponents, rawRequests]);

  const fetchRemoteFilterField = React.useCallback(
    async (field: string, search: string, page: number): Promise<RemoteOptionsPage> => {
      const qs = new URLSearchParams({
        field,
        page: String(page),
        limit: "50",
      });
      if (search) qs.set("search", search);
      const res = await apiRequest(`/api/reports/filter-options?${qs.toString()}`);
      return {
        items: Array.isArray(res?.items) ? res.items : [],
        has_more: Boolean(res?.has_more),
        total: typeof res?.total === "number" ? res.total : undefined,
      };
    },
    [],
  );

  const fetchRemoteCategories = React.useCallback(
    (s: string, p: number) => fetchRemoteFilterField("categories", s, p),
    [fetchRemoteFilterField],
  );
  const fetchRemoteComponents = React.useCallback(
    (s: string, p: number) => fetchRemoteFilterField("components", s, p),
    [fetchRemoteFilterField],
  );
  const fetchRemoteDepartments = React.useCallback(
    (s: string, p: number) => fetchRemoteFilterField("departments", s, p),
    [fetchRemoteFilterField],
  );
  const fetchRemoteStudents = React.useCallback(
    (s: string, p: number) => fetchRemoteFilterField("students", s, p),
    [fetchRemoteFilterField],
  );
  const fetchRemoteFaculty = React.useCallback(
    (s: string, p: number) => fetchRemoteFilterField("faculty", s, p),
    [fetchRemoteFilterField],
  );
  const fetchRemoteStatuses = React.useCallback(
    (s: string, p: number) => fetchRemoteFilterField("statuses", s, p),
    [fetchRemoteFilterField],
  );
  const fetchRemoteStockConditions = React.useCallback(
    (s: string, p: number) => fetchRemoteFilterField("stock_conditions", s, p),
    [fetchRemoteFilterField],
  );

  const activeFilters = useMemo(
    () => ({
      fromDate: appliedFromDate,
      toDate: appliedToDate,
      category: appliedCategory,
      component: appliedComponent,
      student: appliedStudent,
      department: appliedDepartment,
      faculty: appliedFaculty,
      status: appliedStatus,
      stockCondition: appliedStockCondition,
    }),
    [
      appliedFromDate,
      appliedToDate,
      appliedCategory,
      appliedComponent,
      appliedStudent,
      appliedDepartment,
      appliedFaculty,
      appliedStatus,
      appliedStockCondition,
    ],
  );

  const activeChips = useMemo(() => {
    const chips: Array<{ key: string; label: string; value: string; onRemove: () => void }> = [];
    if (appliedDatePreset !== "all" || appliedFromDate || appliedToDate) {
      chips.push({
        key: "date",
        label: "Date",
        value: formatReportDateRangeText(appliedFromDate, appliedToDate),
        onRemove: () => {
          setDatePreset("all");
          setFromDate("");
          setToDate("");
          setAppliedDatePreset("all");
          setAppliedFromDate("");
          setAppliedToDate("");
        },
      });
    }
    if (appliedCategory !== "All") {
      chips.push({
        key: "category",
        label: "Category",
        value: appliedCategory,
        onRemove: () => {
          setCategoryFilter("All");
          setAppliedCategory("All");
        },
      });
    }
    if (appliedComponent !== "All") {
      chips.push({
        key: "component",
        label: "Component",
        value: appliedComponent,
        onRemove: () => {
          setComponentFilter("All");
          setAppliedComponent("All");
        },
      });
    }
    if (appliedStatus !== "All") {
      chips.push({
        key: "status",
        label: "Status",
        value: appliedStatus.replace(/\b\w/g, (c) => c.toUpperCase()),
        onRemove: () => {
          setStatusFilter("All");
          setAppliedStatus("All");
        },
      });
    }
    if (appliedDepartment !== "All") {
      chips.push({
        key: "department",
        label: "Department",
        value: appliedDepartment,
        onRemove: () => {
          setDepartmentFilter("All");
          setAppliedDepartment("All");
        },
      });
    }
    if (appliedStudent !== "All") {
      chips.push({
        key: "student",
        label: "Student",
        value: appliedStudent,
        onRemove: () => {
          setStudentFilter("All");
          setAppliedStudent("All");
        },
      });
    }
    if (appliedFaculty !== "All") {
      chips.push({
        key: "faculty",
        label: "Faculty",
        value: appliedFaculty,
        onRemove: () => {
          setFacultyFilter("All");
          setAppliedFaculty("All");
        },
      });
    }
    if (appliedStockCondition !== "All") {
      chips.push({
        key: "stockCondition",
        label: "Condition",
        value: appliedStockCondition,
        onRemove: () => {
          setStockConditionFilter("All");
          setAppliedStockCondition("All");
        },
      });
    }
    return chips;
  }, [
    appliedDatePreset,
    appliedFromDate,
    appliedToDate,
    appliedCategory,
    appliedComponent,
    appliedStatus,
    appliedDepartment,
    appliedStudent,
    appliedFaculty,
    appliedStockCondition,
  ]);

  const advancedDraftCount =
    (departmentFilter !== "All" ? 1 : 0) +
    (studentFilter !== "All" ? 1 : 0) +
    (facultyFilter !== "All" ? 1 : 0) +
    (stockConditionFilter !== "All" ? 1 : 0);

  const filteredComponents = useMemo(
    () => filterReportComponents(rawComponents, activeFilters),
    [rawComponents, activeFilters],
  );

  const filteredRequests = useMemo(
    () => filterReportRequests(rawRequests, activeFilters, rawComponents),
    [rawRequests, activeFilters, rawComponents],
  );

  const analytics = useMemo(
    () => computeReportAnalytics(filteredComponents, filteredRequests),
    [filteredComponents, filteredRequests],
  );

  const dateRangeText = useMemo(
    () => formatReportDateRangeText(appliedFromDate, appliedToDate),
    [appliedFromDate, appliedToDate],
  );

  const filtersSummary = useMemo(
    () => formatReportFiltersSummary(activeFilters),
    [activeFilters],
  );

  const stats = useMemo(
    () => ({
      ...mockEngine.getSystemStats(),
      totalComponents: analytics.kpis.totalComponents,
      availableStock: analytics.kpis.availableStock,
      borrowedStock: analytics.kpis.outstandingStock,
      outstandingStock: analytics.kpis.outstandingStock,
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
      await exportEnterpriseReportExcel(reportType, filteredComponents, filteredRequests, {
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

  const handleDownloadComponentList = async () => {
    if (exportingFormat) return;
    if (!compListPdf && !compListXlsx) {
      toast.error("Please select at least one format (PDF or Excel).");
      return;
    }
    if (!user || (user.role !== "faculty" && user.role !== "admin")) {
      toast.error("Faculty or Admin privileges required to download component list.");
      return;
    }
    setExportingFormat("components");
    try {
      const liveComponents = await fetchAllPaginated("/api/components");
      const list = Array.isArray(liveComponents)
        ? liveComponents
        : Array.isArray(liveComponents?.items)
          ? liveComponents.items
          : [];
      if (list.length === 0) {
        toast.error("No components found in inventory.");
        return;
      }
      const downloaded: string[] = [];
      if (compListPdf) {
        generateComponentListPdf(list, {
          generatedBy: user.full_name
            ? `${user.full_name} (${user.role})`
            : "Authorized Staff",
        });
        downloaded.push("PDF");
      }
      if (compListXlsx) {
        await exportLaboratoryComponentListExcel(list);
        downloaded.push("Excel (.xlsx)");
      }
      toast.success(`Downloaded Component List ${downloaded.join(" & ")} (${list.length} components)!`);
      setIsCompListModalOpen(false);
    } catch (err: any) {
      toast.error(err?.message || "Failed to download component list.");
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

  const handleEmailSelected = () => {
    if (!user) {
      toast.error("You must be logged in to email reports.");
      return;
    }
    if (!exportExcel && !exportPdf) {
      toast.error("Please select at least one format to email.");
      return;
    }
    const rolePath = user.role === "admin" ? "admin" : "faculty";
    setIsExportModalOpen(false);
    const params = new URLSearchParams({
      reportType,
      date_preset: appliedDatePreset,
      from_date: appliedFromDate,
      to_date: appliedToDate,
      category: appliedCategory,
      component: appliedComponent,
      department: appliedDepartment,
      student: appliedStudent,
      faculty: appliedFaculty,
      status: appliedStatus,
      stock_condition: appliedStockCondition,
      attach_pdf: exportPdf ? "1" : "0",
      attach_xlsx: exportExcel ? "1" : "0",
    });
    navigate(`/${rolePath}/reports/email?${params.toString()}`);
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
    <div className="space-y-6 min-w-0">
      {/* Header */}
      <div className="flex flex-col xl:flex-row xl:items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-[#111827] tracking-tight">
            Reports &amp; Analytics
          </h1>
          <p className="text-xs text-gray-700 mt-0.5">
            Generate institutional 9-section inventory &amp; transaction reports (PDF, Excel, Print, Email) from live Cloudflare D1 data
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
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
            onClick={() => {
              setExportExcel(true);
              setExportPdf(true);
              setIsExportModalOpen(true);
            }}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs transition-colors"
          >
            <Mail className="w-3.5 h-3.5" /> Email
          </button>
          <span className="hidden sm:inline-block h-6 w-px bg-[#E5E7EB] mx-0.5" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setIsCompListModalOpen(true)}
            disabled={exportingFormat !== null}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-50 text-emerald-900 font-bold text-xs transition-colors"
          >
            <Download className="w-3.5 h-3.5" />{" "}
            {exportingFormat === "components" ? "Downloading..." : "Download Component List"}
          </button>
        </div>
      </div>

      {/* Loading / Sync Error Banner */}
      {fetchError && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-center justify-between gap-3">
          <span>Failed to refresh live report data: {fetchError}</span>
          <button
            type="button"
            onClick={() => {
              if (!mockEngine.getSyncState().hasSyncedOnce) {
      setIsLoadingData(true);
    }
              mockEngine.syncWithD1(true).finally(() => setIsLoadingData(false));
            }}
            className="px-3 py-1 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700"
          >
            Retry
          </button>
        </div>
      )}
      {isLoadingData && rawComponents.length === 0 && (
        <div className="p-3 rounded-xl bg-blue-50 border border-blue-200 text-[#0B1F4A] text-xs font-medium">
          Loading latest inventory and transaction records from D1...
        </div>
      )}

      {/* Report Filter Panel */}
      <div className="p-5 rounded-2xl bg-white border border-[#E5E7EB] shadow-card space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#E5E7EB] pb-3">
          <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-[#0B1F4A]">
            <Filter className="w-4 h-4" />
            <span>Report Configuration &amp; Filters</span>
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#EFF6FF] text-[#0B1F4A] border border-blue-200">
              {activeChips.length} active
            </span>
            {hasPendingFilterChanges && (
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                Unapplied changes
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setShowAdvancedFilters((prev) => !prev)}
              aria-expanded={showAdvancedFilters}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E5E7EB] bg-white hover:bg-[#F6F7F9] text-[#111827] text-xs font-semibold transition-colors"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#0B1F4A]" />
              <span>Advanced Filters</span>
              {advancedDraftCount > 0 && (
                <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-[#0B1F4A] text-white text-[10px] font-bold">
                  {advancedDraftCount}
                </span>
              )}
              <ChevronDown
                className={`w-3.5 h-3.5 text-[#4B5565] transition-transform duration-200 ${
                  showAdvancedFilters ? "rotate-180" : ""
                }`}
              />
            </button>
            <button
              type="button"
              onClick={handleApplyFilters}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#0B1F4A] hover:bg-[#163570] text-white text-xs font-bold transition-colors"
            >
              <Check className="w-3.5 h-3.5" /> Apply Filters
            </button>
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F6F7F9] hover:bg-gray-200 text-gray-800 text-xs font-semibold transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset All
            </button>
          </div>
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

        {/* Primary Filters: 4-col Desktop, 2-col Tablet, 1-col Mobile */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs items-end">
          <SearchableSelect
            id="report-filter-type"
            label="Report Type"
            value={reportType}
            onChange={setReportType}
            options={[
              "Department Report",
              "Faculty Report",
              "Inventory Report",
              "Transaction Report",
              "Usage Report",
            ]}
            placeholder="Search report type..."
          />

          <SearchableSelect
            id="report-filter-category"
            label="Category"
            value={categoryFilter}
            onChange={setCategoryFilter}
            options={filterOptions.categories}
            allOptionLabel="All Categories"
            placeholder="Search category..."
            fetchRemoteOptions={fetchRemoteCategories}
          />

          <SearchableSelect
            id="report-filter-component"
            label="Component"
            value={componentFilter}
            onChange={setComponentFilter}
            options={filterOptions.componentNames}
            allOptionLabel="All Components"
            placeholder="Search component..."
            fetchRemoteOptions={fetchRemoteComponents}
          />

          <SearchableSelect
            id="report-filter-status"
            label="Transaction Status"
            value={statusFilter}
            onChange={setStatusFilter}
            options={filterOptions.statuses}
            allOptionLabel="All Statuses"
            placeholder="Search status..."
            capitalizeOptions
            fetchRemoteOptions={fetchRemoteStatuses}
          />
        </div>

        {/* Custom Date Range */}
        {datePreset === "custom" && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 items-end gap-3 pt-1">
            <div className="min-w-0">
              <label className="block text-[10px] text-gray-700 font-bold uppercase mb-1">
                From Date
              </label>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="w-full h-10 min-w-0 px-3 rounded-xl glass-input text-xs text-[#111827]"
              />
            </div>
            <div className="min-w-0">
              <label className="block text-[10px] text-gray-700 font-bold uppercase mb-1">
                To Date
              </label>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="w-full h-10 min-w-0 px-3 rounded-xl glass-input text-xs text-[#111827]"
              />
            </div>
          </div>
        )}

        {/* Expandable Advanced Filters (Preserves state when collapsed) */}
        <div
          className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
            showAdvancedFilters ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0 pointer-events-none"
          }`}
        >
          <div className="overflow-hidden">
            <div className="pt-3 border-t border-[#E5E7EB] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs items-end">
              <SearchableSelect
                id="report-filter-department"
                label="Department"
                value={departmentFilter}
                onChange={setDepartmentFilter}
                options={filterOptions.departments}
                allOptionLabel="All Departments"
                placeholder="Search department..."
                fetchRemoteOptions={fetchRemoteDepartments}
              />

              <SearchableSelect
                id="report-filter-student"
                label="Student"
                value={studentFilter}
                onChange={setStudentFilter}
                options={filterOptions.students}
                allOptionLabel="All Students"
                placeholder="Search student..."
                fetchRemoteOptions={fetchRemoteStudents}
              />

              <SearchableSelect
                id="report-filter-faculty"
                label="Faculty / Approver"
                value={facultyFilter}
                onChange={setFacultyFilter}
                options={filterOptions.faculty}
                allOptionLabel="All Faculty"
                placeholder="Search faculty..."
                fetchRemoteOptions={fetchRemoteFaculty}
              />

              <SearchableSelect
                id="report-filter-stock-condition"
                label="Stock Condition"
                value={stockConditionFilter}
                onChange={setStockConditionFilter}
                options={filterOptions.stockConditions}
                allOptionLabel="All Conditions"
                placeholder="Search condition..."
                fetchRemoteOptions={fetchRemoteStockConditions}
              />
            </div>
          </div>
        </div>

        {/* Active Filter Chips */}
        {activeChips.length > 0 && (
          <div className="pt-2 border-t border-[#E5E7EB] flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-bold text-gray-600 uppercase tracking-wide">
              Active ({activeChips.length}):
            </span>
            {activeChips.map((chip) => (
              <span
                key={chip.key}
                className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-full bg-[#EFF6FF] border border-blue-200 text-[#0B1F4A] text-xs font-semibold"
              >
                <span className="text-gray-600 font-medium">{chip.label}:</span>
                <span className="max-w-[180px] truncate">{chip.value}</span>
                <button
                  type="button"
                  onClick={chip.onRemove}
                  aria-label={`Remove ${chip.label} filter`}
                  className="p-0.5 rounded-full hover:bg-blue-200/70 text-[#0B1F4A] transition-colors"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Live Enterprise Report Preview Card */}
      <div className="p-4 sm:p-6 lg:p-8 rounded-2xl bg-white border border-[#111827]/10 shadow-card space-y-6 sm:space-y-8 w-full max-w-5xl mx-auto overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-[#E5E7EB] pb-6 gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <img
              src="/logo.png"
              alt="EI HUB Logo"
              className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl object-contain bg-white p-1 shrink-0"
            />
            <div className="min-w-0">
              <h2 className="text-lg sm:text-xl font-semibold tracking-tight text-[#111827]">
                EI HUB — SCHOOL OF INNOVATION
              </h2>
              <p className="text-xs text-[#0B1F4A] font-bold">
                KGISL Institute of Technology · Comprehensive Inventory &amp; Analytics Report
              </p>
              <p className="text-[11px] text-gray-700 font-semibold uppercase tracking-wider mt-0.5">
                {reportType} · {dateRangeText}
              </p>
            </div>
          </div>

          <div className="text-left sm:text-right text-xs text-gray-600 space-y-0.5 shrink-0">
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
            { label: "OUTSTANDING", val: analytics.kpis.outstandingStock, cls: "border-amber-500 text-amber-900" },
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
          ref={previewModalRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label="Enterprise Report Preview"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/55 backdrop-blur-[2px] outline-none"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              closePreviewModal();
            }
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              closePreviewModal();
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
                  onClick={closePreviewModal}
                  aria-label="Close report preview"
                  title="Close (ESC)"
                  className="p-1.5 rounded-lg text-[#4B5565] hover:text-[#111827] hover:bg-gray-100"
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
              <p className="text-xs text-[#4B5565] font-semibold mt-1">
                Select report formats to attach to your email
              </p>
            </div>

            <div className="space-y-3 p-4 bg-slate-50 rounded-2xl border border-[#E5E7EB]">
              <label className="flex items-center gap-3 cursor-pointer pb-2 border-b border-dashed border-gray-200">
                <input
                  type="checkbox"
                  checked={exportExcel && exportPdf}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setExportExcel(checked);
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
                  checked={exportExcel}
                  onChange={(e) => setExportExcel(e.target.checked)}
                  className="w-4 h-4 rounded text-blue-600 bg-white border-[#E5E7EB] focus:ring-blue-500"
                />
                <span className="text-xs font-bold text-[#111827] flex items-center gap-1.5">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-600" /> Excel Report (.xlsx)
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

      {/* Download Component List Format Modal */}
      {isCompListModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="comp-list-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && exportingFormat !== "components") {
              setIsCompListModalOpen(false);
            }
          }}
        >
          <div className="bg-white rounded-2xl border border-[#111827]/10 max-w-sm w-full p-6 shadow-dialog space-y-5 text-left">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="comp-list-modal-title" className="text-base font-semibold text-[#111827]">
                  Download Component List
                </h2>
                <p className="text-xs text-[#4B5565] mt-1">
                  Select one or both formats to download the complete inventory
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsCompListModalOpen(false)}
                disabled={exportingFormat === "components"}
                aria-label="Close dialog"
                className="p-1.5 rounded-lg text-[#4B5565] hover:text-gray-700 hover:bg-gray-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5 p-3.5 bg-slate-50 rounded-xl border border-[#E5E7EB]">
              <label className="flex items-center gap-3 p-2.5 rounded-lg bg-white border border-[#E5E7EB] cursor-pointer hover:border-blue-400 transition-colors">
                <input
                  type="checkbox"
                  checked={compListPdf}
                  onChange={(e) => setCompListPdf(e.target.checked)}
                  className="w-4 h-4 rounded text-[#0B1F4A] border-[#E5E7EB] focus:ring-[#0B1F4A]"
                />
                <span className="text-xs font-semibold text-[#111827] flex items-center gap-2">
                  <FileText className="w-4 h-4 text-red-600" /> PDF (.pdf)
                </span>
              </label>

              <label className="flex items-center gap-3 p-2.5 rounded-lg bg-white border border-[#E5E7EB] cursor-pointer hover:border-emerald-400 transition-colors">
                <input
                  type="checkbox"
                  checked={compListXlsx}
                  onChange={(e) => setCompListXlsx(e.target.checked)}
                  className="w-4 h-4 rounded text-[#0B1F4A] border-[#E5E7EB] focus:ring-[#0B1F4A]"
                />
                <span className="text-xs font-semibold text-[#111827] flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-600" /> Excel (.xlsx)
                </span>
              </label>
            </div>

            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setIsCompListModalOpen(false)}
                disabled={exportingFormat === "components"}
                className="flex-1 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-800 font-semibold text-xs transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDownloadComponentList}
                disabled={exportingFormat === "components" || (!compListPdf && !compListXlsx)}
                className="flex-1 py-2.5 rounded-xl bg-[#0B1F4A] hover:bg-[#132F6E] disabled:opacity-50 text-white font-semibold text-xs transition-colors flex items-center justify-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                {exportingFormat === "components" ? "Downloading..." : "Download"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
