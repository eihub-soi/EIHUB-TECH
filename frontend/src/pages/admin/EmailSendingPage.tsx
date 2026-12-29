import React, { useState, useEffect } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import {
  Send,
  ArrowLeft,
  X,
  FileText,
  FileSpreadsheet,
  FileCode,
  File,
  Upload,
  AlertCircle,
  CheckCircle2,
  Mail,
  Loader2,
} from "lucide-react";
import { useAuth } from "../../contexts/AuthContext";
import { mockEngine } from "../../services/mockEngine";
import { sendReportEmail } from "../../services/reportService";
import { generateEnterpriseReportPdf } from "../../utils/pdfGenerator";
import { exportEnterpriseReportExcel } from "../../utils/excelExport";
import { parseExcelBase64, type ParsedExcelSheet } from "../../utils/excelPreview";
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
import { formatTimestamp } from "../../utils/timestamp";

interface EmailAttachment {
  name: string;
  content: string; // Base64 encoded
  size: number; // In bytes
  type: "pdf" | "xlsx" | "csv" | "sql" | "other";
}

// Convert base64 string to Blob
const base64ToBlob = (base64: string, type: string) => {
  const binStr = window.atob(base64);
  const len = binStr.length;
  const arr = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    arr[i] = binStr.charCodeAt(i);
  }
  return new Blob([arr], { type });
};

// Basic CSV parser that respects quotes
const parseCSV = (csvText: string) => {
  const lines = csvText.split(/\r?\n/);
  const rows: string[][] = [];
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    
    const row: string[] = [];
    let inQuotes = false;
    let currentVal = "";
    
    for (let j = 0; j < line.length; j++) {
      const char = line[j];
      if (char === '"') {
        inQuotes = !inQuotes;
      } else if (char === ',' && !inQuotes) {
        row.push(currentVal.trim());
        currentVal = "";
      } else {
        currentVal += char;
      }
    }
    row.push(currentVal.trim());
    rows.push(row);
  }
  
  if (rows.length === 0) return { headers: [], data: [] };
  const headers = rows[0];
  const data = rows.slice(1);
  return { headers, data };
};

