export const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function getReportFilename(reportType: string, ext: "pdf" | "csv" | "sql"): string {
  const slug = (reportType || "report")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const datePart = new Date().toISOString().slice(0, 10);
  return `${slug || "report"}_${datePart}.${ext}`;
}

export function parseEmailList(raw: string): string[] {
  return raw
    .split(/[\s,;]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}
