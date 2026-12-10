/**
 * Minimal pure-TypeScript A4 English PDF generator (PDF 1.4, Helvetica).
 * Produces valid binary PDF bytes with multi-page pagination and zero external dependencies.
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
  const lines: string[] = [title, subtitle, "-".repeat(78), headers.join(" | "), "-".repeat(78)];
  if (rows.length === 0) {
    lines.push("(No records matched the selected criteria.)");
  } else {
    for (const r of rows) {
      lines.push(r.map((c) => String(c ?? "").slice(0, 28)).join(" | ").slice(0, 92));
    }
  }

  const linesPerPage = 44;
  const pages: string[][] = [];
  for (let i = 0; i < lines.length; i += linesPerPage) {
    pages.push(lines.slice(i, i + linesPerPage));
  }
  if (pages.length === 0) pages.push([title]);

  // Object layout:
  // 1: Catalog, 2: Pages, 3: Font (Helvetica), then per page: content stream + page object
  const objects: string[] = [];
  const pageObjIds: number[] = [];
  let nextId = 4;

  for (let p = 0; p < pages.length; p++) {
    const contentId = nextId++;
    const pageId = nextId++;
    pageObjIds.push(pageId);

    const ops: string[] = ["BT", "/F1 10 Tf", "40 790 Td", "15 TL"];
    for (let li = 0; li < pages[p].length; li++) {
      const txt = escapePdfText(pages[p][li]);
      ops.push(li === 0 ? `(${txt}) Tj` : `T* (${txt}) Tj`);
    }
    ops.push(`0 -20 Td (Page ${p + 1} of ${pages.length}) Tj`, "ET");
    const stream = ops.join("\n");

    objects[contentId] = `${contentId} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`;
    objects[pageId] = `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`;
  }

  objects[1] = "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
  objects[2] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageObjIds.length} >>\nendobj\n`;
  objects[3] = "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n";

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
