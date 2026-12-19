/**
 * Pure-TypeScript A4 Institutional PDF generator (PDF 1.4, Helvetica & Helvetica-Bold).
 * Produces valid binary PDF bytes with institutional navy header, styled table rows,
 * hairline borders, and multi-page pagination with zero external dependencies.
 */

function escapePdfText(text: string): string {
  return text
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

export function generateReportPdfBytes(
  title: string,
  subtitle: string,
  headers: string[],
  rows: string[][],
): Uint8Array {
  const PAGE_W = 595; // A4 width in pt
  const PAGE_H = 842; // A4 height in pt
  const MARGIN_L = 36;
  const MARGIN_R = 36;
  const USABLE_W = PAGE_W - MARGIN_L - MARGIN_R; // 523 pt

  const colCount = Math.max(1, headers.length);
  const colW = USABLE_W / colCount;
  const maxChars = Math.max(8, Math.floor((colW - 8) / 4.6));

  const rowsPerPage = 30;
  const rowSlices: string[][][] = [];
  if (rows.length === 0) {
    rowSlices.push([]);
  } else {
    for (let i = 0; i < rows.length; i += rowsPerPage) {
      rowSlices.push(rows.slice(i, i + rowsPerPage));
    }
  }

  // Object layout:
  // 1: Catalog, 2: Pages, 3: Font Regular (Helvetica), 4: Font Bold (Helvetica-Bold)
  // Then per page: content stream + page object
  const objects: string[] = [];
  const pageObjIds: number[] = [];
  let nextId = 5;

  for (let p = 0; p < rowSlices.length; p++) {
    const contentId = nextId++;
    const pageId = nextId++;
    pageObjIds.push(pageId);

    const ops: string[] = [];

    // Navy Institutional Header Banner (#0B1F4A -> 0.043 0.122 0.290)
    ops.push("0.043 0.122 0.290 rg");
    ops.push(`${MARGIN_L} ${PAGE_H - 82} ${USABLE_W} 46 re f`);

    // Header Title & Subtitle in white
    ops.push("1 1 1 rg");
    ops.push("BT /F2 13 Tf");
    ops.push(`${MARGIN_L + 14} ${PAGE_H - 56} Td (${escapePdfText(title.slice(0, 72))}) Tj ET`);
    ops.push("0.82 0.87 0.96 rg");
    ops.push("BT /F1 8.5 Tf");
    ops.push(`${MARGIN_L + 14} ${PAGE_H - 70} Td (${escapePdfText(subtitle.slice(0, 96))}) Tj ET`);

    // Table Header Row
    const tableTopY = PAGE_H - 100;
    const headH = 22;
    ops.push("0.043 0.122 0.290 rg");
    ops.push(`${MARGIN_L} ${tableTopY - headH} ${USABLE_W} ${headH} re f`);
    ops.push("1 1 1 rg");
    for (let c = 0; c < headers.length; c++) {
      const cellX = MARGIN_L + c * colW + 5;
      const cellY = tableTopY - 14;
      const hTxt = escapePdfText(String(headers[c] ?? "").slice(0, maxChars));
      ops.push(`BT /F2 8 Tf ${cellX.toFixed(1)} ${cellY} Td (${hTxt}) Tj ET`);
    }

    // Data Rows
    const pageRows = rowSlices[p];
    const rowH = 20;
    if (pageRows.length === 0) {
      ops.push("0.97 0.98 0.99 rg");
      ops.push(`${MARGIN_L} ${tableTopY - headH - 26} ${USABLE_W} 26 re f`);
      ops.push("0.39 0.45 0.55 rg");
      ops.push(`BT /F1 9 Tf ${MARGIN_L + 12} ${tableTopY - headH - 17} Td (No records matched the selected criteria.) Tj ET`);
    } else {
      for (let rIdx = 0; rIdx < pageRows.length; rIdx++) {
        const rowYTop = tableTopY - headH - rIdx * rowH;
        const rowYBot = rowYTop - rowH;

        // Subtle zebra fill
        if (rIdx % 2 === 1) {
          ops.push("0.973 0.980 0.988 rg");
          ops.push(`${MARGIN_L} ${rowYBot} ${USABLE_W} ${rowH} re f`);
        }

        // Hairline row border
        ops.push("0.886 0.910 0.941 RG 0.4 w");
        ops.push(`${MARGIN_L} ${rowYBot} m ${MARGIN_L + USABLE_W} ${rowYBot} l S`);

        // Cell text
        ops.push("0.067 0.094 0.153 rg");
        const row = pageRows[rIdx];
        for (let c = 0; c < headers.length; c++) {
          const cellX = MARGIN_L + c * colW + 5;
          const cellTextY = rowYBot + 6.5;
          const val = escapePdfText(String(row[c] ?? "").slice(0, maxChars));
          ops.push(`BT /F1 7.8 Tf ${cellX.toFixed(1)} ${cellTextY.toFixed(1)} Td (${val}) Tj ET`);
        }
      }
    }

    // Outer table hairline border
    const totalTableH = headH + (pageRows.length > 0 ? pageRows.length * rowH : 26);
    ops.push("0.80 0.84 0.88 RG 0.5 w");
    ops.push(`${MARGIN_L} ${tableTopY - totalTableH} ${USABLE_W} ${totalTableH} re S`);

    // Footer divider & text
    ops.push("0.886 0.910 0.941 RG 0.5 w");
    ops.push(`${MARGIN_L} 46 m ${MARGIN_L + USABLE_W} 46 l S`);
    ops.push("0.58 0.64 0.72 rg");
    ops.push(`BT /F1 8 Tf ${MARGIN_L} 32 Td (EI HUB - School of Innovation - KGISL Institute of Technology) Tj ET`);
    ops.push(`BT /F1 8 Tf ${PAGE_W - MARGIN_R - 52} 32 Td (Page ${p + 1} of ${rowSlices.length}) Tj ET`);

    const stream = ops.join("\n");
    objects[contentId] = `${contentId} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`;
    objects[pageId] = `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`;
  }

  objects[1] = "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
  objects[2] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageObjIds.length} >>\nendobj\n`;
  objects[3] = "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n";
  objects[4] = "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n";

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let i = 1; i < nextId; i++) {
    offsets[i] = pdf.length;
    pdf += objects[i];
  }

  const xrefStart = pdf.length;
  pdf += `xref\n0 ${nextId}\n0000000000 65535 f \n`;
  for (let i = 1; i < nextId; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${nextId} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  return new TextEncoder().encode(pdf);
}
