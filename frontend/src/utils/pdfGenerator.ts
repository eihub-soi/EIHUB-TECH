import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import QRCode from "qrcode";
import { BorrowRequest, ComponentItem, SystemOverviewStats } from "../types";
import { formatDateOnly, formatTimestamp } from "./timestamp";
import { pdfBannerBase64 } from "./pdfBanner";
import { computeReportAnalytics } from "./reportAnalytics";

/**
 * Helper to format the purpose field for PDF cell rendering
 */
const formatPurposeForPdf = (purposeStr: string): string => {
  if (!purposeStr) return "N/A";
  if (
    purposeStr.includes("Project Purpose:") ||
    purposeStr.includes("From Date:")
  ) {
    const lines = purposeStr.split("\n");
    const formattedLines: string[] = [];
    lines.forEach((line) => {
      const idx = line.indexOf(":");
      if (idx !== -1) {
        const label = line.substring(0, idx).trim();
        const value = line.substring(idx + 1).trim();
        formattedLines.push(label + ":");
        formattedLines.push(value);
      } else {
        formattedLines.push(line);
      }
    });
    return formattedLines.join("\n");
  }
  return purposeStr;
};

/**
 * Generate Student Component Issuance Receipt PDF
 */
export const generateStudentReceiptPdf = async (
  request: BorrowRequest,
  download: boolean = true,
) => {
  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
  });

  const primaryNavy: [number, number, number] = [11, 31, 74]; // #0B1F4A
  const textPrimary: [number, number, number] = [17, 24, 39]; // #111827
  const textMuted: [number, number, number] = [75, 85, 101]; // #4B5565
  const borderHairline: [number, number, number] = [226, 232, 240]; // #E2E8F0

  // Receipt Summary Card Box
  doc.setDrawColor(borderHairline[0], borderHairline[1], borderHairline[2]);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(14, 54, 182, 38, 3, 3, "FD");

  // Vertical card divider
  doc.setLineWidth(0.4);
  doc.line(105, 58, 105, 88);

  doc.setFontSize(8.5);

  // Left Column fields
  doc.setFont("helvetica", "normal");
  doc.setTextColor(textMuted[0], textMuted[1], textMuted[2]);
  doc.text("Transaction Reference", 18, 61);
  doc.text("Issue Date", 18, 68);
  doc.text("Approved Date", 18, 75);
  doc.text("Expected Return", 18, 82);

  doc.setFont("helvetica", "bold");
  doc.setTextColor(textPrimary[0], textPrimary[1], textPrimary[2]);
  doc.text((request.request_code || request.id).toUpperCase(), 56, 61, { maxWidth: 45 });
  doc.text(request.requested_at ? formatDateOnly(request.requested_at) : "N/A", 56, 68);
  doc.text(request.approved_at ? formatDateOnly(request.approved_at) : "N/A", 56, 75);
  doc.text(request.expected_return_at ? formatDateOnly(request.expected_return_at) : "N/A", 56, 82);

  // Right Column fields
  doc.setFont("helvetica", "normal");
  doc.setTextColor(textMuted[0], textMuted[1], textMuted[2]);
  doc.text("Student Name", 110, 61);
  doc.text("Register No", 110, 68);
  doc.text("Department", 110, 75);
  doc.text("Issued By", 110, 82);

  doc.setFont("helvetica", "bold");
  doc.setTextColor(textPrimary[0], textPrimary[1], textPrimary[2]);
  doc.text(request.student_name || "N/A", 136, 61, { maxWidth: 56 });
  doc.text(request.student_register_no || "N/A", 136, 68, { maxWidth: 56 });
  doc.text(request.student_department || "N/A", 136, 75, { maxWidth: 56 });
  doc.text(request.approved_by_name || "Pending Approval", 136, 82, { maxWidth: 56 });

  // Title
  doc.setTextColor(primaryNavy[0], primaryNavy[1], primaryNavy[2]);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.text("Component Transaction Receipt", 14, 49);

  // Items Table (supports multi-item & single-item requests)
  const formattedPurpose = formatPurposeForPdf(request.purpose);
  const receiptRows =
    Array.isArray(request.items) && request.items.length > 0
      ? request.items.map((item) => [
          item.component_id || "—",
          item.component_name || "N/A",
          item.component_category || "Others",
          String(item.approved_qty || item.requested_qty || 1),
          formattedPurpose,
          (item.status || request.status).toUpperCase(),
        ])
      : [
          [
            request.component_sku || request.component_id || "—",
            request.component_name || "N/A",
            request.component_category || "Others",
            String(request.quantity ?? 1),
            formattedPurpose,
            request.status.toUpperCase(),
          ],
        ];

  autoTable(doc, {
    startY: 98,
    head: [
      ["Item SKU", "Component Name", "Category", "Qty", "Purpose", "Status"],
    ],
    body: receiptRows,
    margin: { left: 14, right: 14, top: 48 },
    theme: "grid",
    styles: {
      fontSize: 8.5,
      cellPadding: 4,
      valign: "middle",
      textColor: [30, 41, 59], // Slate 800
      lineColor: [226, 232, 240], // Soft gray border
      lineWidth: 0.4,
    },
    headStyles: {
      fillColor: primaryNavy, // Navy header (#0B1F4A)
      textColor: [255, 255, 255],
      fontStyle: "bold",
      halign: "center",
      valign: "middle",
      fontSize: 9,
      cellPadding: 5,
    },
    columnStyles: {
      0: { cellWidth: 32, halign: "left" }, // SKU
      1: { cellWidth: 34, halign: "left" }, // Name
      2: { cellWidth: 22, halign: "center" }, // Category
      3: { cellWidth: 10, halign: "center" }, // Qty
      4: { cellWidth: 58, halign: "left" }, // Purpose
      5: { cellWidth: 26, halign: "center" }, // Status (Rendered as badge in didDrawCell)
    },
    didDrawCell: (data) => {
      if (data.column.index === 5 && data.cell.section === "body") {
        const status = data.cell.raw as string;
        const { x, y, width, height } = data.cell;

        doc.setFillColor(255, 255, 255);
        doc.rect(x + 0.5, y + 0.5, width - 1, height - 1, "F");

        let bg = [220, 252, 231];
        let textCol = [22, 101, 52];
        if (status === "RETURNED") {
          bg = [219, 234, 254];
          textCol = [30, 64, 175];
        } else if (status === "PENDING") {
          bg = [254, 243, 199];
          textCol = [146, 64, 14];
        } else if (status === "REJECTED" || status === "OVERDUE") {
          bg = [254, 226, 226];
          textCol = [153, 27, 27];
        }

        doc.setFillColor(bg[0], bg[1], bg[2]);
        doc.roundedRect(x + 2, y + 1.5, width - 4, height - 3, 1.5, 1.5, "F");

        doc.setTextColor(textCol[0], textCol[1], textCol[2]);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(7.5);
        doc.text(status, x + width / 2, y + height / 2 + 0.8, {
          align: "center",
        });
      }
    },
  });

  // Verification & Signatures section
  const finalY = (doc as any).lastAutoTable.finalY || 125;

  // Draw QR Code strictly using cryptographically secure verification_token (never predictable request_code)
  if (request.verification_token) {
    try {
      const qrDataUrl = await QRCode.toDataURL(
        `${window.location.origin}/verify-receipt/${request.verification_token}`,
        {
          width: 120,
          margin: 1,
          color: {
            dark: "#0B132B",
            light: "#FFFFFF",
          },
        },
      );
      doc.addImage(qrDataUrl, "PNG", 14, finalY + 12, 32, 32);
    } catch (err) {
      console.error("Error generating QR code:", err);
    }
  }

  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139); // Slate 500
  doc.setFont("helvetica", "normal");
  doc.text("Scan QR code to verify validity", 14, finalY + 48);
  doc.text("on the EI HUB Laboratory Portal.", 14, finalY + 52);

  // Apply Banner and Footer to all pages
  const totalPages = (doc as any).internal.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);

    // Draw Banner Header
    doc.addImage(pdfBannerBase64, "JPEG", 10, 5, 190, 36);

    // Footer line
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.5);
    doc.line(14, 280, 196, 280);

    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.setFont("helvetica", "normal");
    doc.text("EI HUB • School of Innovation • KGISL Institute of Technology", 14, 285);
    doc.text(`Page ${i} of ${totalPages}`, 196, 285, { align: "right" });
  }

  // Save PDF
  if (download) {
    doc.save(`EIHUB_Student_Receipt_${request.request_code}.pdf`);
  }
  return doc;
};