export const EmailSendingPage: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  // Query Params
  const reportType = searchParams.get("reportType") || "Inventory Report";
  const datePresetParam = (searchParams.get("date_preset") || "all") as DatePreset;
  const rawFrom = searchParams.get("from_date");
  const rawTo = searchParams.get("to_date");
  const cleanParam = (v: string | null) =>
    v === "null" || v === "undefined" ? "" : v || "";
  const explicitFrom = cleanParam(rawFrom);
  const explicitTo = cleanParam(rawTo);
  const resolvedPreset =
    !explicitFrom && !explicitTo && datePresetParam !== "all" && datePresetParam !== "custom"
      ? resolveDatePresetRange(datePresetParam)
      : { fromDate: explicitFrom, toDate: explicitTo };
  const fromDateParam = resolvedPreset.fromDate;
  const toDateParam = resolvedPreset.toDate;

  const categoryParam = searchParams.get("category") || "All";
  const componentParam = searchParams.get("component") || "All";
  const departmentParam = searchParams.get("department") || "All";
  const studentParam = searchParams.get("student") || "All";
  const facultyParam = searchParams.get("faculty") || "All";
  const statusParam = searchParams.get("status") || "All";
  const stockConditionParam = searchParams.get("stock_condition") || "All";

  const attachPdf = searchParams.get("attach_pdf") !== "0";
  const attachXlsx = searchParams.get("attach_xlsx") === "1";

  // Component State
  const [rawRequests, setRawRequests] = useState<any[]>([]);
  const [rawComponents, setRawComponents] = useState<any[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [preparingFiles, setPreparingFiles] = useState(true);

  // Email form fields
  const [to, setTo] = useState<string[]>([]);
  const [cc, setCc] = useState<string[]>([]);
  const [bcc, setBcc] = useState<string[]>([]);
  
  // Input fields for adding emails
  const [toInput, setToInput] = useState("");
  const [ccInput, setCcInput] = useState("");
  const [bccInput, setBccInput] = useState("");

  const [toError, setToError] = useState("");
  const [ccError, setCcError] = useState("");
  const [bccError, setBccError] = useState("");

  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [attachments, setAttachments] = useState<EmailAttachment[]>([]);
  
  const [isSending, setIsSending] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);

  // Preview content state
  const [previewContent, setPreviewContent] = useState<{
    name: string;
    type: string;
    attachment?: EmailAttachment;
    url?: string;
    text?: string;
    headers?: string[];
    rows?: string[][];
    sheets?: ParsedExcelSheet[];
    activeSheetIndex?: number;
    excelPage?: number;
    error?: string;
  } | null>(null);

  useEscapeKey(() => {
    if (previewContent?.url) {
      URL.revokeObjectURL(previewContent.url);
    }
    setPreviewContent(null);
  }, !!previewContent);

  const handlePreviewClick = async (att: EmailAttachment) => {
    const name = att.name.toLowerCase();
    const ext = name.split(".").pop() || "";
    
    if (previewContent?.url) {
      URL.revokeObjectURL(previewContent.url);
    }
    
    try {
      if (ext === "pdf") {
        const blob = base64ToBlob(att.content, "application/pdf");
        const url = URL.createObjectURL(blob);
        setPreviewContent({ name: att.name, type: "pdf", attachment: att, url });
      } else if (ext === "xlsx" || ext === "xls") {
        try {
          const parsed = await parseExcelBase64(att.content);
          setPreviewContent({
            name: att.name,
            type: "xlsx",
            attachment: att,
            sheets: parsed.sheets,
            activeSheetIndex: 0,
            excelPage: 0,
          });
        } catch (excelErr: any) {
          setPreviewContent({
            name: att.name,
            type: "unsupported",
            attachment: att,
            error: excelErr?.message || "Failed to parse Excel workbook.",
          });
        }
      } else if (ext === "csv") {
        const csvText = window.atob(att.content);
        const { headers, data } = parseCSV(csvText);
        setPreviewContent({ name: att.name, type: "csv", attachment: att, headers, rows: data });
      } else if (ext === "sql" || ext === "txt" || ext === "log") {
        const text = window.atob(att.content);
        setPreviewContent({ name: att.name, type: "text", attachment: att, text });
      } else if (["png", "jpg", "jpeg", "gif", "svg", "webp"].includes(ext)) {
        const mimeType = `image/${ext === 'jpg' ? 'jpeg' : ext}`;
        const blob = base64ToBlob(att.content, mimeType);
        const url = URL.createObjectURL(blob);
        setPreviewContent({ name: att.name, type: "image", attachment: att, url });
      } else {
        setPreviewContent({ name: att.name, type: "unsupported", attachment: att, error: "Preview not available for this file type." });
      }
    } catch (err) {
      setPreviewContent({ name: att.name, type: "unsupported", error: "Failed to load preview for this file." });
    }
  };

  // Helper: check if valid email
  const validateEmail = (email: string) => {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  };

  // Convert blob to base64 helper
  const blobToBase64 = (blob: Blob): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = reader.result as string;
        const base64Data = result.split(",")[1];
        resolve(base64Data);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  };

  const activeFilters = {
    fromDate: fromDateParam,
    toDate: toDateParam,
    category: categoryParam,
    component: componentParam,
    department: departmentParam,
    student: studentParam,
    faculty: facultyParam,
    status: statusParam,
    stockCondition: stockConditionParam,
  };

  const dateRangeText = formatReportDateRangeText(fromDateParam, toDateParam);
  const filtersSummary = formatReportFiltersSummary(activeFilters);

  // 1. Fetch live transaction requests and components on mount
  useEffect(() => {
    const loadData = async () => {
      try {
        setRawRequests(mockEngine.getRequests());
        setRawComponents(mockEngine.getComponents());
        await mockEngine.syncWithD1(true);
        setRawRequests(mockEngine.getRequests());
        setRawComponents(mockEngine.getComponents());
      } catch (err) {
        console.error("Failed to load data:", err);
      } finally {
        setLoadingData(false);
      }
    };
    loadData();
  }, []);

  // 2. Apply exact same filtering & analytics logic as ReportsAnalytics
  const filteredComponents = filterReportComponents(rawComponents, activeFilters);
  const filteredRequests = filterReportRequests(rawRequests, activeFilters, rawComponents);
  const analytics = computeReportAnalytics(filteredComponents, filteredRequests);

  const stats = {
    ...mockEngine.getSystemStats(),
    totalComponents: analytics.kpis.totalComponents,
    availableStock: analytics.kpis.availableStock,
    borrowedStock: analytics.kpis.outstandingStock,
    outstandingStock: analytics.kpis.outstandingStock,
  };

  // 3. Auto-populate subject, message & full enterprise attachments
  useEffect(() => {
    if (loadingData) return;

    const generatedSubject = `${reportType} - ${dateRangeText}`;
    const generatedMessage =
      reportType === "Inventory Report"
        ? `Dear Team,\n\nPlease find attached the ${reportType} generated from EI HUB.\n\nReport details:\n- Report Type: ${reportType}\n- Date Range: ${dateRangeText}\n- Applied Filters: ${filtersSummary}\n- Total Categories: ${analytics.kpis.totalCategories}\n- Total Components: ${analytics.kpis.totalComponents}\n- Available Stock: ${analytics.kpis.availableStock}\n- Outstanding Stock: ${analytics.kpis.outstandingStock}\n- Low Stock Items: ${analytics.kpis.lowStockCount}\n- Out of Stock Items: ${analytics.kpis.outOfStockCount}\n- Total Transactions: ${analytics.kpis.totalRequests}\n- Generated On: ${formatTimestamp(new Date())}\n\nRegards,\nEI HUB System`
        : `Dear Team,\n\nPlease find attached the ${reportType} generated from EI HUB.\n\nReport details:\n- Report Type: ${reportType}\n- Date Range: ${dateRangeText}\n- Applied Filters: ${filtersSummary}\n- Total Requests: ${analytics.kpis.totalRequests}\n- Approved: ${analytics.kpis.approvedRequests}\n- Pending: ${analytics.kpis.pendingRequests}\n- Rejected: ${analytics.kpis.rejectedRequests}\n- Total Borrow Transactions: ${analytics.kpis.totalBorrowTransactions}\n- Total Return Transactions: ${analytics.kpis.totalReturnTransactions}\n- Generated On: ${formatTimestamp(new Date())}\n\nRegards,\nEI HUB System`;

    setSubject(generatedSubject);
    setMessage(generatedMessage);

    const prepareAttachments = async () => {
      setPreparingFiles(true);
      const list: EmailAttachment[] = [];
      const generatedBy = user?.full_name
        ? `${user.full_name} (${user.role})`
        : "Authorized User";

      if (attachPdf) {
        try {
          const filename = getReportFilename(reportType, "pdf", fromDateParam, toDateParam);
          const doc = generateEnterpriseReportPdf(
            reportType,
            filteredComponents,
            filteredRequests,
            stats,
            user?.role || "admin",
            false,
            dateRangeText,
            {
              generatedBy,
              filtersSummary,
              filename,
            },
          );
          const pdfBlob = doc.output("blob");
          const base64Pdf = await blobToBase64(pdfBlob);
          list.push({
            name: filename,
            content: base64Pdf,
            size: pdfBlob.size,
            type: "pdf",
          });
        } catch (err) {
          console.error("Failed to generate Enterprise PDF attachment:", err);
          toast.error("Failed to generate PDF report attachment.");
        }
      }

      if (attachXlsx) {
        try {
          const filename = getReportFilename(reportType, "xlsx", fromDateParam, toDateParam);
          const { blob } = await exportEnterpriseReportExcel(
            reportType,
            filteredComponents,
            filteredRequests,
            {
              generatedBy,
              dateRangeText,
              filtersSummary,
              filename,
              download: false,
            },
          );
          if (blob) {
            const base64Xlsx = await blobToBase64(blob);
            list.push({
              name: filename,
              content: base64Xlsx,
              size: blob.size,
              type: "xlsx",
            });
          }
        } catch (err) {
          console.error("Failed to generate Excel attachment:", err);
          toast.error("Failed to generate Excel report attachment.");
        }
      }

      setAttachments(list);
      setPreparingFiles(false);
    };

    prepareAttachments();
  }, [loadingData, rawRequests, rawComponents]);

  // Handle email adding tag behavior
  const handleAddEmail = (
    type: "to" | "cc" | "bcc",
    inputVal: string,
    setInput: React.Dispatch<React.SetStateAction<string>>,
    setError: React.Dispatch<React.SetStateAction<string>>,
    list: string[],
    setList: React.Dispatch<React.SetStateAction<string[]>>
  ) => {
    const val = inputVal.trim().replace(",", "");
    if (!val) return;
    if (!validateEmail(val)) {
      setError(`Invalid email address: ${val}`);
      return;
    }
    if (!list.includes(val)) {
      setList([...list, val]);
    }
    setInput("");
    setError("");
  };

  const handleKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    type: "to" | "cc" | "bcc",
    inputVal: string,
    setInput: React.Dispatch<React.SetStateAction<string>>,
    setError: React.Dispatch<React.SetStateAction<string>>,
    list: string[],
    setList: React.Dispatch<React.SetStateAction<string[]>>
  ) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      handleAddEmail(type, inputVal, setInput, setError, list, setList);
    } else if (e.key === "Backspace" && inputVal === "" && list.length > 0) {
      setList(list.slice(0, -1));
    }
  };

  const handleRemoveEmail = (
    index: number,
    list: string[],
    setList: React.Dispatch<React.SetStateAction<string[]>>
  ) => {
    setList(list.filter((_, idx) => idx !== index));
  };

  // Handle manual file selection
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    await processUploadedFiles(files);
  };

  const processUploadedFiles = async (files: FileList) => {
    const list = [...attachments];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      try {
        const base64Data = await blobToBase64(file);
        const extension = file.name.split(".").pop()?.toLowerCase();
        let attType: EmailAttachment["type"] = "other";
        if (extension === "pdf") attType = "pdf";
        else if (extension === "xlsx") attType = "xlsx";
        else if (extension === "csv") attType = "csv";
        else if (extension === "sql") attType = "sql";

        list.push({
          name: file.name,
          content: base64Data,
          size: file.size,
          type: attType,
        });
      } catch (err) {
        toast.error(`Failed to process file: ${file.name}`);
      }
    }
    setAttachments(list);
  };

  // Drag and drop events
  const [dragOver, setDragOver] = useState(false);
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(true);
  };
  const handleDragLeave = () => {
    setDragOver(false);
  };
  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files) {
      await processUploadedFiles(e.dataTransfer.files);
    }
  };

  // Format file size helper
  const getFileSizeString = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  // Remove attachment helper
  const handleRemoveAttachment = (indexToRemove: number) => {
    setAttachments(attachments.filter((_, idx) => idx !== indexToRemove));
  };

  // Send Email Action
  const handleSendEmail = async (e: React.FormEvent) => {
    e.preventDefault();

    // 1. Process lingering inputs
    let activeTo = [...to];
    if (toInput.trim()) {
      const val = toInput.trim().replace(",", "");
      if (validateEmail(val)) {
        activeTo.push(val);
        setTo([...to, val]);
        setToInput("");
      } else {
        toast.error(`Invalid email in 'To' field: ${val}`);
        return;
      }
    }

    let activeCc = [...cc];
    if (ccInput.trim()) {
      const val = ccInput.trim().replace(",", "");
      if (validateEmail(val)) {
        activeCc.push(val);
        setCc([...cc, val]);
        setCcInput("");
      } else {
        toast.error(`Invalid email in 'CC' field: ${val}`);
        return;
      }
    }

    let activeBcc = [...bcc];
    if (bccInput.trim()) {
      const val = bccInput.trim().replace(",", "");
      if (validateEmail(val)) {
        activeBcc.push(val);
        setBcc([...bcc, val]);
        setBccInput("");
      } else {
        toast.error(`Invalid email in 'BCC' field: ${val}`);
        return;
      }
    }

    // 2. Validate fields
    if (activeTo.length === 0) {
      toast.error("Please specify at least one recipient in the 'To' field.");
      setToError("At least one recipient is required.");
      return;
    }
    if (!subject.trim()) {
      toast.error("Subject is required.");
      return;
    }
    if (!message.trim()) {
      toast.error("Message body is required.");
      return;
    }
    if (attachments.length === 0) {
      toast.error("Please select at least one report attachment before sending.");
      return;
    }
    const oversized = attachments.find((att) => att.size > 10 * 1024 * 1024);
    if (oversized) {
      toast.error(`Attachment "${oversized.name}" exceeds the 10 MB size limit.`);
      return;
    }

    setIsSending(true);
    try {
      // Map frontend attachments array matching API schemas
      const backendAttachments = attachments.map((att) => ({
        name: att.name,
        content: att.content,
      }));

      await sendReportEmail({
        report_type: reportType === "Transaction Report" ? "Transaction Log" : reportType,
        to: activeTo,
        cc: activeCc,
        bcc: activeBcc,
        subject,
        message,
        from_date: fromDateParam || null,
        to_date: toDateParam || null,
        attachments: backendAttachments,
      });

      setIsSuccess(true);
      toast.success("Email sent successfully.");
    } catch (err: any) {
      toast.error(err.message || "Failed to send email. Please check your configuration.");
    } finally {
      setIsSending(false);
    }
  };

  const getAttachmentIcon = (type: EmailAttachment["type"]) => {
    switch (type) {
      case "pdf":
        return <FileText className="w-5 h-5 text-red-500" />;
      case "xlsx":
      case "csv":
        return <FileSpreadsheet className="w-5 h-5 text-emerald-600" />;
      case "sql":
        return <FileCode className="w-5 h-5 text-amber-500" />;
      default:
        return <File className="w-5 h-5 text-blue-500" />;
    }
  };

  if (isSuccess) {
    return (
      <div className="max-w-2xl mx-auto py-12 px-4">
        <div className="bg-white rounded-2xl border border-[#E5E7EB] p-8 text-center space-y-6">
          <div className="w-16 h-16 bg-emerald-100 rounded-full flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-8 h-8 text-emerald-600" />
          </div>
          <div className="space-y-2">
            <h2 className="text-2xl font-semibold text-[#111827]">Email Sent Successfully</h2>
            <p className="text-xs text-[#4B5565]">
              The {reportType.toLowerCase()} has been emailed to {to.join(", ")}.
            </p>
          </div>

          <div className="bg-slate-50 rounded-2xl p-4 text-left text-xs space-y-2 border border-[#E5E7EB]">
            <div className="flex justify-between items-center">
              <span className="text-[#4B5565] font-semibold">Sender Profile</span>
              <span className="text-[#111827] font-bold">eihubsoi@gmail.com</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-[#4B5565] font-semibold">Subject</span>
              <span className="text-[#111827] font-bold truncate max-w-[250px]">{subject}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-[#4B5565] font-semibold">Date Range</span>
              <span className="text-[#111827] font-bold">{dateRangeText}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-[#4B5565] font-semibold">Attachments Sent</span>
              <span className="text-[#111827] font-bold">{attachments.length} files</span>
            </div>
          </div>

          <div className="flex gap-3 justify-center">
            <button
              onClick={() => setIsSuccess(false)}
              className="px-6 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs transition-colors"
            >
              Compose Another
            </button>
            <button
              onClick={() => navigate(-1)}
              className="px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs transition-colors"
            >
              Return to Reports
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-12">
      {/* Back button */}
      <button
        onClick={() => navigate(-1)}
        className="flex items-center gap-1.5 text-xs text-blue-600 hover:text-blue-700 font-bold transition-colors focus:outline-none"
      >
        <ArrowLeft className="w-4 h-4" /> Back to Reports
      </button>

      {/* Title Header Section */}
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-2xl bg-blue-50 border border-blue-100 flex items-center justify-center">
          <Send className="w-5 h-5 text-blue-600" />
        </div>
        <div>
          <h1 className="text-xl font-semibold text-[#111827] tracking-tight">
            Email Sending
          </h1>
          <p className="text-xs text-gray-700 mt-0.5">
            Compose and send an email
          </p>
        </div>
      </div>

      {/* Compact Report Details Card */}
      <div className="p-4 rounded-2xl bg-[#F0F6FF]/60 border border-blue-100/70 space-y-3">
        <h2 className="text-xs font-bold text-blue-950 uppercase tracking-wide">
          Report Details
        </h2>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
          <div>
            <p className="text-[#4B5565]">Report Type</p>
            <p className="font-bold text-[#111827]">{reportType}</p>
          </div>
          <div>
            <p className="text-[#4B5565]">Date Range</p>
            <p className="font-bold text-[#111827]">{dateRangeText}</p>
          </div>
          <div>
            <p className="text-[#4B5565]">Generated On</p>
            <p className="font-bold text-[#111827]">
              {loadingData ? "Loading..." : new Date().toLocaleString()}
            </p>
          </div>
          <div>
            <p className="text-[#4B5565]">Summary Statistics</p>
            <p className="font-bold text-[#111827]">
              {loadingData ? (
                "Loading..."
              ) : reportType === "Inventory Report" ? (
                <span>
                  {analytics.kpis.totalComponents} Units ({analytics.kpis.availableStock} Available, {analytics.kpis.outstandingStock} Outstanding, {analytics.kpis.lowStockCount} Low Stock)
                </span>
              ) : (
                <span>
                  {analytics.kpis.totalRequests} Total ({analytics.kpis.approvedRequests} Approved, {analytics.kpis.returnedUnits} Returned Units, {analytics.kpis.pendingRequests} Pending)
                </span>
              )}
            </p>
          </div>
        </div>
      </div>

      {/* Main Single Column Form */}
      <form
        onSubmit={handleSendEmail}
        className="p-8 rounded-2xl bg-white border border-[#E5E7EB] space-y-6 shadow-sm"
      >
        {/* From Email Field */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
          <label className="w-full sm:w-28 text-xs font-bold text-gray-700 sm:text-right shrink-0">
            From Email
          </label>
          <div className="flex-1">
            <input
              id="email-from-input"
              type="email"
              aria-label="Sender email address"
              value="eihubsoi@gmail.com"
              disabled
              className="w-full p-2.5 rounded-xl bg-slate-100 border border-transparent text-xs text-gray-600 font-semibold cursor-not-allowed"
            />
          </div>
        </div>

        {/* To Email Field */}
        <div className="flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-4">
          <label className="w-full sm:w-28 text-xs font-bold text-gray-700 sm:text-right shrink-0 pt-2.5">
            To <span className="text-red-500">*</span>
          </label>
          <div className="flex-1 space-y-2">
            <div
              className={`p-2 rounded-xl bg-slate-50 border ${
                toError
                  ? "border-red-300 focus-within:border-red-500"
                  : "border-[#E5E7EB] focus-within:border-blue-500"
              } transition-colors flex flex-wrap gap-2 items-center`}
            >
              {to.map((email, idx) => (
                <span
                  key={idx}
                  className="flex items-center gap-1 bg-blue-100 text-blue-900 px-2 py-0.5 rounded-lg text-[11px] font-bold border border-blue-200"
                >
                  {email}
                  <button
                    type="button"
                    onClick={() => handleRemoveEmail(idx, to, setTo)}
                    aria-label={`Remove ${email}`}
                    className="hover:text-red-600 focus:outline-none transition-colors"
                  >
                    <X className="w-3 h-3" aria-hidden="true" />
                  </button>
                </span>
              ))}
              <input
                id="email-to-input"
                type="text"
                aria-label="Recipient email addresses"
                value={toInput}
                onChange={(e) => {
                  setToInput(e.target.value);
                  setToError("");
                }}
                onKeyDown={(e) =>
                  handleKeyDown(e, "to", toInput, setToInput, setToError, to, setTo)
                }
                onBlur={() =>
                  handleAddEmail("to", toInput, setToInput, setToError, to, setTo)
                }
                placeholder={to.length === 0 ? "Enter recipient email(s)..." : ""}
                className="flex-1 min-w-[150px] bg-transparent outline-none text-xs text-[#111827] placeholder:text-[#4B5565]"
              />
            </div>
            {toError && (
              <p className="text-[10px] text-red-500 flex items-center gap-1 font-semibold">
                <AlertCircle className="w-3.5 h-3.5" /> {toError}
              </p>
            )}
          </div>
        </div>

        {/* CC Field */}
        <div className="flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-4">
          <label className="w-full sm:w-28 text-xs font-bold text-gray-700 sm:text-right shrink-0 pt-2.5">
            CC
          </label>
          <div className="flex-1 space-y-2">
            <div
              className={`p-2 rounded-xl bg-slate-50 border ${
                ccError
                  ? "border-red-300 focus-within:border-red-500"
                  : "border-[#E5E7EB] focus-within:border-blue-500"
              } transition-colors flex flex-wrap gap-2 items-center`}
            >
              {cc.map((email, idx) => (
                <span
                  key={idx}
                  className="flex items-center gap-1 bg-blue-100 text-blue-900 px-2 py-0.5 rounded-lg text-[11px] font-bold border border-blue-200"
                >
                  {email}
                  <button
                    type="button"
                    onClick={() => handleRemoveEmail(idx, cc, setCc)}
                    aria-label={`Remove ${email}`}
                    className="hover:text-red-600 focus:outline-none transition-colors"
                  >
                    <X className="w-3 h-3" aria-hidden="true" />
                  </button>
                </span>
              ))}
              <input
                id="email-cc-input"
                type="text"
                aria-label="CC email addresses"
                value={ccInput}
                onChange={(e) => {
                  setCcInput(e.target.value);
                  setCcError("");
                }}
                onKeyDown={(e) =>
                  handleKeyDown(e, "cc", ccInput, setCcInput, setCcError, cc, setCc)
                }
                onBlur={() =>
                  handleAddEmail("cc", ccInput, setCcInput, setCcError, cc, setCc)
                }
                placeholder={cc.length === 0 ? "Enter CC email(s)..." : ""}
                className="flex-1 min-w-[150px] bg-transparent outline-none text-xs text-[#111827] placeholder:text-[#4B5565]"
              />
            </div>
            {ccError && (
              <p className="text-[10px] text-red-500 flex items-center gap-1 font-semibold">
                <AlertCircle className="w-3.5 h-3.5" /> {ccError}
              </p>
            )}
          </div>
        </div>

        {/* BCC Field */}
        <div className="flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-4">
          <label className="w-full sm:w-28 text-xs font-bold text-gray-700 sm:text-right shrink-0 pt-2.5">
            BCC
          </label>
          <div className="flex-1 space-y-2">
            <div
              className={`p-2 rounded-xl bg-slate-50 border ${
                bccError
                  ? "border-red-300 focus-within:border-red-500"
                  : "border-[#E5E7EB] focus-within:border-blue-500"
              } transition-colors flex flex-wrap gap-2 items-center`}
            >
              {bcc.map((email, idx) => (
                <span
                  key={idx}
                  className="flex items-center gap-1 bg-blue-100 text-blue-900 px-2 py-0.5 rounded-lg text-[11px] font-bold border border-blue-200"
                >
                  {email}
                  <button
                    type="button"
                    onClick={() => handleRemoveEmail(idx, bcc, setBcc)}
                    aria-label={`Remove ${email}`}
                    className="hover:text-red-600 focus:outline-none transition-colors"
                  >
                    <X className="w-3 h-3" aria-hidden="true" />
                  </button>
                </span>
              ))}
              <input
                id="email-bcc-input"
                type="text"
                aria-label="BCC email addresses"
                value={bccInput}
                onChange={(e) => {
                  setBccInput(e.target.value);
                  setBccError("");
                }}
                onKeyDown={(e) =>
                  handleKeyDown(e, "bcc", bccInput, setBccInput, setBccError, bcc, setBcc)
                }
                onBlur={() =>
                  handleAddEmail("bcc", bccInput, setBccInput, setBccError, bcc, setBcc)
                }
                placeholder={bcc.length === 0 ? "Enter BCC email(s)..." : ""}
                className="flex-1 min-w-[150px] bg-transparent outline-none text-xs text-[#111827] placeholder:text-[#4B5565]"
              />
            </div>
            {bccError && (
              <p className="text-[10px] text-red-500 flex items-center gap-1 font-semibold">
                <AlertCircle className="w-3.5 h-3.5" /> {bccError}
              </p>
            )}
          </div>
        </div>

        {/* Subject Field */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
          <label htmlFor="email-subject-input" className="w-full sm:w-28 text-xs font-bold text-gray-700 sm:text-right shrink-0">
            Subject <span className="text-red-500">*</span>
          </label>
          <div className="flex-1">
            <input
              id="email-subject-input"
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              required
              className="w-full p-2.5 rounded-xl bg-slate-50 border border-[#E5E7EB] focus:border-blue-500 text-xs text-[#111827] focus:outline-none transition-colors font-semibold"
              placeholder="Report subject..."
            />
          </div>
        </div>

        {/* Message Field */}
        <div className="flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-4">
          <label htmlFor="email-body-input" className="w-full sm:w-28 text-xs font-bold text-gray-700 sm:text-right shrink-0 pt-2.5">
            Message <span className="text-red-500">*</span>
          </label>
          <div className="flex-1">
            <textarea
              id="email-body-input"
              rows={8}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              required
              className="w-full p-3 rounded-xl bg-slate-50 border border-[#E5E7EB] focus:border-blue-500 text-xs text-[#111827] focus:outline-none transition-colors resize-none font-medium leading-relaxed"
              placeholder="Email body content..."
            />
          </div>
        </div>

        {/* Attached Files Section */}
        <div className="flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-4 animate-in fade-in duration-200">
          <label className="w-full sm:w-28 text-xs font-bold text-gray-700 sm:text-right shrink-0 pt-2.5">
            Attached Files
          </label>
          <div className="flex-1 space-y-4">
            {preparingFiles ? (
              <div className="flex items-center gap-2 p-3 bg-slate-50 rounded-xl border border-[#E5E7EB] text-xs font-bold text-gray-700">
                <Loader2 className="w-4 h-4 text-blue-500 animate-spin" />
                Preparing {reportType} attachments...
              </div>
            ) : (
              attachments.length > 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {attachments.map((att, idx) => (
                    <div
                      key={idx}
                      className="p-4 rounded-2xl bg-white border border-[#E5E7EB] flex flex-col justify-between space-y-3"
                    >
                      <div className="flex items-start gap-3 overflow-hidden">
                        <div className="p-2 bg-slate-50 rounded-xl shrink-0">
                          {getAttachmentIcon(att.type)}
                        </div>
                        <div className="overflow-hidden">
                          <p className="font-semibold text-[#111827] truncate text-xs">
                            {att.name}
                          </p>
                          <p className="text-[10px] text-[#4B5565] mt-0.5">
                            {getFileSizeString(att.size)}
                          </p>
                        </div>
                      </div>
                      
                      <div className="flex gap-4 text-xs font-semibold border-t border-slate-100 pt-2.5">
                        <button
                          type="button"
                          onClick={() => handlePreviewClick(att)}
                          className="text-blue-600 hover:text-blue-700 flex items-center gap-1 focus:outline-none transition-colors"
                        >
                          Preview 👁
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveAttachment(idx)}
                          className="text-red-500 hover:text-red-600 flex items-center gap-1 focus:outline-none transition-colors"
                        >
                          Remove ×
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-red-500 font-bold flex items-center gap-1 bg-red-50 p-3 rounded-xl border border-red-100">
                  <AlertCircle className="w-4 h-4" /> No attachments selected. Please select at least one attachment before sending.
                </p>
              )
            )}
          </div>
        </div>

        {/* Additional Local Attachments */}
        <div className="flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-4">
          <label className="w-full sm:w-28 text-xs font-bold text-gray-700 sm:text-right shrink-0 pt-2.5">
            Add Files
          </label>
          <div className="flex-1">
            <div
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={`p-6 rounded-2xl border-2 border-dashed text-center transition-colors cursor-pointer ${
                dragOver
                  ? "border-blue-500 bg-blue-50/50"
                  : "border-[#E5E7EB] hover:border-blue-400 bg-slate-50"
              }`}
              onClick={() => document.getElementById("file-upload")?.click()}
            >
              <input
                id="file-upload"
                type="file"
                multiple
                className="hidden"
                onChange={handleFileChange}
              />
              <Upload className="w-6 h-6 text-blue-500 mx-auto mb-2" />
              <p className="text-xs font-bold text-[#111827]">
                Drag and drop files here or click to browse
              </p>
              <p className="text-[10px] text-[#4B5565] mt-1">
                Attach additional images, text, or verification files.
              </p>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="pt-4 border-t border-[#E5E7EB] flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={() => navigate(-1)}
            disabled={isSending}
            className="px-5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSending || preparingFiles}
            className="flex items-center gap-2 px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white font-bold text-xs transition-colors shadow-sm"
          >
            {isSending ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-white" />
                Sending...
              </>
            ) : (
              <>
                <span>✈</span> Send Email
              </>
            )}
          </button>
        </div>
      </form>

      {/* Preview Modal Overlay */}
      {previewContent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#111827]/45 backdrop-blur-[2px] text-left">
          <div className="bg-white rounded-2xl border border-[#111827]/10 max-w-4xl w-full p-6 sm:p-8 shadow-dialog flex flex-col max-h-[90vh] overflow-hidden">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-4 mb-6">
              <div>
                <h3 className="text-lg font-semibold text-[#111827] truncate max-w-[280px] md:max-w-lg">{previewContent.name}</h3>
                <p className="text-xs text-[#4B5565] font-semibold mt-0.5">File Preview</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (previewContent.url) {
                    URL.revokeObjectURL(previewContent.url);
                  }
                  setPreviewContent(null);
                }}
                className="w-10 h-10 rounded-full bg-slate-50 hover:bg-slate-100 flex items-center justify-center transition-colors focus:outline-none border border-transparent"
              >
                <X className="w-5 h-5 text-[#4B5565]" />
              </button>
            </div>

            {/* Modal Body Container */}
            <div className="flex-1 overflow-y-auto min-h-[300px]">
              {previewContent.type === "pdf" && (
                <iframe
                  src={previewContent.url}
                  title="PDF Preview"
                  className="w-full h-[60vh] border border-slate-200 rounded-2xl bg-slate-100"
                />
              )}

              {previewContent.type === "image" && (
                <div className="flex items-center justify-center bg-slate-50 p-8 rounded-2xl border border-slate-200">
                  <img
                    src={previewContent.url}
                    alt={previewContent.name}
                    className="max-h-[60vh] max-w-full rounded-xl object-contain shadow-sm"
                  />
                </div>
              )}

              {previewContent.type === "xlsx" && (() => {
                const sheets = previewContent.sheets || [];
                const activeIdx = Math.min(previewContent.activeSheetIndex ?? 0, Math.max(0, sheets.length - 1));
                const activeSheet = sheets[activeIdx];
                const PAGE_SIZE = 100;
                const currentPage = previewContent.excelPage ?? 0;
                const totalRows = activeSheet?.rows.length ?? 0;
                const totalPages = Math.max(1, Math.ceil(totalRows / PAGE_SIZE));
                const safePage = Math.min(currentPage, totalPages - 1);
                const visibleRows = activeSheet
                  ? activeSheet.rows.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE)
                  : [];

                return (
                  <div className="space-y-3">
                    {sheets.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 pb-2">
                        {sheets.map((s, idx) => (
                          <button
                            key={s.name}
                            type="button"
                            onClick={() =>
                              setPreviewContent((prev) =>
                                prev ? { ...prev, activeSheetIndex: idx, excelPage: 0 } : prev,
                              )
                            }
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                              idx === activeIdx
                                ? "bg-[#0B1F4A] text-white"
                                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                            }`}
                          >
                            {s.name}
                          </button>
                        ))}
                      </div>
                    )}

                    {!activeSheet || (activeSheet.headers.length === 0 && activeSheet.rows.length === 0) ? (
                      <div className="p-8 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-slate-200">
                        This worksheet is empty.
                      </div>
                    ) : (
                      <>
                        <div className="overflow-auto max-h-[52vh] border border-slate-200 rounded-xl">
                          <table className="w-full border-collapse text-left text-xs bg-white text-[#111827]">
                            <thead className="bg-slate-100 font-bold sticky top-0 z-10">
                              <tr>
                                {activeSheet.headers.map((h, idx) => (
                                  <th
                                    key={idx}
                                    className="px-3 py-2.5 border-b border-r border-slate-200 whitespace-nowrap"
                                  >
                                    {h}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {visibleRows.map((row, rowIdx) => (
                                <tr key={rowIdx} className="hover:bg-slate-50 border-b border-slate-100">
                                  {row.map((cell, cellIdx) => (
                                    <td
                                      key={cellIdx}
                                      className="px-3 py-2 border-r border-slate-100 whitespace-nowrap tabular-nums"
                                    >
                                      {cell}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        {totalRows > PAGE_SIZE && (
                          <div className="flex items-center justify-between text-xs text-slate-600 pt-1">
                            <span>
                              Showing rows {safePage * PAGE_SIZE + 1}–{Math.min((safePage + 1) * PAGE_SIZE, totalRows)} of {totalRows}
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={safePage === 0}
                                onClick={() =>
                                  setPreviewContent((prev) =>
                                    prev ? { ...prev, excelPage: Math.max(0, safePage - 1) } : prev,
                                  )
                                }
                                className="px-3 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 disabled:opacity-50 font-semibold"
                              >
                                Previous
                              </button>
                              <span className="font-semibold">
                                Page {safePage + 1} / {totalPages}
                              </span>
                              <button
                                type="button"
                                disabled={safePage >= totalPages - 1}
                                onClick={() =>
                                  setPreviewContent((prev) =>
                                    prev ? { ...prev, excelPage: Math.min(totalPages - 1, safePage + 1) } : prev,
                                  )
                                }
                                className="px-3 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 disabled:opacity-50 font-semibold"
                              >
                                Next
                              </button>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })()}

              {previewContent.type === "csv" && (
                <div className="overflow-auto max-h-[60vh] border border-slate-200 rounded-2xl">
                  <table className="w-full border-collapse text-left text-xs bg-white text-[#111827]">
                    <thead className="bg-slate-100 font-bold sticky top-0">
                      <tr>
                        {previewContent.headers?.map((h, idx) => (
                          <th key={idx} className="p-3 border-b border-slate-200">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {previewContent.rows?.map((row, rowIdx) => (
                        <tr key={rowIdx} className="hover:bg-slate-50 border-b border-slate-100">
                          {row.map((cell, cellIdx) => (
                            <td key={cellIdx} className="p-3 whitespace-nowrap">{cell}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {previewContent.type === "text" && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(previewContent.text || "");
                      toast.success("Content copied to clipboard!");
                    }}
                    className="absolute top-3 right-3 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold transition-colors shadow"
                  >
                    Copy Text
                  </button>
                  <pre className="p-4 bg-slate-900 text-slate-100 rounded-2xl overflow-auto max-h-[60vh] text-xs font-mono whitespace-pre-wrap leading-relaxed">
                    {previewContent.text}
                  </pre>
                </div>
              )}

              {previewContent.type === "unsupported" && (
                <div className="flex flex-col items-center justify-center p-12 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200">
                  <AlertCircle className="w-12 h-12 text-amber-500 mb-4" />
                  <h4 className="font-semibold text-[#111827] text-sm">{previewContent.error}</h4>
                  <p className="text-xs text-[#4B5565] mt-1">Preview is not supported for this specific file format.</p>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="border-t border-[#E5E7EB] pt-4 mt-6 flex items-center justify-end gap-3">
              {previewContent.attachment && (
                <button
                  type="button"
                  onClick={() => {
                    const att = previewContent.attachment!;
                    const mime =
                      att.type === "pdf"
                        ? "application/pdf"
                        : att.type === "xlsx"
                          ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                          : "application/octet-stream";
                    const blob = base64ToBlob(att.content, mime);
                    const dlUrl = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = dlUrl;
                    a.download = att.name;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    URL.revokeObjectURL(dlUrl);
                  }}
                  className="px-5 py-2.5 rounded-xl bg-[#0B1F4A] hover:bg-[#163570] text-white font-bold text-xs transition-colors"
                >
                  Download
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (previewContent.url) {
                    URL.revokeObjectURL(previewContent.url);
                  }
                  setPreviewContent(null);
                }}
                className="px-6 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
