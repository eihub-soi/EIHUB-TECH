import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import QRCode from "qrcode";
import { BorrowRequest, ComponentItem, SystemOverviewStats } from "../types";
import { formatDateOnly, formatTimestamp } from "./timestamp";
import { extractDueDate } from "./purposeParser";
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

  const getStatusBadgeColors = (rawStatus: string) => {
    const status = String(rawStatus || "PENDING").toUpperCase();
    if (status === "RETURNED") {
      return { bg: [219, 234, 254], text: [29, 78, 216] };
    }
    if (status === "PENDING" || status === "RETURN-PENDING" || status === "RETURN-REQUESTED") {
      return { bg: [254, 243, 199], text: [180, 83, 9] };
    }
    if (status === "REJECTED" || status === "OVERDUE" || status === "RETURN-REJECTED") {
      return { bg: [254, 226, 226], text: [185, 28, 28] };
    }
    return { bg: [220, 252, 231], text: [22, 101, 52] };
  };

  // Title & Top-Right Status Pill
  doc.setTextColor(primaryNavy[0], primaryNavy[1], primaryNavy[2]);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13.5);
  doc.text("Component Transaction Receipt", 14, 49);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(textMuted[0], textMuted[1], textMuted[2]);
  doc.text("Official Laboratory Component Issuance & Return Record", 14, 53.8);

  const headerStatus = String(request.status || "pending").toUpperCase();
  const headerColors = getStatusBadgeColors(headerStatus);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.5);
  const pillW = Math.max(26, doc.getTextWidth(headerStatus) + 8);
  const pillX = 196 - pillW;
  doc.setFillColor(headerColors.bg[0], headerColors.bg[1], headerColors.bg[2]);
  doc.roundedRect(pillX, 45.2, pillW, 6.2, 1.8, 1.8, "F");
  doc.setTextColor(headerColors.text[0], headerColors.text[1], headerColors.text[2]);
  doc.text(headerStatus, pillX + pillW / 2, 49.3, { align: "center" });

  // Dynamic-height Summary Card
  const cardTopY = 57.5;
  const rowStep = 6.2;

  const dueDate = extractDueDate(request);
  const leftFields: Array<[string, string]> = [
    ["Transaction Ref", (request.request_code || request.id).toUpperCase()],
    ["Requested Date", request.requested_at ? formatDateOnly(request.requested_at) : "N/A"],
    ["Approved Date", request.approved_at ? formatDateOnly(request.approved_at) : "Pending"],
    ["Due Date", dueDate ? formatDateOnly(dueDate) : "N/A"],
  ];
  if (request.returned_at) {
    leftFields.push(["Returned Date", formatDateOnly(request.returned_at)]);
  }

  const rightFields: Array<[string, string]> = [
    ["Student Name", request.student_name || "N/A"],
    ["Register No", request.student_register_no || "N/A"],
    ["Department", request.student_department || "N/A"],
    ["Issued By", request.approved_by_name || "Pending Approval"],
  ];

  // Measure wrapped heights before drawing card frame
  doc.setFontSize(8.5);
  const measureColumnEndY = (fields: Array<[string, string]>, valueMaxW: number) => {
    let y = cardTopY + 6.5;
    for (const [, val] of fields) {
      const lines = doc.splitTextToSize(val, valueMaxW);
      y += Math.max(rowStep, lines.length * 4.2 + 2);
    }
    return y;
  };

  const leftEndY = measureColumnEndY(leftFields, 47);
  const rightEndY = measureColumnEndY(rightFields, 57);
  const cardHeight = Math.max(leftEndY, rightEndY) - cardTopY + 2;

  doc.setDrawColor(borderHairline[0], borderHairline[1], borderHairline[2]);
  doc.setFillColor(248, 250, 252);
  doc.setLineWidth(0.4);
  doc.roundedRect(14, cardTopY, 182, cardHeight, 2.5, 2.5, "FD");
  doc.line(104, cardTopY + 4, 104, cardTopY + cardHeight - 4);

  const drawColumn = (
    fields: Array<[string, string]>,
    labelX: number,
    valueX: number,
    valueMaxW: number,
  ) => {
    let y = cardTopY + 6.5;
    for (const [label, val] of fields) {
      doc.setFont("helvetica", "normal");
      doc.setTextColor(textMuted[0], textMuted[1], textMuted[2]);
      doc.text(label, labelX, y);

      doc.setFont("helvetica", "bold");
      doc.setTextColor(textPrimary[0], textPrimary[1], textPrimary[2]);
      const lines = doc.splitTextToSize(val, valueMaxW);
      doc.text(lines, valueX, y);
      y += Math.max(rowStep, lines.length * 4.2 + 2);
    }
  };

  drawColumn(leftFields, 18, 52, 47);
  drawColumn(rightFields, 108, 134, 57);

  // Items Table (supports multi-item & single-item requests)
  const formattedPurpose = formatPurposeForPdf(request.purpose);
  const receiptRows =
    Array.isArray(request.items) && request.items.length > 0
      ? request.items.map((item) => [
          item.component_sku || item.component_id || "—",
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
    startY: cardTopY + cardHeight + 6,
    head: [
      ["Item SKU", "Component Name", "Category", "Qty", "Purpose", "Status"],
    ],
    body: receiptRows,
    margin: { left: 14, right: 14, top: 46, bottom: 22 },
    theme: "grid",
    styles: {
      fontSize: 8.2,
      cellPadding: 3.5,
      valign: "middle",
      textColor: [30, 41, 59],
      lineColor: [226, 232, 240],
      lineWidth: 0.4,
      overflow: "linebreak",
    },
    headStyles: {
      fillColor: primaryNavy,
      textColor: [255, 255, 255],
      fontStyle: "bold",
      halign: "center",
      valign: "middle",
      fontSize: 8.5,
      cellPadding: 4,
    },
    columnStyles: {
      0: { cellWidth: 29, halign: "left" },
      1: { cellWidth: 40, halign: "left" },
      2: { cellWidth: 27, halign: "center" },
      3: { cellWidth: 14, halign: "center" },
      4: { cellWidth: 48, halign: "left" },
      5: { cellWidth: 24, halign: "center" },
    },
    didDrawCell: (data) => {
      if (data.column.index === 5 && data.cell.section === "body") {
        const status = String(data.cell.raw || "");
        const { x, y, width, height } = data.cell;

        doc.setFillColor(255, 255, 255);
        doc.rect(x + 0.4, y + 0.4, width - 0.8, height - 0.8, "F");

        const { bg, text: textCol } = getStatusBadgeColors(status);
        const badgeH = Math.min(6.4, height - 2.4);
        const badgeY = y + (height - badgeH) / 2;

        doc.setFillColor(bg[0], bg[1], bg[2]);
        doc.roundedRect(x + 2, badgeY, width - 4, badgeH, 1.5, 1.5, "F");

        doc.setTextColor(textCol[0], textCol[1], textCol[2]);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(7);
        doc.text(status, x + width / 2, badgeY + badgeH / 2 + 0.9, {
          align: "center",
        });
      }
    },
  });

  // Verification & Authorization Section
  let verifyY = ((doc as any).lastAutoTable?.finalY || cardTopY + cardHeight + 36) + 8;
  const verifyBoxH = 44;
  if (verifyY + verifyBoxH > 274) {
    doc.addPage();
    verifyY = 48;
  }

  doc.setDrawColor(borderHairline[0], borderHairline[1], borderHairline[2]);
  doc.setFillColor(248, 250, 252);
  doc.setLineWidth(0.4);
  doc.roundedRect(14, verifyY, 182, verifyBoxH, 2.5, 2.5, "FD");

  // QR Code Box (uses cryptographic verification_token, falling back to request_code for legacy rows)
  const qrToken = request.verification_token || request.request_code || request.id;
  if (qrToken) {
    try {
      const verifyUrl = `${window.location.origin}/verify-receipt/${encodeURIComponent(qrToken)}`;
      const qrDataUrl = await QRCode.toDataURL(verifyUrl, {
        width: 180,
        margin: 1,
        color: {
          dark: "#0B1F4A",
          light: "#FFFFFF",
        },
      });
      doc.setFillColor(255, 255, 255);
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(18, verifyY + 4, 36, 36, 1.5, 1.5, "FD");
      doc.addImage(qrDataUrl, "PNG", 19.5, verifyY + 5.5, 33, 33);
    } catch (err) {
      console.error("Error generating QR code:", err);
    }
  }

  // Verification Instructions
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(primaryNavy[0], primaryNavy[1], primaryNavy[2]);
  doc.text("QR Verification & Status Check", 59, verifyY + 10.5);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.8);
  doc.setTextColor(textMuted[0], textMuted[1], textMuted[2]);
  const verifyCopy = doc.splitTextToSize(
    "Scan this QR code with any camera or scanner to verify live authenticity and update issuance or return status on the EI HUB Portal.",
    73,
  );
  doc.text(verifyCopy, 59, verifyY + 16);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(textPrimary[0], textPrimary[1], textPrimary[2]);
  doc.text(`Reference: ${(request.request_code || request.id).toUpperCase()}`, 59, verifyY + 35.5);

  // Signature Area
  doc.setDrawColor(borderHairline[0], borderHairline[1], borderHairline[2]);
  doc.line(137, verifyY + 4, 137, verifyY + verifyBoxH - 4);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.2);
  doc.setTextColor(primaryNavy[0], primaryNavy[1], primaryNavy[2]);
  doc.text("Authorized Verification", 142, verifyY + 10.5);

  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.35);
  doc.line(142, verifyY + 29, 191, verifyY + 29);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(textMuted[0], textMuted[1], textMuted[2]);
  doc.text("Faculty / Lab In-Charge Signature", 142, verifyY + 34);
  doc.text(
    request.approved_by_name ? `Issuer: ${request.approved_by_name}` : "Pending Issuer Sign-off",
    142,
    verifyY + 39,
    { maxWidth: 50 },
  );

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
  const MARGIN_LEFT = 36 / PT_TO_MM; // 12.70 mm
  const MARGIN_RIGHT = 36 / PT_TO_MM;

  const getPageMetrics = () => {
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    return {
      pageW,
      pageH,
      contentW: pageW - MARGIN_LEFT - MARGIN_RIGHT,
    };
  };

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

  const drawPageHeader = (pageNumber: number): number => {
    doc.setPage(pageNumber);
    const { pageW, contentW } = getPageMetrics();
    // Preserve banner aspect ratio (184.6 x 35) centered on landscape, full-width on portrait
    const bannerW = Math.min(contentW, 190);
    const bannerX = (pageW - bannerW) / 2;
    doc.addImage(pdfBannerBase64, "JPEG", bannerX, 5, bannerW, 35);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.2);
    doc.setTextColor(75, 85, 101);
    const metaTop = `Report: ${reportType}  ·  Generated: ${dateStr} ${timeStr}  ·  By: ${byStr}`;
    const metaBottom = `Range: ${dateRangeText}  ·  Filters: ${filterStr}`;
    const topLines = doc.splitTextToSize(metaTop, contentW);
    doc.text(topLines, MARGIN_LEFT, 44);
    const bottomStartY = 44 + topLines.length * 3.6;
    const bottomLines = doc.splitTextToSize(metaBottom, contentW);
    doc.text(bottomLines, MARGIN_LEFT, bottomStartY);
    return bottomStartY + bottomLines.length * 3.6 + 2;
  };

  let lastHeaderBottomY = 52;
  const addOrientedPage = (orientation: "portrait" | "landscape") => {
    doc.addPage("a4", orientation);
    const pageNum = doc.getNumberOfPages();
    const headerBottomY = drawPageHeader(pageNum);
    lastHeaderBottomY = headerBottomY;
    return { pageNum, headerBottomY };
  };

  const getAutoTableStyles = (headColor: [number, number, number], headerTopY: number) => ({
    theme: "grid" as const,
    margin: { top: headerTopY, left: MARGIN_LEFT, right: MARGIN_RIGHT, bottom: 20 },
    rowPageBreak: "avoid" as const,
    showHead: "everyPage" as const,
    didDrawPage: (data: any) => {
      if (data.pageNumber > 1) {
        const currentDocPage =
          typeof (doc as any).getCurrentPageInfo === "function"
            ? (doc as any).getCurrentPageInfo().pageNumber
            : doc.getNumberOfPages();
        drawPageHeader(currentDocPage);
      }
    },
    styles: {
      fontSize: 7.4,
      cellPadding: { top: 1.6, right: 1.6, bottom: 1.6, left: 1.6 },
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
      fontSize: 7.4,
      cellPadding: { top: 1.8, right: 1.4, bottom: 1.8, left: 1.4 },
    },
  });

  // SECTION 1: Inventory Overview (Portrait)
  const page1HeaderBottom = drawPageHeader(1);
  const { contentW: portraitW } = getPageMetrics();

  const startY = Math.max(53, page1HeaderBottom);
  const cardH = 14.5;
  const gapY = 4;
  const kpis = [
    { title: "CATEGORIES", val: analytics.kpis.totalCategories.toString(), color: [29, 78, 216] },
    { title: "COMPONENTS", val: (stats.totalComponents ?? analytics.kpis.totalComponents).toString(), color: [16, 185, 129] },
    { title: "AVAILABLE", val: (stats.availableStock ?? analytics.kpis.availableStock).toString(), color: [16, 185, 129] },
    { title: "OUTSTANDING", val: analytics.kpis.outstandingStock.toString(), color: [249, 115, 22] },
    { title: "RETURNED", val: analytics.kpis.totalReturnTransactions.toString(), color: [249, 115, 22] },
    { title: "LOW STOCK", val: analytics.kpis.lowStockCount.toString(), color: [249, 115, 22] },
    { title: "OUT OF STOCK", val: analytics.kpis.outOfStockCount.toString(), color: [225, 29, 72] },
    { title: "PENDING REQ", val: analytics.kpis.pendingRequests.toString(), color: [56, 189, 248] },
    { title: "APPROVED REQ", val: analytics.kpis.approvedRequests.toString(), color: [16, 185, 129] },
    { title: "REJECTED REQ", val: analytics.kpis.rejectedRequests.toString(), color: [225, 29, 72] },
    { title: "TOTAL TRANS", val: analytics.kpis.totalRequests.toString(), color: [29, 78, 216] },
  ];

  const newCardW = (portraitW - 10) / 6;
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
    c.outstanding.toString(),
    c.returned.toString(),
    c.damaged.toString(),
    c.reserved.toString(),
    c.location,
  ]);
  if (inventoryRows.length === 0) {
    inventoryRows = [[{ content: "No components match the selected filters", colSpan: 10, styles: { halign: "center" } }]];
  }

  const t1Widths = normalizeWidths([76, 108, 72, 34, 36, 40, 36, 42, 42, 74].map((w) => w / PT_TO_MM), portraitW);
  autoTable(doc, {
    startY: table1Y + 3,
    head: [["SKU", "Component Name", "Category", "Total", "Avail", "Outst", "Return", "Damaged", "Reserved", "Location"]],
    body: inventoryRows,
    ...getAutoTableStyles([11, 31, 74], page1HeaderBottom),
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

  // Helper to flow wide tables naturally on Landscape A4 without unnecessary blank pages
  const startLandscapeSection = (
    title: string,
    accent: [number, number, number],
    preferNewPage: boolean,
  ): { headingY: number; contentW: number; headerBottomY: number } => {
    const prevFinalY = (doc as any).lastAutoTable?.finalY ?? 0;
    const { pageW, pageH, contentW } = getPageMetrics();
    const isCurrentlyLandscape = pageW > pageH;
    let headerBottomY = lastHeaderBottomY;
    let headingY = headerBottomY + 3;

    if (preferNewPage || !isCurrentlyLandscape || prevFinalY + 52 > pageH - 20) {
      const next = addOrientedPage("landscape");
      headerBottomY = next.headerBottomY;
      headingY = headerBottomY + 3;
    } else {
      headingY = prevFinalY + 10;
    }

    doc.setFillColor(accent[0], accent[1], accent[2]);
    doc.roundedRect(MARGIN_LEFT, headingY - 3.2, 3.5, 3.5, 0.5, 0.5, "F");
    doc.setTextColor(15, 23, 42);
    doc.setFontSize(11);
    doc.setFont("helvetica", "bold");
    doc.text(title, MARGIN_LEFT + 5.5, headingY);

    return {
      headingY,
      contentW: getPageMetrics().contentW,
      headerBottomY,
    };
  };

  // SECTION 2: Borrow Transaction History (Landscape A4)
  const s2 = startLandscapeSection("Borrow Transaction History", [59, 130, 246], true);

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
    r.purpose,
    r.faculty,
    r.status,
    r.remarks,
  ]);
  if (borrowRows.length === 0) {
    borrowRows = [[{ content: "No borrow transactions match the selected filters", colSpan: 13, styles: { halign: "center" } }]];
  }

  const t2Widths = normalizeWidths([12, 19, 26, 23, 18, 24, 29, 24, 9, 31, 21, 20, 20].map((w) => w), s2.contentW);
  autoTable(doc, {
    startY: s2.headingY + 4,
    head: [["Tx ID", "Req ID", "Date & Time", "Student", "Roll No", "Dept", "Component", "SKU", "Qty", "Purpose", "Faculty", "Status", "Remarks"]],
    body: borrowRows,
    ...getAutoTableStyles([29, 78, 216], s2.headerBottomY),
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

  // SECTION 3: Return Transaction History (Landscape A4, flows naturally if space remains)
  const s3 = startLandscapeSection("Return Transaction History", [16, 185, 129], false);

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

  const t3Widths = normalizeWidths([16, 22, 24, 24, 30, 40, 12, 32, 28, 42].map((w) => w), s3.contentW);
  autoTable(doc, {
    startY: s3.headingY + 4,
    head: [["Tx ID", "Req ID", "Returned Date", "Borrowed Date", "Student", "Component", "Qty", "Condition", "Verified By", "Remarks"]],
    body: returnRows,
    ...getAutoTableStyles([16, 163, 74], s3.headerBottomY),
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

  // SECTION 4: Component Request History (Landscape A4, flows naturally if space remains)
  const s4 = startLandscapeSection("Component Request History", [139, 92, 246], false);

  let requestRows: any[] = analytics.requestHistory.map((r) => [
    r.requestId,
    r.studentName,
    r.rollNo,
    r.componentName,
    r.quantity.toString(),
    r.purpose,
    r.requestedDate,
    r.approvedBy,
    r.status,
    r.remarks,
  ]);
  if (requestRows.length === 0) {
    requestRows = [[{ content: "No component requests match the selected filters", colSpan: 10, styles: { halign: "center" } }]];
  }

  const t4Widths = normalizeWidths([22, 28, 22, 38, 11, 46, 24, 26, 20, 34].map((w) => w), s4.contentW);
  autoTable(doc, {
    startY: s4.headingY + 4,
    head: [["Request ID", "Student", "Roll Number", "Component", "Qty", "Purpose", "Requested Date", "Approved By", "Status", "Remarks"]],
    body: requestRows,
    ...getAutoTableStyles([124, 58, 237], s4.headerBottomY),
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

  // Dynamic Chart Drawing Helpers (Portrait A4, complete multiline labels — zero truncation)
  const chartW = (portraitW - 6) / 2;
  const chartH = 64;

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

    const visibleItems = items.slice(0, 5);
    const maxVal = Math.max(1, ...visibleItems.map((i) => i.value));
    const labelW = 42;
    const barMaxW = chartW - labelW - 14;
    const rowStep = Math.min(11.5, (chartH - 8) / visibleItems.length);

    visibleItems.forEach((item, idx) => {
      const rowY = y + 6.5 + idx * rowStep;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(6.2);
      doc.setTextColor(71, 85, 105);
      const wrappedLabel = doc.splitTextToSize(item.label, labelW - 4).slice(0, 2);
      doc.text(wrappedLabel, x + 2.5, rowY + (wrappedLabel.length > 1 ? 2.2 : 3.6));

      doc.setFillColor(241, 245, 249);
      doc.rect(x + labelW, rowY + 0.5, barMaxW, 4.4, "F");

      const barW = item.value > 0 ? Math.max(2, (item.value / maxVal) * barMaxW) : 0;
      if (barW > 0) {
        doc.setFillColor(barColor[0], barColor[1], barColor[2]);
        doc.rect(x + labelW, rowY + 0.5, barW, 4.4, "F");
      }

      doc.setFont("helvetica", "bold");
      doc.setFontSize(6.8);
      doc.setTextColor(15, 23, 42);
      doc.text(String(item.value), x + labelW + barW + 2, rowY + 3.8);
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

  // SECTION 5: Charts & Analytics (Overview — Portrait A4)
  const s5 = addOrientedPage("portrait");
  const s5HeadY = Math.max(54, s5.headerBottomY + 2);
  doc.setFillColor(6, 182, 212);
  doc.roundedRect(MARGIN_LEFT, s5HeadY - 3.2, 3.5, 3.5, 0.5, 0.5, "F");
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(11);
  doc.setFont("helvetica", "bold");
  doc.text("Charts & Analytics (Overview)", MARGIN_LEFT + 5.5, s5HeadY);

  const chartStartY = s5HeadY + 6;
  const col2X = MARGIN_LEFT + chartW + 6;
  drawHorizontalBarChart("Component Distribution (Top Categories)", MARGIN_LEFT, chartStartY, analytics.charts.componentDistribution, [124, 58, 237]);
  drawHorizontalBarChart("Active Loans vs Completed Returns", col2X, chartStartY, analytics.charts.activeVsReturned, [6, 182, 212]);
  drawLineChart("Monthly Request Transactions", MARGIN_LEFT, chartStartY + chartH + 8, analytics.charts.monthlyRequests, [37, 99, 235]);
  drawHorizontalBarChart("Category Requests Usage", col2X, chartStartY + chartH + 8, analytics.charts.categoryRequestsUsage, [234, 88, 12]);
  drawHorizontalBarChart("Most Borrowed Components (Units)", MARGIN_LEFT, chartStartY + (chartH + 8) * 2, analytics.charts.mostBorrowed, [16, 185, 129]);
  drawHorizontalBarChart("Top Requesting Users (Transactions)", col2X, chartStartY + (chartH + 8) * 2, analytics.charts.topRequestingUsers, [99, 102, 241]);

  // SECTION 6: Charts & Analytics (Details — Portrait A4)
  const s6 = addOrientedPage("portrait");
  const s6HeadY = Math.max(54, s6.headerBottomY + 2);
  doc.setFillColor(6, 182, 212);
  doc.roundedRect(MARGIN_LEFT, s6HeadY - 3.2, 3.5, 3.5, 0.5, 0.5, "F");
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(11);
  doc.setFont("helvetica", "bold");
  doc.text("Charts & Analytics (Details)", MARGIN_LEFT + 5.5, s6HeadY);

  const s6ChartStartY = s6HeadY + 6;
  drawHorizontalBarChart("Least Borrowed Components", MARGIN_LEFT, s6ChartStartY, analytics.charts.leastBorrowed, [100, 116, 139]);
  drawHorizontalBarChart("Low Stock Level Warnings (Units)", col2X, s6ChartStartY, analytics.charts.lowStockWarnings, [220, 38, 38]);
  drawLineChart("Inventory Item Growth Curve", MARGIN_LEFT, s6ChartStartY + chartH + 10, analytics.charts.inventoryGrowth, [16, 185, 129]);
  drawLineChart("Daily Transactions (Last 7 Days)", col2X, s6ChartStartY + chartH + 10, analytics.charts.dailyTransactions7d, [236, 72, 153]);

  // SECTION 7: Institutional Report Summary & Authorization (Portrait A4)
  const s7 = addOrientedPage("portrait");
  const s7HeadY = Math.max(54, s7.headerBottomY + 2);
  doc.setFillColor(99, 102, 241);
  doc.roundedRect(MARGIN_LEFT, s7HeadY - 3.2, 3.5, 3.5, 0.5, 0.5, "F");
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(11);
  doc.setFont("helvetica", "bold");
  doc.text("Institutional Report Summary & Authorization", MARGIN_LEFT + 5.5, s7HeadY);

  const boxY = s7HeadY + 4;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.5);
  doc.roundedRect(MARGIN_LEFT, boxY, portraitW, 65, 3, 3, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text("Report Metric Breakdown", MARGIN_LEFT + 5, boxY + 7);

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
    doc.text(m.label, MARGIN_LEFT + 5, boxY + 16 + i * 10);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text(m.val, MARGIN_LEFT + 5, boxY + 20.2 + i * 10);
  });

  metricsRight.forEach((m, i) => {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.8);
    doc.setTextColor(100, 116, 139);
    doc.text(m.label, MARGIN_LEFT + 98, boxY + 16 + i * 10);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text(m.val, MARGIN_LEFT + 98, boxY + 20.2 + i * 10);
  });

  doc.setFont("helvetica", "italic");
  doc.setFontSize(7);
  doc.setTextColor(100, 116, 139);
  doc.text(
    "This is a system-generated comprehensive inventory and audit trail document of EI HUB Enterprise. All transactions logged in this report are synchronized with the Cloudflare D1 database.",
    MARGIN_LEFT,
    boxY + 71,
    { maxWidth: portraitW },
  );

  const authBaseY = boxY + 86;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text("Prepared By:", MARGIN_LEFT, authBaseY);
  doc.text("Verified By:", MARGIN_LEFT + 95, authBaseY);
  doc.text("Approved By:", MARGIN_LEFT, authBaseY + 30);
  doc.text("Authorized Laboratory In-Charge:", MARGIN_LEFT + 95, authBaseY + 30);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text(
    userRole === "admin" ? "Administrator / Head of Dept" : "Lab Manager / Inventory Assistant",
    MARGIN_LEFT,
    authBaseY + 4.5,
  );
  doc.text(
    userRole === "admin" ? "Innovation Director / Principal" : "School of Innovation Laboratory Head",
    MARGIN_LEFT + 95,
    authBaseY + 4.5,
  );
  doc.text("Principal / Director (KGISL IT)", MARGIN_LEFT, authBaseY + 34.5);
  doc.text("Dept of Electronics & Communication Engineering", MARGIN_LEFT + 95, authBaseY + 34.5);

  doc.setTextColor(71, 85, 105);
  doc.text("Signature: __________________________", MARGIN_LEFT, authBaseY + 17);
  doc.text("Date: ________________________", MARGIN_LEFT, authBaseY + 23);
  doc.text("Signature: __________________________", MARGIN_LEFT + 95, authBaseY + 17);
  doc.text("Date: ________________________", MARGIN_LEFT + 95, authBaseY + 23);

  doc.text("Signature: __________________________", MARGIN_LEFT, authBaseY + 47);
  doc.text("Date: ________________________", MARGIN_LEFT, authBaseY + 53);
  doc.text("Signature: __________________________", MARGIN_LEFT + 95, authBaseY + 47);
  doc.text("Date: ________________________", MARGIN_LEFT + 95, authBaseY + 53);

  const sealCenterY = authBaseY + 79;
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.8);
  doc.circle(MARGIN_LEFT + 30, sealCenterY, 16, "D");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(148, 163, 184);
  doc.text("OFFICIAL SEAL", MARGIN_LEFT + 30, sealCenterY - 1.5, { align: "center" });
  doc.text("AREA", MARGIN_LEFT + 30, sealCenterY + 2.5, { align: "center" });

  const verBoxY = authBaseY + 63;
  doc.setDrawColor(203, 213, 225);
  doc.setLineDashPattern([2, 2], 0);
  doc.rect(MARGIN_LEFT + 95, verBoxY, portraitW - 95, 32, "D");
  doc.setLineDashPattern([], 0);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text("INSTITUTIONAL VERIFICATION", MARGIN_LEFT + 95 + (portraitW - 95) / 2, verBoxY + 11, { align: "center" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.8);
  doc.text(`Generated by: ${byStr}`, MARGIN_LEFT + 95 + (portraitW - 95) / 2, verBoxY + 17, { align: "center" });
  const currDate = new Date().toISOString().split("T")[0];
  doc.text(`Timestamp: ${dateStr} ${timeStr}`, MARGIN_LEFT + 95 + (portraitW - 95) / 2, verBoxY + 22, { align: "center" });

  // Stamp non-overlapping footer + exact Page X of Y on ALL pages (Portrait & Landscape)
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    const { pageW, pageH } = getPageMetrics();
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.5);
    doc.line(MARGIN_LEFT, pageH - 16, pageW - MARGIN_RIGHT, pageH - 16);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text(
      "EI HUB • Innovation SOI • KGISL Institute of Technology • Confidential",
      MARGIN_LEFT,
      pageH - 11,
    );
    doc.text("Generated Automatically", MARGIN_LEFT, pageH - 7);
    doc.text(
      `Page ${p} of ${totalPages}`,
      pageW - MARGIN_RIGHT,
      pageH - 11,
      { align: "right" },
    );
  }

  if (download) {
    doc.save(options?.filename || `EIHUB_Enterprise_Report_${currDate}.pdf`);
  }
  return doc;
};