/**
 * Generate Comprehensive Enterprise Inventory & Usage Report PDF
 */
export const generateEnterpriseReportPdf = (
  reportType: string,
  components: ComponentItem[],
  requests: BorrowRequest[],
  stats: SystemOverviewStats,
  userRole: string = "admin",
  download: boolean = true,
  dateRangeText: string = "All Time (First to Latest)",
  options?: {
    generatedBy?: string;
    filtersSummary?: string;
    filename?: string;
  },
) => {
  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
  });

  const analytics = computeReportAnalytics(components, requests);
  const black: [number, number, number] = [0, 0, 0];
  const white: [number, number, number] = [255, 255, 255];

  const PT_TO_MM = 2.83465;
  const A4_WIDTH = 210;
  const A4_HEIGHT = 297;
  const MARGIN_LEFT = 36 / PT_TO_MM; // 12.70 mm
  const MARGIN_RIGHT = 36 / PT_TO_MM;
  const TABLE_WIDTH = A4_WIDTH - MARGIN_LEFT - MARGIN_RIGHT; // 184.60 mm

  const normalizeWidths = (rawWidths: number[], targetWidth: number): number[] => {
    const sum = rawWidths.reduce((s, w) => s + w, 0);
    const factor = targetWidth / sum;
    const normalized = rawWidths.map((w) => w * factor);
    const rounded = normalized.map((w) => Math.round(w * 100) / 100);
    const roundedSum = rounded.reduce((s, w) => s + w, 0);
    const diff = targetWidth - roundedSum;
    rounded[rounded.length - 1] =
      Math.round((rounded[rounded.length - 1] + diff) * 100) / 100;
    return rounded;
  };

  const dateStr = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date());
  const timeStr = new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).format(new Date());
  const byStr =
    options?.generatedBy ||
    (userRole === "faculty" ? "Faculty Coordinator" : "Administrator");
  const filterStr = options?.filtersSummary || "None";
  const metaLine = `Type: ${reportType} | On: ${dateStr} ${timeStr} | By: ${byStr} | Range: ${dateRangeText} | Filters: ${filterStr}`;

  const drawPageHeader = (pageNumber: number) => {
    doc.setPage(pageNumber);
    doc.addImage(pdfBannerBase64, "JPEG", MARGIN_LEFT, 5, TABLE_WIDTH, 35);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.2);
    doc.setTextColor(75, 85, 101);
    const metaTop = `Report: ${reportType}  ·  Generated: ${dateStr} ${timeStr}  ·  By: ${byStr}`;
    const metaBottom = `Range: ${dateRangeText}  ·  Filters: ${filterStr}`;
    doc.text(metaTop, MARGIN_LEFT, 44);
    doc.text(metaBottom.length > 130 ? `${metaBottom.slice(0, 127)}...` : metaBottom, MARGIN_LEFT, 48);
  };

  const addNewSectionPage = () => {
    doc.addPage("a4", "portrait");
    const pageNum = doc.getNumberOfPages();
    drawPageHeader(pageNum);
    return pageNum;
  };

  const getAutoTableStyles = (headColor: [number, number, number]) => ({
    theme: "grid" as const,
    margin: { top: 52, left: MARGIN_LEFT, right: MARGIN_RIGHT, bottom: 22 },
    didDrawPage: (data: any) => {
      if (data.pageNumber > 1) {
        drawPageHeader(data.pageNumber);
      }
    },
    styles: {
      fontSize: 7.5,
      cellPadding: { top: 1.4, right: 1.4, bottom: 1.4, left: 1.4 },
      valign: "middle" as const,
      textColor: black,
      lineColor: [203, 213, 225] as [number, number, number],
      lineWidth: 0.2,
      overflow: "linebreak" as const,
    },
    headStyles: {
      fillColor: headColor,
      textColor: white,
      fontStyle: "bold" as const,
      halign: "center" as const,
      valign: "middle" as const,
      fontSize: 7.3,
      cellPadding: { top: 1.6, right: 1.2, bottom: 1.6, left: 1.2 },
    },
  });

  // SECTION 1: Inventory Overview
  drawPageHeader(1);

  const startY = 53;
  const cardH = 14.5;
  const gapY = 4;
  const kpis = [
    { title: "CATEGORIES", val: analytics.kpis.totalCategories.toString(), color: [29, 78, 216] },
    { title: "COMPONENTS", val: (stats.totalComponents ?? analytics.kpis.totalComponents).toString(), color: [16, 185, 129] },
    { title: "AVAILABLE", val: (stats.availableStock ?? analytics.kpis.availableStock).toString(), color: [16, 185, 129] },
    { title: "BORROWED", val: (stats.borrowedStock ?? analytics.kpis.borrowedStock).toString(), color: [249, 115, 22] },
    { title: "RETURNED", val: analytics.kpis.totalReturnTransactions.toString(), color: [249, 115, 22] },
    { title: "LOW STOCK", val: analytics.kpis.lowStockCount.toString(), color: [249, 115, 22] },
    { title: "OUT OF STOCK", val: analytics.kpis.outOfStockCount.toString(), color: [225, 29, 72] },
    { title: "PENDING REQ", val: analytics.kpis.pendingRequests.toString(), color: [56, 189, 248] },
    { title: "APPROVED REQ", val: analytics.kpis.approvedRequests.toString(), color: [16, 185, 129] },
    { title: "REJECTED REQ", val: analytics.kpis.rejectedRequests.toString(), color: [225, 29, 72] },
    { title: "TOTAL TRANS", val: analytics.kpis.totalRequests.toString(), color: [29, 78, 216] },
  ];

  const newCardW = (TABLE_WIDTH - 10) / 6;
  const newGapX = 2;

  kpis.forEach((kpi, idx) => {
    const row = Math.floor(idx / 6);
    const col = idx % 6;
    const x = MARGIN_LEFT + col * (newCardW + newGapX);
    const y = startY + row * (cardH + gapY);

    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, y, newCardW, cardH, 2, 2, "FD");

    doc.setDrawColor(kpi.color[0], kpi.color[1], kpi.color[2]);
    doc.setLineWidth(1.4);
    doc.line(x + 0.7, y + 1, x + 0.7, y + cardH - 1);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(5.5);
    doc.setTextColor(71, 85, 105);
    doc.text(kpi.title, x + newCardW / 2, y + 4.8, { align: "center" });

    doc.setTextColor(15, 23, 42);
    doc.setFontSize(10);
    doc.text(kpi.val, x + newCardW / 2, y + 10.8, { align: "center" });
  });

  const table1Y = startY + 2 * (cardH + gapY) + 4;
  doc.setFillColor(11, 31, 74);
  doc.roundedRect(MARGIN_LEFT, table1Y - 3.6, 4, 4, 0.5, 0.5, "F");
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(11);
  doc.setFont("helvetica", "bold");
  doc.text("Laboratory Component Stock Breakdown", MARGIN_LEFT + 6, table1Y);

  let inventoryRows: any[] = analytics.inventoryRows.map((c) => [
    c.sku,
    c.name,
    c.category,
    c.total.toString(),
    c.available.toString(),
    c.borrowed.toString(),
    c.returned.toString(),
    c.damaged.toString(),
    c.reserved.toString(),
    c.location,
  ]);
  if (inventoryRows.length === 0) {
    inventoryRows = [[{ content: "No components match the selected filters", colSpan: 10, styles: { halign: "center" } }]];
  }

  const t1Widths = normalizeWidths([54, 106, 68, 34, 40, 42, 40, 46, 46, 74].map((w) => w / PT_TO_MM), TABLE_WIDTH);
  autoTable(doc, {
    startY: table1Y + 3,
    head: [["SKU", "Component Name", "Category", "Total", "Avail", "Borrow", "Return", "Damaged", "Reserved", "Location"]],
    body: inventoryRows,
    ...getAutoTableStyles([11, 31, 74]),
    columnStyles: {
      0: { cellWidth: t1Widths[0], halign: "left" },
      1: { cellWidth: t1Widths[1], halign: "left" },
      2: { cellWidth: t1Widths[2], halign: "left" },
      3: { cellWidth: t1Widths[3], halign: "center" },
      4: { cellWidth: t1Widths[4], halign: "center" },
      5: { cellWidth: t1Widths[5], halign: "center" },
      6: { cellWidth: t1Widths[6], halign: "center" },
      7: { cellWidth: t1Widths[7], halign: "center" },
      8: { cellWidth: t1Widths[8], halign: "center" },
      9: { cellWidth: t1Widths[9], halign: "left" },
    },
  });

  // SECTION 2: Borrow Transaction History
  addNewSectionPage();
  doc.setFillColor(59, 130, 246);
  doc.roundedRect(MARGIN_LEFT, 52, 3.5, 3.5, 0.5, 0.5, "F");
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(11);
  doc.setFont("helvetica", "bold");
  doc.text("Borrow Transaction History", MARGIN_LEFT + 5.5, 55.2);

  let borrowRows: any[] = analytics.borrowTransactions.map((r) => [
    r.txId,
    r.reqId,
    r.dateTime,
    r.studentName,
    r.rollNo,
    r.department,
    r.componentName,
    r.sku,
    r.quantity.toString(),
    r.purpose.length > 26 ? `${r.purpose.slice(0, 23)}...` : r.purpose,
    r.faculty,
    r.status,
    r.remarks.length > 28 ? `${r.remarks.slice(0, 25)}...` : r.remarks,
  ]);
  if (borrowRows.length === 0) {
    borrowRows = [[{ content: "No borrow transactions match the selected filters", colSpan: 13, styles: { halign: "center" } }]];
  }

  const t2Widths = normalizeWidths([32, 46, 52, 48, 42, 26, 56, 42, 20, 48, 44, 52, 44].map((w) => w / PT_TO_MM), TABLE_WIDTH);
  autoTable(doc, {
    startY: 59,
    head: [["Tx ID", "Req ID", "Date & Time", "Student", "Roll No", "Dept", "Component", "SKU", "Qty", "Purpose", "Faculty", "Status", "Remarks"]],
    body: borrowRows,
    ...getAutoTableStyles([29, 78, 216]),
    columnStyles: {
      0: { cellWidth: t2Widths[0], halign: "center" },
      1: { cellWidth: t2Widths[1], halign: "center" },
      2: { cellWidth: t2Widths[2], halign: "left" },
      3: { cellWidth: t2Widths[3], halign: "left" },
      4: { cellWidth: t2Widths[4], halign: "center" },
      5: { cellWidth: t2Widths[5], halign: "center" },
      6: { cellWidth: t2Widths[6], halign: "left" },
      7: { cellWidth: t2Widths[7], halign: "center" },
      8: { cellWidth: t2Widths[8], halign: "center" },
      9: { cellWidth: t2Widths[9], halign: "left" },
      10: { cellWidth: t2Widths[10], halign: "left" },
      11: { cellWidth: t2Widths[11], halign: "center" },
      12: { cellWidth: t2Widths[12], halign: "left" },
    },
  });

  // SECTION 3: Return Transaction History
  addNewSectionPage();
  doc.setFillColor(16, 185, 129);
  doc.roundedRect(MARGIN_LEFT, 52, 3.5, 3.5, 0.5, 0.5, "F");
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(11);
  doc.setFont("helvetica", "bold");
  doc.text("Return Transaction History", MARGIN_LEFT + 5.5, 55.2);

  let returnRows: any[] = analytics.returnTransactions.map((r) => [
    r.txId,
    r.reqId,
    r.returnedDate,
    r.borrowedDate,
    r.studentName,
    r.componentName,
    r.quantity.toString(),
    r.condition,
    r.verifiedBy,
    r.remarks,
  ]);
  if (returnRows.length === 0) {
    returnRows = [[{ content: "No return transactions match the selected filters", colSpan: 10, styles: { halign: "center" } }]];
  }

  const t3Widths = normalizeWidths([44, 46, 52, 52, 54, 70, 22, 54, 54, 52].map((w) => w / PT_TO_MM), TABLE_WIDTH);
  autoTable(doc, {
    startY: 59,
    head: [["Tx ID", "Req ID", "Returned Date", "Borrowed Date", "Student", "Component", "Qty", "Condition", "Verified By", "Remarks"]],
    body: returnRows,
    ...getAutoTableStyles([16, 163, 74]),
    columnStyles: {
      0: { cellWidth: t3Widths[0], halign: "center" },
      1: { cellWidth: t3Widths[1], halign: "center" },
      2: { cellWidth: t3Widths[2], halign: "center" },
      3: { cellWidth: t3Widths[3], halign: "center" },
      4: { cellWidth: t3Widths[4], halign: "left" },
      5: { cellWidth: t3Widths[5], halign: "left" },
      6: { cellWidth: t3Widths[6], halign: "center" },
      7: { cellWidth: t3Widths[7], halign: "center" },
      8: { cellWidth: t3Widths[8], halign: "left" },
      9: { cellWidth: t3Widths[9], halign: "left" },
    },
  });

  // SECTION 4: Component Request History
  addNewSectionPage();
  doc.setFillColor(139, 92, 246);
  doc.roundedRect(MARGIN_LEFT, 52, 3.5, 3.5, 0.5, 0.5, "F");
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(11);
  doc.setFont("helvetica", "bold");
  doc.text("Component Request History", MARGIN_LEFT + 5.5, 55.2);

  let requestRows: any[] = analytics.requestHistory.map((r) => [
    r.requestId,
    r.studentName,
    r.rollNo,
    r.componentName,
    r.quantity.toString(),
    r.purpose.length > 26 ? `${r.purpose.slice(0, 23)}...` : r.purpose,
    r.requestedDate,
    r.approvedBy,
    r.status,
    r.remarks.length > 26 ? `${r.remarks.slice(0, 23)}...` : r.remarks,
  ]);
  if (requestRows.length === 0) {
    requestRows = [[{ content: "No component requests match the selected filters", colSpan: 10, styles: { halign: "center" } }]];
  }

  const t4Widths = normalizeWidths([44, 58, 52, 72, 24, 62, 54, 54, 48, 50].map((w) => w / PT_TO_MM), TABLE_WIDTH);
  autoTable(doc, {
    startY: 59,
    head: [["Request ID", "Student", "Roll Number", "Component", "Qty", "Purpose", "Requested Date", "Approved By", "Status", "Remarks"]],
    body: requestRows,
    ...getAutoTableStyles([124, 58, 237]),
    columnStyles: {
      0: { cellWidth: t4Widths[0], halign: "center" },
      1: { cellWidth: t4Widths[1], halign: "left" },
      2: { cellWidth: t4Widths[2], halign: "center" },
      3: { cellWidth: t4Widths[3], halign: "left" },
      4: { cellWidth: t4Widths[4], halign: "center" },
      5: { cellWidth: t4Widths[5], halign: "left" },
      6: { cellWidth: t4Widths[6], halign: "center" },
      7: { cellWidth: t4Widths[7], halign: "left" },
      8: { cellWidth: t4Widths[8], halign: "center" },
      9: { cellWidth: t4Widths[9], halign: "left" },
    },
  });

  // Dynamic Chart Drawing Helpers
  const chartW = (TABLE_WIDTH - 6) / 2;
  const chartH = 62;

  const drawHorizontalBarChart = (
    title: string,
    x: number,
    y: number,
    items: Array<{ label: string; value: number }>,
    barColor: [number, number, number],
  ) => {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text(title, x, y);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.4);
    doc.roundedRect(x, y + 2.5, chartW, chartH, 2, 2, "D");

    if (items.length === 0) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor(148, 163, 184);
      doc.text("No matching data", x + chartW / 2, y + 2.5 + chartH / 2, { align: "center" });
      return;
    }

    const maxVal = Math.max(1, ...items.map((i) => i.value));
    const labelW = 28;
    const barMaxW = chartW - labelW - 14;
    const rowStep = Math.min(11, (chartH - 10) / items.length);

    items.slice(0, 5).forEach((item, idx) => {
      const rowY = y + 9 + idx * rowStep;
      const shortLabel =
        item.label.length > 15 ? `${item.label.slice(0, 13)}..` : item.label;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(6.8);
      doc.setTextColor(71, 85, 105);
      doc.text(shortLabel, x + 3, rowY + 3.5);

      doc.setFillColor(241, 245, 249);
      doc.rect(x + labelW, rowY, barMaxW, 4.8, "F");

      const barW = item.value > 0 ? Math.max(2, (item.value / maxVal) * barMaxW) : 0;
      if (barW > 0) {
        doc.setFillColor(barColor[0], barColor[1], barColor[2]);
        doc.rect(x + labelW, rowY, barW, 4.8, "F");
      }

      doc.setFont("helvetica", "bold");
      doc.setFontSize(7);
      doc.setTextColor(15, 23, 42);
      doc.text(String(item.value), x + labelW + barW + 2, rowY + 3.7);
    });
  };

  const drawLineChart = (
    title: string,
    x: number,
    y: number,
    points: Array<{ label: string; value: number }>,
    lineColor: [number, number, number],
  ) => {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text(title, x, y);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.4);
    doc.roundedRect(x, y + 2.5, chartW, chartH, 2, 2, "D");

    if (points.length === 0) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor(148, 163, 184);
      doc.text("No matching data", x + chartW / 2, y + 2.5 + chartH / 2, { align: "center" });
      return;
    }

    const plotX = x + 12;
    const plotY = y + 2.5 + chartH - 12;
    const plotW = chartW - 18;
    const plotH = chartH - 22;
    const maxVal = Math.max(1, ...points.map((p) => p.value));

    doc.setDrawColor(241, 245, 249);
    doc.setLineWidth(0.4);
    [0, 0.5, 1].forEach((ratio) => {
      const gridY = plotY - ratio * plotH;
      doc.line(plotX, gridY, plotX + plotW, gridY);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(6);
      doc.setTextColor(148, 163, 184);
      const tickLabel = maxVal === 1 && ratio === 0.5 ? "0.5" : String(Math.round(maxVal * ratio));
      doc.text(tickLabel, plotX - 2, gridY + 1.5, { align: "right" });
    });

    const stepX = points.length > 1 ? plotW / (points.length - 1) : 0;
    const coords = points.map((p, idx) => ({
      px: plotX + idx * stepX,
      py: plotY - (p.value / maxVal) * plotH,
      label: p.label,
    }));

    doc.setFont("helvetica", "normal");
    doc.setFontSize(5.8);
    doc.setTextColor(100, 116, 139);
    coords.forEach((c) => {
      doc.text(c.label, c.px, plotY + 5, { align: "center" });
    });

    doc.setDrawColor(lineColor[0], lineColor[1], lineColor[2]);
    doc.setFillColor(lineColor[0], lineColor[1], lineColor[2]);
    doc.setLineWidth(1.1);
    for (let i = 0; i < coords.length - 1; i++) {
      doc.line(coords[i].px, coords[i].py, coords[i + 1].px, coords[i + 1].py);
      doc.circle(coords[i].px, coords[i].py, 1.1, "F");
    }
    if (coords.length > 0) {
      doc.circle(coords[coords.length - 1].px, coords[coords.length - 1].py, 1.1, "F");
    }
  };

  // SECTION 5: Charts & Analytics (Overview)
  addNewSectionPage();
  doc.setFillColor(6, 182, 212);
  doc.roundedRect(MARGIN_LEFT, 52, 3.5, 3.5, 0.5, 0.5, "F");
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(11);
  doc.setFont("helvetica", "bold");
  doc.text("Charts & Analytics (Overview)", MARGIN_LEFT + 5.5, 55.2);

  const chartStartY = 62;
  const col2X = MARGIN_LEFT + chartW + 6;
  drawHorizontalBarChart("Component Distribution (Top Categories)", MARGIN_LEFT, chartStartY, analytics.charts.componentDistribution, [124, 58, 237]);
  drawHorizontalBarChart("Active Loans vs Completed Returns", col2X, chartStartY, analytics.charts.activeVsReturned, [6, 182, 212]);
  drawLineChart("Monthly Request Transactions", MARGIN_LEFT, chartStartY + chartH + 10, analytics.charts.monthlyRequests, [37, 99, 235]);
  drawHorizontalBarChart("Category Requests Usage", col2X, chartStartY + chartH + 10, analytics.charts.categoryRequestsUsage, [234, 88, 12]);
  drawHorizontalBarChart("Most Borrowed Components (Units)", MARGIN_LEFT, chartStartY + (chartH + 10) * 2, analytics.charts.mostBorrowed, [16, 185, 129]);
  drawHorizontalBarChart("Top Requesting Users (Transactions)", col2X, chartStartY + (chartH + 10) * 2, analytics.charts.topRequestingUsers, [99, 102, 241]);

  // SECTION 6: Charts & Analytics (Details)
  addNewSectionPage();
  doc.setFillColor(6, 182, 212);
  doc.roundedRect(MARGIN_LEFT, 52, 3.5, 3.5, 0.5, 0.5, "F");
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(11);
  doc.setFont("helvetica", "bold");
  doc.text("Charts & Analytics (Details)", MARGIN_LEFT + 5.5, 55.2);

  drawHorizontalBarChart("Least Borrowed Components", MARGIN_LEFT, chartStartY, analytics.charts.leastBorrowed, [100, 116, 139]);
  drawHorizontalBarChart("Low Stock Level Warnings (Units)", col2X, chartStartY, analytics.charts.lowStockWarnings, [220, 38, 38]);
  drawLineChart("Inventory Item Growth Curve", MARGIN_LEFT, chartStartY + chartH + 10, analytics.charts.inventoryGrowth, [16, 185, 129]);
  drawLineChart("Daily Transactions (Last 7 Days)", col2X, chartStartY + chartH + 10, analytics.charts.dailyTransactions7d, [236, 72, 153]);

  // SECTION 7: Institutional Report Summary & Authorization
  addNewSectionPage();
  doc.setFillColor(99, 102, 241);
  doc.roundedRect(MARGIN_LEFT, 52, 3.5, 3.5, 0.5, 0.5, "F");
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(11);
  doc.setFont("helvetica", "bold");
  doc.text("Institutional Report Summary & Authorization", MARGIN_LEFT + 5.5, 55.2);

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.5);
  doc.roundedRect(MARGIN_LEFT, 58, TABLE_WIDTH, 65, 3, 3, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text("Report Metric Breakdown", MARGIN_LEFT + 5, 65);

  const metricsLeft = [
    { label: "Total Components in Database", val: analytics.kpis.totalComponents.toString() },
    { label: "Total Available Stock Units", val: analytics.kpis.availableStock.toString() },
    { label: "Total Borrow Transactions (Approved/Active/Closed)", val: analytics.kpis.totalBorrowTransactions.toString() },
    { label: "Total Return Transactions (Completed/Restocked)", val: analytics.kpis.totalReturnTransactions.toString() },
    { label: "Total Borrow Request Submissions", val: analytics.kpis.totalRequests.toString() },
  ];

  const metricsRight = [
    { label: "Approved Requests Count", val: analytics.kpis.approvedRequests.toString() },
    { label: "Pending Requests Count", val: analytics.kpis.pendingRequests.toString() },
    { label: "Rejected Requests Count", val: analytics.kpis.rejectedRequests.toString() },
    {
      label: "Estimated Total Inventory Value",
      val: `INR ${analytics.kpis.estimatedInventoryValue.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    },
  ];

  metricsLeft.forEach((m, i) => {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.8);
    doc.setTextColor(100, 116, 139);
    doc.text(m.label, MARGIN_LEFT + 5, 74 + i * 10);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text(m.val, MARGIN_LEFT + 5, 78.2 + i * 10);
  });

  metricsRight.forEach((m, i) => {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.8);
    doc.setTextColor(100, 116, 139);
    doc.text(m.label, MARGIN_LEFT + 98, 74 + i * 10);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text(m.val, MARGIN_LEFT + 98, 78.2 + i * 10);
  });

  doc.setFont("helvetica", "italic");
  doc.setFontSize(7);
  doc.setTextColor(100, 116, 139);
  doc.text(
    "This is a system-generated comprehensive inventory and audit trail document of EI HUB Enterprise. All transactions logged in this report are synchronized with the Cloudflare D1 database.",
    MARGIN_LEFT,
    129,
    { maxWidth: TABLE_WIDTH },
  );

  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text("Prepared By:", MARGIN_LEFT, 144);
  doc.text("Verified By:", MARGIN_LEFT + 95, 144);
  doc.text("Approved By:", MARGIN_LEFT, 174);
  doc.text("Authorized Laboratory In-Charge:", MARGIN_LEFT + 95, 174);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text(
    userRole === "admin" ? "Administrator / Head of Dept" : "Lab Manager / Inventory Assistant",
    MARGIN_LEFT,
    148.5,
  );
  doc.text(
    userRole === "admin" ? "Innovation Director / Principal" : "School of Innovation Laboratory Head",
    MARGIN_LEFT + 95,
    148.5,
  );
  doc.text("Principal / Director (KGISL IT)", MARGIN_LEFT, 178.5);
  doc.text("Dept of Electronics & Communication Engineering", MARGIN_LEFT + 95, 178.5);

  doc.setTextColor(71, 85, 105);
  doc.text("Signature: __________________________", MARGIN_LEFT, 161);
  doc.text("Date: ________________________", MARGIN_LEFT, 167);
  doc.text("Signature: __________________________", MARGIN_LEFT + 95, 161);
  doc.text("Date: ________________________", MARGIN_LEFT + 95, 167);

  doc.text("Signature: __________________________", MARGIN_LEFT, 191);
  doc.text("Date: ________________________", MARGIN_LEFT, 197);
  doc.text("Signature: __________________________", MARGIN_LEFT + 95, 191);
  doc.text("Date: ________________________", MARGIN_LEFT + 95, 197);

  // Official Seal Area
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.8);
  doc.circle(MARGIN_LEFT + 30, 224, 16, "D");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(148, 163, 184);
  doc.text("OFFICIAL SEAL", MARGIN_LEFT + 30, 222.5, { align: "center" });
  doc.text("AREA", MARGIN_LEFT + 30, 226.5, { align: "center" });

  // Audit Verification Box (no fake QR blocks)
  doc.setDrawColor(203, 213, 225);
  doc.setLineDashPattern([2, 2], 0);
  doc.rect(MARGIN_LEFT + 95, 208, TABLE_WIDTH - 95, 32, "D");
  doc.setLineDashPattern([], 0);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text("INSTITUTIONAL VERIFICATION", MARGIN_LEFT + 95 + (TABLE_WIDTH - 95) / 2, 219, { align: "center" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.8);
  doc.text(`Generated by: ${byStr}`, MARGIN_LEFT + 95 + (TABLE_WIDTH - 95) / 2, 225, { align: "center" });
  const currDate = new Date().toISOString().split("T")[0];
  doc.text(`Timestamp: ${dateStr} ${timeStr}`, MARGIN_LEFT + 95 + (TABLE_WIDTH - 95) / 2, 230, { align: "center" });

  // Stamp non-overlapping footer + exact Page X of Y on ALL pages
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.5);
    doc.line(MARGIN_LEFT, A4_HEIGHT - 16, A4_WIDTH - MARGIN_RIGHT, A4_HEIGHT - 16);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text(
      "EI HUB • Innovation SOI • KGISL Institute of Technology • Confidential",
      MARGIN_LEFT,
      A4_HEIGHT - 11,
    );
    doc.text("Generated Automatically", MARGIN_LEFT, A4_HEIGHT - 7);
    doc.text(
      `Page ${p} of ${totalPages}`,
      A4_WIDTH - MARGIN_RIGHT,
      A4_HEIGHT - 11,
      { align: "right" },
    );
  }

  if (download) {
    doc.save(options?.filename || `EIHUB_Enterprise_Report_${currDate}.pdf`);
  }
  return doc;
};
