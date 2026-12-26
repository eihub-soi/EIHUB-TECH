import { createWorker } from "tesseract.js";
import * as pdfjsLib from "pdfjs-dist";
import {
  PipelineCoverage,
  PipelineLineItem,
  PipelineResult,
  runInvoicePipeline,
  SpatialLine,
  SpatialPage,
  SpatialWord,
  synthesizeSpatialPagesFromText,
} from "./invoicePipeline";

pdfjsLib.GlobalWorkerOptions.workerSrc = "/ocr/pdf.worker.min.mjs";

export const MAX_OCR_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_OCR_PDF_PAGES = 10;
export const ALLOWED_OCR_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/tiff",
  "image/x-tiff",
  "application/pdf",
]);

export type ExtractionStatus =
  | "not_completed"
  | "failed"
  | "completed_no_items"
  | "completed";

export type OcrProgressCallback = (info: {
  stage: string;
  percent: number;
  page?: number;
  totalPages?: number;
}) => void;

export { runInvoicePipeline };
export type ExtractionCoverage = PipelineCoverage;
export type ParsedLineItem = PipelineLineItem;
export type ParsedPurchaseOcrResult = PipelineResult;

export function verifyImageMagicBytes(bytes: Uint8Array, mime: string): boolean {
  if (mime === "image/png") {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (mime === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mime === "image/webp") {
    if (bytes.length < 12) return false;
    return (
      String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === "RIFF" &&
      String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === "WEBP"
    );
  }
  if (mime === "image/tiff" || mime === "image/x-tiff") {
    if (bytes.length < 4) return false;
    const isLittleEndian = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
    const isBigEndian = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
    return isLittleEndian || isBigEndian;
  }
  if (mime === "application/pdf") {
    return bytes.length >= 5 && String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]) === "%PDF-";
  }
  return false;
}

export function parsePurchaseBillText(
  rawText: string,
  confidence: number,
  pageInfo?: { totalPages?: number; failedPages?: number[]; pageTexts?: string[] },
): ParsedPurchaseOcrResult {
  const pages = synthesizeSpatialPagesFromText(rawText, confidence, pageInfo?.pageTexts);
  if (pageInfo?.failedPages) {
    for (const fp of pageInfo.failedPages) {
      const target = pages.find((p) => p.pageNumber === fp);
      if (target) target.failed = true;
    }
  }
  return runInvoicePipeline(pages);
}

function enhanceCanvasForOcr(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext("2d");
  if (!ctx || canvas.width === 0 || canvas.height === 0) return;
  const w = canvas.width;
  const h = canvas.height;
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  const grayBuf = new Float32Array(w * h);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    grayBuf[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  }

  // Measure coarse illumination grid (12x12) to normalize shadows/uneven lighting only when present
  const gx = 12;
  const gy = 12;
  const cellW = Math.max(1, Math.floor(w / gx));
  const cellH = Math.max(1, Math.floor(h / gy));
  const bgGrid = new Float32Array(gx * gy);
  let minBg = 255;
  let maxBg = 0;
  for (let cy = 0; cy < gy; cy++) {
    for (let cx = 0; cx < gx; cx++) {
      const x0 = cx * cellW;
      const y0 = cy * cellH;
      const x1 = cx === gx - 1 ? w : x0 + cellW;
      const y1 = cy === gy - 1 ? h : y0 + cellH;
      const samples: number[] = [];
      const stepX = Math.max(1, Math.floor((x1 - x0) / 8));
      const stepY = Math.max(1, Math.floor((y1 - y0) / 8));
      for (let y = y0; y < y1; y += stepY) {
        const rowOff = y * w;
        for (let x = x0; x < x1; x += stepX) {
          samples.push(grayBuf[rowOff + x]);
        }
      }
      samples.sort((a, b) => a - b);
      const bg = samples.length > 0 ? samples[Math.floor(samples.length * 0.85)] : 240;
      bgGrid[cy * gx + cx] = Math.max(40, bg);
      if (bg < minBg) minBg = bg;
      if (bg > maxBg) maxBg = bg;
    }
  }

  const hasUnevenLighting = maxBg - minBg > 38;
  const contrast = 1.22;
  const intercept = 128 * (1 - contrast);

  for (let y = 0; y < h; y++) {
    const fy = Math.min(gy - 1.001, (y / Math.max(1, h - 1)) * (gy - 1));
    const iy = Math.floor(fy);
    const ty = fy - iy;
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      let g = grayBuf[rowOff + x];
      if (hasUnevenLighting) {
        const fx = Math.min(gx - 1.001, (x / Math.max(1, w - 1)) * (gx - 1));
        const ix = Math.floor(fx);
        const tx = fx - ix;
        const b00 = bgGrid[iy * gx + ix];
        const b10 = bgGrid[iy * gx + ix + 1];
        const b01 = bgGrid[(iy + 1) * gx + ix];
        const b11 = bgGrid[(iy + 1) * gx + ix + 1];
        const localBg =
          b00 * (1 - tx) * (1 - ty) +
          b10 * tx * (1 - ty) +
          b01 * (1 - tx) * ty +
          b11 * tx * ty;
        g = Math.min(255, g * (240 / Math.max(45, localBg)));
      }
      const adj = Math.max(0, Math.min(255, g * contrast + intercept));
      const idx = (rowOff + x) * 4;
      d[idx] = adj;
      d[idx + 1] = adj;
      d[idx + 2] = adj;
    }
  }
  ctx.putImageData(imgData, 0, 0);
}

function deskewCanvasIfNeeded(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const ctx = canvas.getContext("2d");
  if (!ctx || canvas.width < 120 || canvas.height < 120) return canvas;
  const scale = Math.min(1, 420 / canvas.width);
  const sw = Math.max(60, Math.round(canvas.width * scale));
  const sh = Math.max(60, Math.round(canvas.height * scale));
  const probe = document.createElement("canvas");
  probe.width = sw;
  probe.height = sh;
  const pCtx = probe.getContext("2d");
  if (!pCtx) return canvas;
  pCtx.drawImage(canvas, 0, 0, sw, sh);
  const pd = pCtx.getImageData(0, 0, sw, sh).data;
  const dark = new Uint8Array(sw * sh);
  for (let i = 0, p = 0; i < pd.length; i += 4, p++) {
    const g = 0.299 * pd[i] + 0.587 * pd[i + 1] + 0.114 * pd[i + 2];
    dark[p] = g < 165 ? 1 : 0;
  }
  probe.width = 0;
  probe.height = 0;

  const scoreAngle = (deg: number): number => {
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const cx = sw / 2;
    const cy = sh / 2;
    const rowCounts = new Float64Array(sh);
    for (let y = 0; y < sh; y += 2) {
      const dy = y - cy;
      for (let x = 0; x < sw; x += 2) {
        if (!dark[y * sw + x]) continue;
        const ry = Math.round((x - cx) * sin + dy * cos + cy);
        if (ry >= 0 && ry < sh) rowCounts[ry]++;
      }
    }
    let sumSq = 0;
    for (let r = 0; r < sh; r++) sumSq += rowCounts[r] * rowCounts[r];
    return sumSq;
  };

  const zeroScore = scoreAngle(0);
  if (zeroScore <= 0) return canvas;
  let bestDeg = 0;
  let bestScore = zeroScore;
  for (const deg of [-3.0, -2.0, -1.0, 1.0, 2.0, 3.0]) {
    const s = scoreAngle(deg);
    if (s > bestScore) {
      bestScore = s;
      bestDeg = deg;
    }
  }
  // Only rotate when skew correction clearly sharpens horizontal text lines (>= 8% improvement)
  if (bestDeg === 0 || bestScore < zeroScore * 1.08) return canvas;

  const dst = document.createElement("canvas");
  dst.width = canvas.width;
  dst.height = canvas.height;
  const dCtx = dst.getContext("2d");
  if (!dCtx) return canvas;
  dCtx.fillStyle = "#ffffff";
  dCtx.fillRect(0, 0, dst.width, dst.height);
  dCtx.translate(dst.width / 2, dst.height / 2);
  dCtx.rotate((bestDeg * Math.PI) / 180);
  dCtx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return dst;
}

export interface TiffPageSummary {
  pageNumber: number;
  width: number;
  height: number;
  compression: number;
  bitsPerSample: number[];
  samplesPerPixel: number;
  photometric: number;
  orientation: number;
  supported: boolean;
  unsupportedReason?: string;
}

export interface TiffInspectionResult {
  littleEndian: boolean;
  pageCount: number;
  pages: TiffPageSummary[];
}

function readTiffVal(view: DataView, offset: number, type: number, le: boolean): number {
  if (type === 3) return view.getUint16(offset, le);
  if (type === 4) return view.getUint32(offset, le);
  if (type === 1) return view.getUint8(offset);
  return view.getUint32(offset, le);
}

function readTiffArray(view: DataView, entryOffset: number, type: number, count: number, le: boolean): number[] {
  const unitSize = type === 3 ? 2 : type === 4 ? 4 : 1;
  const totalBytes = count * unitSize;
  const valOffset = totalBytes <= 4 ? entryOffset + 8 : view.getUint32(entryOffset + 8, le);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const pos = valOffset + i * unitSize;
    if (pos + unitSize > view.byteLength) break;
    out.push(readTiffVal(view, pos, type, le));
  }
  return out;
}

function decompressPackBits(input: Uint8Array, expectedLen: number): Uint8Array {
  const out = new Uint8Array(expectedLen);
  let inPos = 0;
  let outPos = 0;
  while (inPos < input.length && outPos < expectedLen) {
    const n = (input[inPos++] << 24) >> 24; // signed int8
    if (n >= 0 && n <= 127) {
      const count = Math.min(n + 1, input.length - inPos, expectedLen - outPos);
      out.set(input.subarray(inPos, inPos + count), outPos);
      inPos += count;
      outPos += count;
    } else if (n >= -127 && n <= -1) {
      if (inPos >= input.length) break;
      const val = input[inPos++];
      const count = Math.min(1 - n, expectedLen - outPos);
      out.fill(val, outPos, outPos + count);
      outPos += count;
    }
  }
  return out;
}

async function decompressDeflate(input: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("Deflate TIFF compression requires DecompressionStream support.");
  }
  const ds = new DecompressionStream("deflate");
  const writer = ds.writable.getWriter();
  await writer.write(input as unknown as BufferSource);
  await writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

export function inspectTiffStructure(bytes: Uint8Array): TiffInspectionResult {
  if (bytes.length < 8) {
    throw new Error("Invalid or truncated TIFF file.");
  }
  const le = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
  const be = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
  if (!le && !be) {
    throw new Error("Invalid TIFF header.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let ifdOffset = view.getUint32(4, le);
  const pages: TiffPageSummary[] = [];
  const seenOffsets = new Set<number>();

  while (ifdOffset !== 0 && ifdOffset + 2 <= bytes.length && !seenOffsets.has(ifdOffset) && pages.length < MAX_OCR_PDF_PAGES) {
    seenOffsets.add(ifdOffset);
    const numEntries = view.getUint16(ifdOffset, le);
    let width = 0;
    let height = 0;
    let compression = 1;
    let photometric = 1;
    let orientation = 1;
    let samplesPerPixel = 1;
    let bitsPerSample = [1];
    let planarConfig = 1;

    for (let i = 0; i < numEntries; i++) {
      const entryOff = ifdOffset + 2 + i * 12;
      if (entryOff + 12 > bytes.length) break;
      const tag = view.getUint16(entryOff, le);
      const type = view.getUint16(entryOff + 2, le);
      const count = view.getUint32(entryOff + 4, le);
      const vals = readTiffArray(view, entryOff, type, count, le);
      if (tag === 256 && vals[0]) width = vals[0];
      else if (tag === 257 && vals[0]) height = vals[0];
      else if (tag === 258 && vals.length > 0) bitsPerSample = vals;
      else if (tag === 259 && vals[0]) compression = vals[0];
      else if (tag === 262 && vals.length > 0) photometric = vals[0];
      else if (tag === 274 && vals[0]) orientation = vals[0];
      else if (tag === 277 && vals[0]) samplesPerPixel = vals[0];
      else if (tag === 284 && vals[0]) planarConfig = vals[0];
    }

    const compSupported = compression === 1 || compression === 32773 || compression === 8 || compression === 32946;
    const bps0 = bitsPerSample[0] || 8;
    const depthSupported =
      (photometric === 0 || photometric === 1) ? (bps0 === 1 || bps0 === 4 || bps0 === 8) :
      photometric === 3 ? bps0 === 8 :
      photometric === 2 ? (bps0 === 8 && (samplesPerPixel === 3 || samplesPerPixel === 4) && planarConfig === 1) :
      false;

    let unsupportedReason: string | undefined;
    if (!compSupported) unsupportedReason = `Unsupported TIFF compression (${compression})`;
    else if (!depthSupported) unsupportedReason = `Unsupported TIFF color/bit format (photometric=${photometric}, bps=${bitsPerSample.join("/")}, spp=${samplesPerPixel})`;
    else if (width <= 0 || height <= 0) unsupportedReason = "Missing TIFF dimensions";

    pages.push({
      pageNumber: pages.length + 1,
      width,
      height,
      compression,
      bitsPerSample,
      samplesPerPixel,
      photometric,
      orientation,
      supported: !unsupportedReason,
      unsupportedReason,
    });

    const nextOffPos = ifdOffset + 2 + numEntries * 12;
    ifdOffset = nextOffPos + 4 <= bytes.length ? view.getUint32(nextOffPos, le) : 0;
  }

  return { littleEndian: le, pageCount: pages.length, pages };
}

export async function decodeTiffToCanvases(
  bytes: Uint8Array,
): Promise<{ canvases: HTMLCanvasElement[]; inspection: TiffInspectionResult }> {
  const inspection = inspectTiffStructure(bytes);
  const le = inspection.littleEndian;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const canvases: HTMLCanvasElement[] = [];

  let ifdOffset = view.getUint32(4, le);
  let pageIdx = 0;
  const seenOffsets = new Set<number>();

  while (ifdOffset !== 0 && ifdOffset + 2 <= bytes.length && !seenOffsets.has(ifdOffset) && pageIdx < MAX_OCR_PDF_PAGES) {
    seenOffsets.add(ifdOffset);
    const summary = inspection.pages[pageIdx];
    const numEntries = view.getUint16(ifdOffset, le);
    let stripOffsets: number[] = [];
    let stripByteCounts: number[] = [];
    let rowsPerStrip = summary?.height || 0;
    let colorMap: number[] = [];

    for (let i = 0; i < numEntries; i++) {
      const entryOff = ifdOffset + 2 + i * 12;
      if (entryOff + 12 > bytes.length) break;
      const tag = view.getUint16(entryOff, le);
      const type = view.getUint16(entryOff + 2, le);
      const count = view.getUint32(entryOff + 4, le);
      if (tag === 273) stripOffsets = readTiffArray(view, entryOff, type, count, le);
      else if (tag === 278) {
        const v = readTiffArray(view, entryOff, type, count, le);
        if (v[0]) rowsPerStrip = v[0];
      } else if (tag === 279) stripByteCounts = readTiffArray(view, entryOff, type, count, le);
      else if (tag === 320) colorMap = readTiffArray(view, entryOff, type, count, le);
    }

    if (summary && summary.supported && stripOffsets.length > 0) {
      const { width: w, height: h, compression, bitsPerSample, samplesPerPixel, photometric, orientation } = summary;
      const bps = bitsPerSample[0] || 8;
      const rowBytes = Math.ceil((w * samplesPerPixel * bps) / 8);
      const rgba = new Uint8ClampedArray(w * h * 4);
      let yOut = 0;

      for (let s = 0; s < stripOffsets.length && yOut < h; s++) {
        const off = stripOffsets[s];
        const stripRows = Math.min(rowsPerStrip, h - yOut);
        const expectedBytes = stripRows * rowBytes;
        const rawLen = stripByteCounts[s] || expectedBytes;
        if (off + rawLen > bytes.length) break;
        const rawStrip = bytes.subarray(off, off + rawLen);
        let stripBytes: Uint8Array;
        if (compression === 1) stripBytes = rawStrip;
        else if (compression === 32773) stripBytes = decompressPackBits(rawStrip, expectedBytes);
        else stripBytes = await decompressDeflate(rawStrip);

        for (let r = 0; r < stripRows && yOut < h; r++, yOut++) {
          const srcRow = r * rowBytes;
          for (let x = 0; x < w; x++) {
            const dstIdx = (yOut * w + x) * 4;
            if ((photometric === 0 || photometric === 1) && bps === 1) {
              const byteVal = stripBytes[srcRow + (x >> 3)] ?? 0;
              const bit = (byteVal >> (7 - (x & 7))) & 1;
              const lum = photometric === 0 ? (bit ? 0 : 255) : (bit ? 255 : 0);
              rgba[dstIdx] = lum; rgba[dstIdx + 1] = lum; rgba[dstIdx + 2] = lum; rgba[dstIdx + 3] = 255;
            } else if ((photometric === 0 || photometric === 1) && bps === 4) {
              const byteVal = stripBytes[srcRow + (x >> 1)] ?? 0;
              const nib = x & 1 ? byteVal & 0x0f : (byteVal >> 4) & 0x0f;
              const lum = photometric === 0 ? 255 - nib * 17 : nib * 17;
              rgba[dstIdx] = lum; rgba[dstIdx + 1] = lum; rgba[dstIdx + 2] = lum; rgba[dstIdx + 3] = 255;
            } else if ((photometric === 0 || photometric === 1) && bps === 8) {
              const val = stripBytes[srcRow + x] ?? 255;
              const lum = photometric === 0 ? 255 - val : val;
              rgba[dstIdx] = lum; rgba[dstIdx + 1] = lum; rgba[dstIdx + 2] = lum; rgba[dstIdx + 3] = 255;
            } else if (photometric === 3 && bps === 8) {
              const idx = stripBytes[srcRow + x] ?? 0;
              const n = 256;
              rgba[dstIdx] = (colorMap[idx] ?? 0) >> 8;
              rgba[dstIdx + 1] = (colorMap[n + idx] ?? 0) >> 8;
              rgba[dstIdx + 2] = (colorMap[2 * n + idx] ?? 0) >> 8;
              rgba[dstIdx + 3] = 255;
            } else if (photometric === 2 && bps === 8) {
              const pIdx = srcRow + x * samplesPerPixel;
              rgba[dstIdx] = stripBytes[pIdx] ?? 0;
              rgba[dstIdx + 1] = stripBytes[pIdx + 1] ?? 0;
              rgba[dstIdx + 2] = stripBytes[pIdx + 2] ?? 0;
              rgba[dstIdx + 3] = samplesPerPixel === 4 ? (stripBytes[pIdx + 3] ?? 255) : 255;
            }
          }
        }
      }

      let pageCanvas = document.createElement("canvas");
      pageCanvas.width = w;
      pageCanvas.height = h;
      const pCtx = pageCanvas.getContext("2d");
      if (pCtx) {
        pCtx.putImageData(new ImageData(rgba, w, h), 0, 0);
        if (orientation === 3) {
          const rot = rotateCanvas(pageCanvas, 180);
          pageCanvas.width = 0; pageCanvas.height = 0;
          pageCanvas = rot;
        } else if (orientation === 6) {
          const rot = rotateCanvas(pageCanvas, 90);
          pageCanvas.width = 0; pageCanvas.height = 0;
          pageCanvas = rot;
        } else if (orientation === 8) {
          const rot = rotateCanvas(pageCanvas, 270);
          pageCanvas.width = 0; pageCanvas.height = 0;
          pageCanvas = rot;
        }
        canvases.push(pageCanvas);
      }
    }

    const nextOffPos = ifdOffset + 2 + numEntries * 12;
    ifdOffset = nextOffPos + 4 <= bytes.length ? view.getUint32(nextOffPos, le) : 0;
    pageIdx++;
  }

  return { canvases, inspection };
}

function rotateCanvas(src: HTMLCanvasElement, degrees: 90 | 180 | 270): HTMLCanvasElement {
  const dst = document.createElement("canvas");
  if (degrees === 90 || degrees === 270) {
    dst.width = src.height;
    dst.height = src.width;
  } else {
    dst.width = src.width;
    dst.height = src.height;
  }
  const ctx = dst.getContext("2d");
  if (!ctx) return dst;
  ctx.translate(dst.width / 2, dst.height / 2);
  ctx.rotate((degrees * Math.PI) / 180);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return dst;
}

async function fileToCanvas(
  file: File,
  rawCanvasOut?: { current: HTMLCanvasElement | null },
): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = bitmap.width < 1200 ? Math.min(2, 1600 / Math.max(1, bitmap.width)) : 1;
    let canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable.");
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const deskewed = deskewCanvasIfNeeded(canvas);
    if (deskewed !== canvas) {
      canvas.width = 0;
      canvas.height = 0;
      canvas = deskewed;
    }
    if (rawCanvasOut) {
      const rawCopy = document.createElement("canvas");
      rawCopy.width = canvas.width;
      rawCopy.height = canvas.height;
      rawCopy.getContext("2d")?.drawImage(canvas, 0, 0);
      rawCanvasOut.current = rawCopy;
    }
    enhanceCanvasForOcr(canvas);
    return canvas;
  } finally {
    bitmap.close();
  }
}

function multiplyPdfMatrix(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

async function extractNativePdfSpatialPage(
  page: pdfjsLib.PDFPageProxy,
  pageNumber: number,
): Promise<{ spatialPage: SpatialPage; charCount: number }> {
  const viewport = page.getViewport({ scale: 1.0 });
  const textContent = await page.getTextContent();
  const items = (textContent.items || []) as Array<{
    str?: string;
    transform?: number[];
    width?: number;
    height?: number;
    hasEOL?: boolean;
  }>;

  const rowBuckets: Array<{ y: number; h: number; closed?: boolean; words: SpatialWord[] }> = [];
  let charCount = 0;

  for (const item of items) {
    const rawStr = String(item.str || "");
    const str = rawStr.trim();
    if (!str || !Array.isArray(item.transform) || item.transform.length < 6) {
      if (item.hasEOL && rowBuckets.length > 0) {
        rowBuckets[rowBuckets.length - 1].closed = true;
      }
      continue;
    }
    charCount += str.replace(/\s+/g, "").length;

    // Use Mozilla PDF.js 2D affine transform (viewport.transform x item.transform) for consistent
    // top-down viewport coordinates across rotated pages and non-zero CropBoxes.
    const tx = multiplyPdfMatrix(viewport.transform, item.transform);
    const x0 = Number(tx[4] || 0);
    const yBaseline = Number(tx[5] || 0);
    const h = Math.max(6, Number(item.height || Math.hypot(tx[2], tx[3]) || 10));
    const y0 = Math.max(0, yBaseline - h);
    const w = Math.max(4, Number(item.width || str.length * (h * 0.5)));

    const word: SpatialWord = {
      text: str,
      x0,
      y0,
      x1: x0 + w,
      y1: y0 + h,
      confidence: 98,
    };

    const yTol = Math.max(3, Math.min(8, h * 0.45));
    let target = rowBuckets.find((r) => !r.closed && Math.abs(r.y - y0) <= yTol);
    if (!target) {
      target = { y: y0, h, words: [] };
      rowBuckets.push(target);
    }
    target.words.push(word);
    if (item.hasEOL) {
      target.closed = true;
    }
  }

  rowBuckets.sort((a, b) => a.y - b.y);
  const lines: SpatialLine[] = rowBuckets.map((bucket, idx) => {
    const sorted = bucket.words.sort((a, b) => a.x0 - b.x0);
    // Merge adjacent glyph/sub-word fragments (gap <= 1.5pt) so split tokens like "375"+".00" stay intact
    const mergedWords: SpatialWord[] = [];
    for (const w of sorted) {
      const prev = mergedWords[mergedWords.length - 1];
      if (prev && w.x0 - prev.x1 <= 1.5 && Math.abs(w.y0 - prev.y0) <= 4) {
        prev.text = `${prev.text}${w.text}`;
        prev.x1 = Math.max(prev.x1, w.x1);
        prev.y0 = Math.min(prev.y0, w.y0);
        prev.y1 = Math.max(prev.y1, w.y1);
      } else {
        mergedWords.push({ ...w });
      }
    }

    let lineText = "";
    for (let i = 0; i < mergedWords.length; i++) {
      if (i > 0) {
        const gap = mergedWords[i].x0 - mergedWords[i - 1].x1;
        lineText += gap > 8 ? "  " : " ";
      }
      lineText += mergedWords[i].text;
    }

    const x0 = Math.min(...mergedWords.map((w) => w.x0));
    const y0 = Math.min(...mergedWords.map((w) => w.y0));
    const x1 = Math.max(...mergedWords.map((w) => w.x1));
    const y1 = Math.max(...mergedWords.map((w) => w.y1));
    return {
      page: pageNumber,
      rowIndex: idx + 1,
      text: lineText,
      words: mergedWords,
      bbox: { x0, y0, x1, y1, pageWidth: viewport.width, pageHeight: viewport.height },
    };
  });

  return {
    spatialPage: {
      pageNumber,
      width: viewport.width,
      height: viewport.height,
      confidence: 98,
      lines,
    },
    charCount,
  };
}

function tesseractResultToSpatialPage(
  resData: any,
  pageNumber: number,
  width: number,
  height: number,
): SpatialPage {
  const confidence = Number(resData?.confidence || 0);
  const allWords: SpatialWord[] = [];
  if (Array.isArray(resData?.blocks)) {
    for (const blk of resData.blocks) {
      for (const para of blk?.paragraphs || []) {
        for (const ln of para?.lines || []) {
          for (const w of ln?.words || []) {
            const text = String(w?.text || "").trim();
            if (!text) continue;
            allWords.push({
              text,
              x0: Number(w?.bbox?.x0 || 0),
              y0: Number(w?.bbox?.y0 || 0),
              x1: Number(w?.bbox?.x1 || 0),
              y1: Number(w?.bbox?.y1 || 0),
              confidence: Number(w?.confidence ?? confidence),
            });
          }
        }
      }
    }
  }

  if (allWords.length > 0) {
    const heights = allWords
      .map((w) => Math.max(1, w.y1 - w.y0))
      .sort((a, b) => a - b);
    const medianH = heights[Math.floor(heights.length / 2)] || 16;
    const yTol = Math.max(8, medianH * 0.55);

    const sortedByY = [...allWords].sort((a, b) => {
      const ya = (a.y0 + a.y1) / 2;
      const yb = (b.y0 + b.y1) / 2;
      return ya - yb || a.x0 - b.x0;
    });

    const rowBuckets: Array<{ yCenter: number; words: SpatialWord[] }> = [];
    for (const w of sortedByY) {
      const cy = (w.y0 + w.y1) / 2;
      let target: { yCenter: number; words: SpatialWord[] } | null = null;
      let bestDist = Infinity;
      for (let i = Math.max(0, rowBuckets.length - 6); i < rowBuckets.length; i++) {
        const bucket = rowBuckets[i];
        const dist = Math.abs(bucket.yCenter - cy);
        if (dist <= yTol && dist < bestDist) {
          // Never merge vertically stacked words in the same horizontal column onto one line
          const overlapsX =
            dist > 4 &&
            bucket.words.some((ex) => ex.x0 < w.x1 - 2 && w.x0 < ex.x1 - 2);
          if (!overlapsX) {
            bestDist = dist;
            target = bucket;
          }
        }
      }
      if (!target) {
        rowBuckets.push({ yCenter: cy, words: [w] });
      } else {
        target.words.push(w);
        target.yCenter =
          target.words.reduce((acc, item) => acc + (item.y0 + item.y1) / 2, 0) /
          target.words.length;
      }
    }

    const lines: SpatialLine[] = rowBuckets.map((bucket, idx) => {
      const words = bucket.words.sort((a, b) => a.x0 - b.x0);
      let lineText = "";
      for (let i = 0; i < words.length; i++) {
        if (i > 0) {
          const gap = words[i].x0 - words[i - 1].x1;
          lineText += gap > 10 ? "  " : " ";
        }
        lineText += words[i].text;
      }
      return {
        page: pageNumber,
        rowIndex: idx + 1,
        text: lineText.trim(),
        words,
        bbox: {
          x0: Math.min(...words.map((w) => w.x0)),
          y0: Math.min(...words.map((w) => w.y0)),
          x1: Math.max(...words.map((w) => w.x1)),
          y1: Math.max(...words.map((w) => w.y1)),
          pageWidth: width,
          pageHeight: height,
        },
      };
    });

    return { pageNumber, width, height, confidence, lines };
  }

  const synth = synthesizeSpatialPagesFromText(String(resData?.text || ""), confidence);
  return { ...synth[0], pageNumber, width, height };
}

function findPostCurrencyX(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number | null {
  const rx0 = Math.max(0, Math.floor(x0) - 2);
  const ry0 = Math.max(0, Math.floor(y0) - 2);
  const rw = Math.max(1, Math.min(ctx.canvas.width - rx0, Math.ceil(x1) - rx0 + 2));
  const rh = Math.max(1, Math.min(ctx.canvas.height - ry0, Math.ceil(y1) - ry0 + 2));
  if (rw < 14 || rh < 6) return null;

  const data = ctx.getImageData(rx0, ry0, rw, rh).data;
  const isDarkCol = (cx: number): boolean => {
    for (let y = 0; y < rh; y++) {
      const idx = (y * rw + cx) * 4;
      if (data[idx] < 175) return true;
    }
    return false;
  };

  let x = 0;
  while (x < rw && !isDarkCol(x)) x++;
  if (x >= rw) return null;

  const glyphStart = x;
  while (x < rw && isDarkCol(x)) x++;
  const glyphWidth = x - glyphStart;
  // Currency glyph width is typically 0.3..1.25x line height
  if (glyphWidth < 3 || glyphWidth > Math.max(20, rh * 1.25)) return null;

  const gapStart = x;
  while (x < rw && !isDarkCol(x)) x++;
  const gapWidth = x - gapStart;
  if (gapWidth < 2 || x >= rw) return null;

  return rx0 + x;
}

function applyOtsuToGrayCanvas(crop: HTMLCanvasElement): void {
  const cctx = crop.getContext("2d");
  if (!cctx || crop.width === 0 || crop.height === 0) return;
  const img = cctx.getImageData(0, 0, crop.width, crop.height);
  const d = img.data;
  const hist = new Int32Array(256);
  const n = crop.width * crop.height;
  for (let i = 0; i < d.length; i += 4) {
    const g = Math.max(0, Math.min(255, Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2])));
    hist[g]++;
  }
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 140;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = n - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      threshold = t;
    }
  }
  for (let i = 0; i < d.length; i += 4) {
    const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const v = g < threshold ? 0 : 255;
    d[i] = v; d[i + 1] = v; d[i + 2] = v;
  }
  cctx.putImageData(img, 0, 0);
}

async function recognizeNumericCrop(
  srcCanvas: HTMLCanvasElement,
  ocrWorker: Awaited<ReturnType<typeof createWorker>>,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  forceBothPasses = false,
): Promise<{ text: string; confidence: number; disagreed?: boolean; alt?: { text: string; confidence: number } } | null> {
  const sx = Math.max(0, Math.floor(x0) - 2);
  const sy = Math.max(0, Math.floor(y0) - 4);
  const sw = Math.max(1, Math.min(srcCanvas.width - sx, Math.ceil(x1) - sx + 6));
  const sh = Math.max(1, Math.min(srcCanvas.height - sy, Math.ceil(y1) - sy + 8));
  if (sw < 6 || sh < 6) return null;

  const scale = 3;
  const pad = 14;
  const crop = document.createElement("canvas");
  crop.width = sw * scale + pad * 2;
  crop.height = sh * scale + pad * 2;
  try {
    const cctx = crop.getContext("2d");
    if (!cctx) return null;
    cctx.fillStyle = "#ffffff";
    cctx.fillRect(0, 0, crop.width, crop.height);
    cctx.drawImage(srcCanvas, sx, sy, sw, sh, pad, pad, sw * scale, sh * scale);

    // Pass 1: 3x upscaled grayscale
    const res1 = await ocrWorker.recognize(crop);
    const raw1 = String(res1?.data?.text || "").trim().replace(/\s+/g, "");
    const m1 = raw1.match(/^(\d+(?:,\d{3})*(?:\.\d{1,2})?)$/);
    const conf1 = Number(res1?.data?.confidence || 0);
    const isCleanDecimal1 = Boolean(m1 && /\.\d{2}$/.test(m1[1]));
    if (!forceBothPasses && isCleanDecimal1 && conf1 >= 82 && m1) {
      return { text: m1[1], confidence: conf1, disagreed: false };
    }

    // Pass 2: Otsu binarization on 3x crop (only when Pass 1 is missing decimal or low confidence)
    applyOtsuToGrayCanvas(crop);
    const res2 = await ocrWorker.recognize(crop);
    const raw2 = String(res2?.data?.text || "").trim().replace(/\s+/g, "");
    const m2 = raw2.match(/^(\d+(?:,\d{3})*(?:\.\d{1,2})?)$/);
    const conf2 = Number(res2?.data?.confidence || 0);
    const isCleanDecimal2 = Boolean(m2 && /\.\d{2}$/.test(m2[1]));

    if (m1 && m2) {
      if (m1[1] === m2[1]) {
        return { text: m1[1], confidence: Math.max(conf1, conf2, 90), disagreed: false };
      }
      if (isCleanDecimal2 && !isCleanDecimal1) {
        return { text: m2[1], confidence: conf2, disagreed: false, alt: { text: m1[1], confidence: conf1 } };
      }
      if (isCleanDecimal1 && !isCleanDecimal2) {
        return { text: m1[1], confidence: conf1, disagreed: false, alt: { text: m2[1], confidence: conf2 } };
      }
      return conf2 > conf1
        ? { text: m2[1], confidence: conf2, disagreed: true, alt: { text: m1[1], confidence: conf1 } }
        : { text: m1[1], confidence: conf1, disagreed: true, alt: { text: m2[1], confidence: conf2 } };
    }
    if (m2) return { text: m2[1], confidence: conf2, disagreed: false };
    if (m1) return { text: m1[1], confidence: conf1, disagreed: false };
    return null;
  } finally {
    crop.width = 0;
    crop.height = 0;
  }
}

async function refinePriceColumnsWithTargetedCrops(
  canvas: HTMLCanvasElement,
  page: SpatialPage,
  ocrWorker: Awaited<ReturnType<typeof createWorker>>,
  signal?: AbortSignal,
  rawCanvas?: HTMLCanvasElement | null,
): Promise<void> {
  const ctx = canvas.getContext("2d");
  if (!ctx || page.lines.length < 2) return;

  // Locate Qty, Rate and Amount column boundaries from TABLE_HEADER
  let qtyX: number | undefined;
  let rateX: number | undefined;
  let amountX: number | undefined;
  let headerY1 = 0;
  for (const ln of page.lines) {
    const joined = ln.text.toLowerCase();
    if (/(?:rate|price)/.test(joined) && /(?:amount|total)/.test(joined)) {
      for (const w of ln.words) {
        const t = w.text.toLowerCase().replace(/[^a-z0-9]/g, "");
        const cx = (w.x0 + w.x1) / 2;
        if (/^(?:qty|quantity)$/.test(t) && qtyX === undefined) qtyX = cx;
        else if (/^(?:rate|price|unitprice|priceunit)$/.test(t) && rateX === undefined) rateX = cx;
        else if (/^(?:amount|total|net|netamount)$/.test(t)) amountX = cx;
      }
      headerY1 = ln.bbox.y1;
      break;
    }
  }
  if (rateX === undefined || amountX === undefined || amountX - rateX < 40) {
    // Fallback when TABLE_HEADER is unreadable (e.g. white text on colored header bar):
    // infer Rate & Amount column centers from the rightmost 2 decimal/price tokens on item rows
    const rateXs: number[] = [];
    const amountXs: number[] = [];
    let firstRowY = Infinity;
    for (const ln of page.lines) {
      const lower = ln.text.toLowerCase().trim();
      if (/^(?:total\b|sub\s*total|grand\s*total|received|balance)/.test(lower)) break;
      const priceWords = ln.words.filter((w) => /\d+(?:,\d{3})*\.\d{2}$/.test(w.text.replace(/[₹$£€¥ZTf,]/g, "")) || /[₹$£€¥]\s*\d/.test(w.text));
      if (priceWords.length >= 2) {
        const sortedP = [...priceWords].sort((a, b) => a.x0 - b.x0);
        const rW = sortedP[sortedP.length - 2];
        const aW = sortedP[sortedP.length - 1];
        if (aW.x0 - rW.x0 >= 40) {
          rateXs.push((rW.x0 + rW.x1) / 2);
          amountXs.push((aW.x0 + aW.x1) / 2);
          if (ln.bbox.y0 < firstRowY) firstRowY = ln.bbox.y0;
        }
      }
    }
    if (rateXs.length >= 2 && amountXs.length >= 2) {
      rateXs.sort((a, b) => a - b);
      amountXs.sort((a, b) => a - b);
      rateX = rateXs[Math.floor(rateXs.length / 2)];
      amountX = amountXs[Math.floor(amountXs.length / 2)];
      // Allow rows immediately above firstRowY (e.g. Row 1 if it had a garbled price)
      headerY1 = Math.max(0, firstRowY - 80);
    }
  }
  if (rateX === undefined || amountX === undefined || amountX - rateX < 40) return;

  const colGapMid = (rateX + amountX) / 2;
  const rateLeftBound = rateX - (amountX - rateX) * 0.55;

  type CellRef = { line: SpatialLine; words: SpatialWord[]; digitsStartX: number | null; hasArtifact: boolean };
  const rateCells: CellRef[] = [];
  const amountCells: CellRef[] = [];

  for (const ln of page.lines) {
    if (ln.bbox.y0 <= headerY1) continue;
    const lower = ln.text.toLowerCase();
    if (/^(?:total\b|sub\s*total|grand\s*total|received|balance)/.test(lower.trim())) break;
    if (/^(?:invoice|date|time|bill\s*to|contact|phone|email|gstin|state)/i.test(lower.trim())) continue;

    const rWords = ln.words.filter((w) => w.x0 >= rateLeftBound && w.x0 < colGapMid);
    const aWords = ln.words.filter((w) => w.x0 >= colGapMid);

    if (rWords.length > 0) {
      const rx0 = Math.min(...rWords.map((w) => w.x0));
      const ry0 = Math.min(...rWords.map((w) => w.y0));
      const rx1 = Math.max(...rWords.map((w) => w.x1));
      const ry1 = Math.max(...rWords.map((w) => w.y1));
      const digitsStartX = findPostCurrencyX(ctx, rx0, ry0, rx1, ry1);
      const hasArtifact =
        rWords.some((w) => /[₹$£€¥ZTfg]/.test(w.text) || /^[A-Za-z]\d/.test(w.text)) ||
        rWords.length >= 2;
      rateCells.push({ line: ln, words: rWords, digitsStartX, hasArtifact });
    }
    if (aWords.length > 0) {
      const ax0 = Math.min(...aWords.map((w) => w.x0));
      const ay0 = Math.min(...aWords.map((w) => w.y0));
      const ax1 = Math.max(...aWords.map((w) => w.x1));
      const ay1 = Math.max(...aWords.map((w) => w.y1));
      const digitsStartX = findPostCurrencyX(ctx, ax0, ay0, ax1, ay1);
      const hasArtifact =
        aWords.some((w) => /[₹$£€¥ZTfg]/.test(w.text) || /^[A-Za-z]\d/.test(w.text)) ||
        aWords.length >= 2;
      amountCells.push({ line: ln, words: aWords, digitsStartX, hasArtifact });
    }
  }

  const rateCurrencyHits = rateCells.filter((c) => c.digitsStartX !== null || c.hasArtifact).length;
  const amountCurrencyHits = amountCells.filter((c) => c.digitsStartX !== null || c.hasArtifact).length;
  const hasAnyMathMismatch = [...rateCells, ...amountCells].some((cell) => {
    const nums = cell.line.text.replace(/[₹$£€¥,]/g, "").match(/\b\d+(?:\.\d{1,2})?\b/g)?.map(Number) || [];
    return nums.length >= 3 && nums[nums.length - 3] > 0 && Math.abs(nums[nums.length - 3] * nums[nums.length - 2] - nums[nums.length - 1]) > 1.5;
  });
  if (rateCurrencyHits < 2 && amountCurrencyHits < 2 && !hasAnyMathMismatch) return;

  await ocrWorker.setParameters({
    tessedit_pageseg_mode: "7" as any,
    tessedit_char_whitelist: "0123456789.,",
  });
  try {
    const processColumn = async (cells: CellRef[], active: boolean) => {
      const explicitCurrencyHits = cells.filter((c) => c.hasArtifact).length;
      const colMinX0 = Math.min(
        Infinity,
        ...cells.flatMap((c) => c.words.map((w) => w.x0)),
      );
      const colMaxX1 = Math.max(
        0,
        ...cells.flatMap((c) => c.words.map((w) => w.x1)),
      );

      for (const cell of cells) {
        if (signal?.aborted) throw new DOMException("OCR cancelled", "AbortError");
        // Check if this row has a math mismatch between Qty, Rate, and Amount
        const rowNums = cell.line.text
          .replace(/[₹$£€¥,]/g, "")
          .match(/\b\d+(?:\.\d{1,2})?\b/g)
          ?.map(Number) || [];
        const rowHasMathMismatch =
          rowNums.length >= 3 &&
          rowNums[rowNums.length - 3] > 0 &&
          Math.abs(rowNums[rowNums.length - 3] * rowNums[rowNums.length - 2] - rowNums[rowNums.length - 1]) > 1.5;
        if (!active && !rowHasMathMismatch) continue;

        // Never re-crop cells that already have a clean decimal price with no artifact, no currency-gap shift, and no row math mismatch
        const cellJoined = cell.words.map((w) => w.text).join(" ").trim();
        const hasCurrencyGapShift = explicitCurrencyHits >= 2 && cell.digitsStartX !== null && /^[237]\d{1,3}\.\d{2}$/.test(cellJoined);
        if (!cell.hasArtifact && !hasCurrencyGapShift && !rowHasMathMismatch && /^\d+(?:,\d{3})*\.\d{2}$/.test(cellJoined)) continue;

        const cellMinX = Math.min(...cell.words.map((w) => w.x0));
        const y0 = Math.min(...cell.words.map((w) => w.y0));
        const x1 = Math.max(colMaxX1, ...cell.words.map((w) => w.x1));
        const y1 = Math.max(...cell.words.map((w) => w.y1));
        let cropStartX = cell.digitsStartX ?? (cell.hasArtifact || rowHasMathMismatch ? cellMinX : null);
        if (rowHasMathMismatch && cells === amountCells) {
          const widerDigitsX = findPostCurrencyX(ctx, colGapMid, y0, x1, y1);
          cropStartX = widerDigitsX !== null ? widerDigitsX : Math.max(colGapMid, Math.min(cellMinX, colMinX0));
        }
        if (cropStartX === null) continue;
        const cropRes = await recognizeNumericCrop(canvas, ocrWorker, cropStartX, y0, x1, y1, rowHasMathMismatch);
        if (!cropRes) continue;
        let chosen = { text: cropRes.text, confidence: cropRes.confidence };
        if (rowHasMathMismatch && rowNums.length >= 3) {
          const q = rowNums[rowNums.length - 3];
          const r = rowNums[rowNums.length - 2];
          const a = rowNums[rowNums.length - 1];
          const isRateCol = cells === rateCells;
          const matchesRow = (valText: string) => {
            const num = Number(valText.replace(/,/g, ""));
            return isRateCol ? Math.abs(q * num - a) <= 0.05 : Math.abs(q * r - num) <= 0.05;
          };
          const primaryMatches = matchesRow(cropRes.text);
          const altMatches = cropRes.alt ? matchesRow(cropRes.alt.text) : false;
          if (!primaryMatches && altMatches && cropRes.alt) {
            chosen = cropRes.alt;
          } else if (!primaryMatches && rawCanvas) {
            const rawRes = await recognizeNumericCrop(rawCanvas, ocrWorker, cropStartX, y0 - 2, x1, y1 + 2, true);
            if (rawRes) {
              if (matchesRow(rawRes.text)) {
                chosen = { text: rawRes.text, confidence: rawRes.confidence };
              } else if (rawRes.alt && matchesRow(rawRes.alt.text)) {
                chosen = rawRes.alt;
              }
            }
          }
        }
        const newWord: SpatialWord = {
          text: chosen.text,
          x0: cropStartX,
          y0,
          x1,
          y1,
          confidence: chosen.confidence,
        };
        const removeSet = new Set(cell.words);
        // Also strip any isolated currency-artifact word immediately preceding cropStartX
        for (const w of cell.line.words) {
          if (
            !removeSet.has(w) &&
            w.x1 <= cropStartX + 6 &&
            cropStartX - w.x0 <= 70 &&
            /^[23ZTf£¥€₹]$/.test(w.text.trim())
          ) {
            removeSet.add(w);
          }
        }
        cell.line.words = [...cell.line.words.filter((w) => !removeSet.has(w)), newWord].sort(
          (a, b) => a.x0 - b.x0,
        );
        cell.line.text = cell.line.words.map((w) => w.text).join(" ").trim();
      }
    };

    await processColumn(rateCells, rateCurrencyHits >= 2);
    await processColumn(amountCells, amountCurrencyHits >= 2);

    // Refine Quantity word on any row that still has a math mismatch when qtyX is known,
    // and re-check Rate with both OCR passes if a small discrepancy (e.g. 8.20 vs 8.00) remains.
    if (qtyX !== undefined) {
      for (const cell of rateCells) {
        if (signal?.aborted) throw new DOMException("OCR cancelled", "AbortError");
        const ln = cell.line;
        const rowNums = ln.text.replace(/[₹$£€¥,]/g, "").match(/\b\d+(?:\.\d{1,2})?\b/g)?.map(Number) || [];
        const rowHasMathMismatch =
          rowNums.length >= 3 &&
          rowNums[rowNums.length - 3] > 0 &&
          Math.abs(rowNums[rowNums.length - 3] * rowNums[rowNums.length - 2] - rowNums[rowNums.length - 1]) > 0.05;
        if (!rowHasMathMismatch) continue;
        const qtyW = ln.words.find(
          (w) => Math.abs((w.x0 + w.x1) / 2 - qtyX!) <= 45 && /^\d+(?:\.\d+)?$/.test(w.text.trim()),
        );
        if (qtyW) {
          const cropRes = await recognizeNumericCrop(canvas, ocrWorker, Math.max(0, qtyW.x0 - 3), qtyW.y0, qtyW.x1, qtyW.y1, true);
          if (cropRes && /^\d+(?:\.\d+)?$/.test(cropRes.text) && Number(cropRes.text) > 0) {
            const r = rowNums[rowNums.length - 2];
            const a = rowNums[rowNums.length - 1];
            let chosen = { text: cropRes.text, confidence: cropRes.confidence };
            if (
              cropRes.alt &&
              /^\d+(?:\.\d+)?$/.test(cropRes.alt.text) &&
              Number(cropRes.alt.text) > 0 &&
              Math.abs(Number(cropRes.text) * r - a) > 0.05 &&
              Math.abs(Number(cropRes.alt.text) * r - a) <= 0.05
            ) {
              chosen = cropRes.alt;
            }
            // Only replace existing positive Qty if new Qty is positive and either matches Amount or fixes a non-digit/low-conf read
            const oldQty = Number(qtyW.text);
            const newQty = Number(chosen.text);
            if (newQty > 0 && (Math.abs(newQty * r - a) <= 0.05 || oldQty <= 0 || qtyW.confidence < 75)) {
              qtyW.text = chosen.text;
              qtyW.confidence = chosen.confidence;
              ln.text = ln.words.map((w) => w.text).join(" ").trim();
            }
          }
        }
        // Re-check Rate with both OCR passes against the updated Quantity and Amount
        const updatedNums = ln.text.replace(/[₹$£€¥,]/g, "").match(/\b\d+(?:\.\d{1,2})?\b/g)?.map(Number) || [];
        if (
          updatedNums.length >= 3 &&
          updatedNums[updatedNums.length - 3] > 0 &&
          Math.abs(updatedNums[updatedNums.length - 3] * updatedNums[updatedNums.length - 2] - updatedNums[updatedNums.length - 1]) > 0.05
        ) {
          const q = updatedNums[updatedNums.length - 3];
          const a = updatedNums[updatedNums.length - 1];
          const rx0 = Math.min(...cell.words.map((w) => w.x0));
          const ry0 = Math.min(...cell.words.map((w) => w.y0));
          const rx1 = Math.max(...cell.words.map((w) => w.x1));
          const ry1 = Math.max(...cell.words.map((w) => w.y1));
          const rateCrop = await recognizeNumericCrop(canvas, ocrWorker, cell.digitsStartX ?? rx0, ry0, rx1, ry1, true);
          if (rateCrop) {
            const candidates = [rateCrop, ...(rateCrop.alt ? [rateCrop.alt] : [])];
            const exact = candidates.find((c) => Math.abs(q * Number(c.text.replace(/,/g, "")) - a) <= 0.05);
            if (exact) {
              const targetW = ln.words.find((w) => w.x0 >= rateLeftBound && w.x0 < colGapMid);
              if (targetW) {
                targetW.text = exact.text;
                targetW.confidence = exact.confidence;
                ln.text = ln.words.map((w) => w.text).join(" ").trim();
              }
            }
          }
        }
      }
    }

    // Recover garbled 1-2 char serial-column tokens (e.g. '4' misread as 'n') using the serial column's X position
    const serialXs = page.lines
      .filter((ln) => ln.bbox.y0 > headerY1 && ln.words.length >= 2)
      .map((ln) => ln.words[0])
      .filter((w) => w.x0 < rateLeftBound * 0.25 && /^\d{1,3}$/.test(w.text.trim()))
      .map((w) => w.x0)
      .sort((a, b) => a - b);
    if (serialXs.length >= 2) {
      const medianSerialX = serialXs[Math.floor(serialXs.length / 2)];
      for (const ln of page.lines) {
        if (ln.bbox.y0 <= headerY1 || ln.words.length < 2) continue;
        const lower = ln.text.toLowerCase().trim();
        if (/^(?:total\b|sub\s*total|grand\s*total|received|balance)/.test(lower)) break;
        const w0 = ln.words[0];
        if (
          Math.abs(w0.x0 - medianSerialX) <= 22 &&
          !/^\d{1,3}$/.test(w0.text.trim()) &&
          w0.text.trim().length <= 2
        ) {
          const sCrop = await recognizeNumericCrop(rawCanvas ?? canvas, ocrWorker, w0.x0, w0.y0, w0.x1, w0.y1, true);
          if (sCrop && /^\d{1,3}$/.test(sCrop.text)) {
            w0.text = sCrop.text;
            w0.confidence = sCrop.confidence;
            ln.text = ln.words.map((w) => w.text).join(" ").trim();
          }
        }
      }
    }

    // Also refine Total / Grand Total currency-prefixed value and low-confidence Invoice No. value
    for (const ln of page.lines) {
      if (signal?.aborted) throw new DOMException("OCR cancelled", "AbortError");
      const trimmedLower = ln.text.toLowerCase().trim();
      if (/^(?:total\b|grand\s*total\b|invoice\s*total\b)/.test(trimmedLower) && ln.words.length >= 2) {
        const lastW = [...ln.words].sort((a, b) => a.x0 - b.x0)[ln.words.length - 1];
        if (/^[237₹$£€¥ZTf]\d*(?:,\d{3})*(?:\.\d{1,2})?$/.test(lastW.text.replace(/\s+/g, ""))) {
          const digitsX = findPostCurrencyX(ctx, lastW.x0, lastW.y0, lastW.x1, lastW.y1);
          if (digitsX !== null) {
            const cropRes = await recognizeNumericCrop(canvas, ocrWorker, digitsX, lastW.y0, lastW.x1, lastW.y1);
            if (cropRes && /^\d+(?:,\d{3})*\.\d{2}$/.test(cropRes.text)) {
              lastW.text = cropRes.text;
              lastW.x0 = digitsX;
              lastW.confidence = cropRes.confidence;
              ln.text = ln.words.map((w) => w.text).join(" ").trim();
            }
          }
        }
      }
    }

    // Refine low-confidence Invoice No. token using 3x + Otsu alphanumeric crop
    const invLine = page.lines.find((ln) => /\binvoice\s*(?:no|num|number|#)\b/i.test(ln.text));
    if (invLine && invLine.words.length >= 2) {
      const sortedW = [...invLine.words].sort((a, b) => a.x0 - b.x0);
      const valWord = sortedW[sortedW.length - 1];
      if (valWord && /^[A-Z0-9\-\/]{3,24}$/i.test(valWord.text) && valWord.confidence < 90) {
        const sx = Math.max(0, Math.floor(valWord.x0) - 2);
        const sy = Math.max(0, Math.floor(valWord.y0) - 4);
        const sw = Math.max(1, Math.min(canvas.width - sx, Math.ceil(valWord.x1) - sx + 6));
        const sh = Math.max(1, Math.min(canvas.height - sy, Math.ceil(valWord.y1) - sy + 8));
        if (sw >= 8 && sh >= 8) {
          await ocrWorker.setParameters({
            tessedit_pageseg_mode: "7" as any,
            tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-/:",
          });
          const crop = document.createElement("canvas");
          crop.width = sw * 3 + 28;
          crop.height = sh * 3 + 28;
          try {
            const cctx = crop.getContext("2d");
            if (cctx) {
              cctx.fillStyle = "#ffffff";
              cctx.fillRect(0, 0, crop.width, crop.height);
              cctx.drawImage(canvas, sx, sy, sw, sh, 14, 14, sw * 3, sh * 3);
              const r1 = await ocrWorker.recognize(crop);
              const t1 = String(r1?.data?.text || "").trim().replace(/\s+/g, "");
              const c1 = Number(r1?.data?.confidence || 0);
              applyOtsuToGrayCanvas(crop);
              const r2 = await ocrWorker.recognize(crop);
              const t2 = String(r2?.data?.text || "").trim().replace(/\s+/g, "");
              const c2 = Number(r2?.data?.confidence || 0);
              const best = c2 > c1 && /^[A-Z0-9\-\/]{3,24}$/i.test(t2) ? { text: t2, conf: c2 } :
                           /^[A-Z0-9\-\/]{3,24}$/i.test(t1) ? { text: t1, conf: c1 } : null;
              if (best && best.conf > valWord.confidence) {
                valWord.text = best.text;
                valWord.confidence = best.conf;
                invLine.text = invLine.words.map((w) => w.text).join(" ").trim();
              }
            }
          } finally {
            crop.width = 0;
            crop.height = 0;
          }
        }
      }
    }
  } finally {
    await ocrWorker.setParameters({
      tessedit_pageseg_mode: "3" as any,
      tessedit_char_whitelist: "",
    });
  }
}

export async function extractPurchaseBillLocally(
  file: File,
  signal?: AbortSignal,
  onProgress?: OcrProgressCallback,
): Promise<ParsedPurchaseOcrResult> {
  if (signal?.aborted) {
    throw new DOMException("OCR cancelled", "AbortError");
  }
  if (!file || file.size === 0) {
    throw new Error("Empty file rejected.");
  }
  if (file.size > MAX_OCR_IMAGE_BYTES) {
    throw new Error("File exceeds 5 MiB OCR limit.");
  }
  const mime = (file.type || "").toLowerCase();
  const ext = (file.name || "").toLowerCase();
  const resolvedMime =
    mime ||
    (ext.endsWith(".tif") || ext.endsWith(".tiff")
      ? "image/tiff"
      : ext.endsWith(".png")
        ? "image/png"
        : ext.endsWith(".jpg") || ext.endsWith(".jpeg")
          ? "image/jpeg"
          : ext.endsWith(".webp")
            ? "image/webp"
            : ext.endsWith(".pdf")
              ? "application/pdf"
              : "");
  if (!ALLOWED_OCR_MIMES.has(resolvedMime)) {
    throw new Error("Unsupported OCR format. Please upload a PNG, JPEG, WEBP, TIFF, or PDF file.");
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!verifyImageMagicBytes(bytes, resolvedMime)) {
    throw new Error("File content does not match declared file MIME type.");
  }
  if (signal?.aborted) {
    throw new DOMException("OCR cancelled", "AbortError");
  }

  if (resolvedMime === "application/pdf") {
    const loadingTask = pdfjsLib.getDocument({ data: bytes });
    let pdfDoc: pdfjsLib.PDFDocumentProxy | null = null;
    let ocrWorker: Awaited<ReturnType<typeof createWorker>> | null = null;
    try {
      pdfDoc = await loadingTask.promise;
      if (pdfDoc.numPages < 1 || pdfDoc.numPages > MAX_OCR_PDF_PAGES) {
        throw new Error(`PDF must have between 1 and ${MAX_OCR_PDF_PAGES} pages.`);
      }
      const spatialPages: SpatialPage[] = [];
      for (let p = 1; p <= pdfDoc.numPages; p++) {
        if (signal?.aborted) throw new DOMException("OCR cancelled", "AbortError");
        onProgress?.({
          stage: `Processing PDF page ${p} of ${pdfDoc.numPages}`,
          percent: Math.min(92, Math.round(15 + (p / pdfDoc.numPages) * 75)),
          page: p,
          totalPages: pdfDoc.numPages,
        });
        try {
          const page = await pdfDoc.getPage(p);
          const { spatialPage, charCount } = await extractNativePdfSpatialPage(page, p);
          const nativeItems = charCount >= 40 ? runInvoicePipeline([spatialPage]).line_items.length : 0;
          const nativeSufficient = charCount >= 40 && spatialPage.lines.length >= 4 && nativeItems > 0;
          if (nativeSufficient) {
            spatialPages.push(spatialPage);
            continue;
          }
          if (!ocrWorker) {
            ocrWorker = await createWorker("eng", 1, {
              workerPath: "/ocr/worker.min.js",
              corePath: "/ocr",
              langPath: "/ocr",
            });
          }
          const viewport = page.getViewport({ scale: 2.2 });
          const canvas = document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          try {
            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Error("Canvas 2D context unavailable.");
            await page.render({ canvasContext: ctx, viewport, canvas }).promise;
            enhanceCanvasForOcr(canvas);
            const res = await ocrWorker.recognize(canvas, {}, { blocks: true });
            const ocrPage = tesseractResultToSpatialPage(res.data, p, canvas.width, canvas.height);
            await refinePriceColumnsWithTargetedCrops(canvas, ocrPage, ocrWorker, signal);
            // Pick whichever extraction yielded more structured items without duplicating text
            const ocrItems = runInvoicePipeline([ocrPage]).line_items.length;
            spatialPages.push(nativeItems > ocrItems ? spatialPage : ocrPage);
          } finally {
            canvas.width = 0;
            canvas.height = 0;
          }
        } catch (pageErr) {
          if (pageErr instanceof DOMException && pageErr.name === "AbortError") throw pageErr;
          spatialPages.push({ pageNumber: p, width: 800, height: 1100, confidence: 0, failed: true, lines: [] });
        }
      }
      return runInvoicePipeline(spatialPages);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      if (err instanceof Error && err.message.startsWith("PDF must have")) throw err;
      throw new Error(`Malformed or unreadable PDF document: ${err instanceof Error ? err.message : "unknown error"}`);
    } finally {
      if (ocrWorker) await ocrWorker.terminate();
      await loadingTask.destroy();
    }
  }

  const worker = await createWorker("eng", 1, {
    workerPath: "/ocr/worker.min.js",
    corePath: "/ocr",
    langPath: "/ocr",
  });
  let canvas: HTMLCanvasElement | null = null;
  try {
    if (resolvedMime === "image/tiff" || resolvedMime === "image/x-tiff") {
      onProgress?.({ stage: "Decoding TIFF pages", percent: 20 });
      const { canvases, inspection } = await decodeTiffToCanvases(bytes);
      if (canvases.length > 0) {
        const spatialPages: SpatialPage[] = [];
        try {
          for (let i = 0; i < canvases.length; i++) {
            if (signal?.aborted) throw new DOMException("OCR cancelled", "AbortError");
            let pageCanvas = canvases[i];
            onProgress?.({
              stage: `Running OCR on TIFF page ${i + 1} of ${canvases.length}`,
              percent: Math.min(92, Math.round(25 + ((i + 1) / canvases.length) * 65)),
              page: i + 1,
              totalPages: canvases.length,
            });
            const deskewed = deskewCanvasIfNeeded(pageCanvas);
            if (deskewed !== pageCanvas) {
              pageCanvas.width = 0;
              pageCanvas.height = 0;
              pageCanvas = deskewed;
            }
            enhanceCanvasForOcr(pageCanvas);
            const res = await worker.recognize(pageCanvas, {}, { blocks: true });
            let pageSpatial = tesseractResultToSpatialPage(res.data, i + 1, pageCanvas.width, pageCanvas.height);
            await refinePriceColumnsWithTargetedCrops(pageCanvas, pageSpatial, worker, signal);
            let pageParsed = runInvoicePipeline([pageSpatial]);
            if (pageParsed.line_items.length === 0 || pageParsed.ocr_confidence < 50) {
              for (const deg of [90, 180, 270] as const) {
                if (signal?.aborted) throw new DOMException("OCR cancelled", "AbortError");
                const rot = rotateCanvas(pageCanvas, deg);
                try {
                  const altRes = await worker.recognize(rot, {}, { blocks: true });
                  const altSpatial = tesseractResultToSpatialPage(altRes.data, i + 1, rot.width, rot.height);
                  const altParsed = runInvoicePipeline([altSpatial]);
                  if (
                    altParsed.line_items.length > pageParsed.line_items.length ||
                    (altParsed.line_items.length === pageParsed.line_items.length &&
                      altParsed.ocr_confidence > pageParsed.ocr_confidence)
                  ) {
                    pageSpatial = altSpatial;
                    pageParsed = altParsed;
                  }
                } finally {
                  rot.width = 0;
                  rot.height = 0;
                }
              }
            }
            spatialPages.push(pageSpatial);
            pageCanvas.width = 0;
            pageCanvas.height = 0;
          }
        } finally {
          for (const c of canvases) {
            c.width = 0;
            c.height = 0;
          }
        }
        const unsupportedPages = inspection.pages.filter((p) => !p.supported);
        for (const up of unsupportedPages) {
          spatialPages.push({
            pageNumber: up.pageNumber,
            width: up.width || 800,
            height: up.height || 1100,
            confidence: 0,
            failed: true,
            lines: [],
          });
        }
        const tiffResult = runInvoicePipeline(spatialPages);
        if (unsupportedPages.length > 0) {
          tiffResult.warnings.push(
            ...unsupportedPages.map((p) => `TIFF page ${p.pageNumber}: ${p.unsupportedReason}`),
          );
        }
        return tiffResult;
      }

      // Fallback to Tesseract native TIFF if IFD decoder could not decode (e.g. LZW/CCITT)
      try {
        const tiffRes = await worker.recognize(file, {}, { blocks: true });
        const fallbackParsed = runInvoicePipeline([tesseractResultToSpatialPage(tiffRes.data, 1, 1000, 1400)]);
        if (fallbackParsed.line_items.length > 0 || (tiffRes.data?.text || "").trim().length >= 20) {
          return fallbackParsed;
        }
      } catch {
        // Fall through to clear unsupported TIFF error
      }
      const reasons = inspection.pages
        .map((p) => p.unsupportedReason)
        .filter((r): r is string => Boolean(r));
      throw new Error(
        `Unsupported TIFF variant (${reasons.join("; ") || "unreadable compression/color depth"}). Could not extract invoice text. Please convert to PNG, JPEG, or PDF.`,
      );
    }

    onProgress?.({ stage: "Preprocessing image", percent: 25 });
    const rawCanvasRef: { current: HTMLCanvasElement | null } = { current: null };
    canvas = await fileToCanvas(file, rawCanvasRef);
    onProgress?.({ stage: "Running OCR", percent: 55 });
    const bestRes = await worker.recognize(canvas, {}, { blocks: true });
    const bestPage = tesseractResultToSpatialPage(bestRes.data, 1, canvas.width, canvas.height);
    try {
      await refinePriceColumnsWithTargetedCrops(canvas, bestPage, worker, signal, rawCanvasRef.current);
    } finally {
      if (rawCanvasRef.current) {
        rawCanvasRef.current.width = 0;
        rawCanvasRef.current.height = 0;
        rawCanvasRef.current = null;
      }
    }
    let bestParsed = runInvoicePipeline([bestPage]);

    if (bestParsed.line_items.length === 0 || bestParsed.ocr_confidence < 50) {
      for (const deg of [90, 180, 270] as const) {
        if (signal?.aborted) throw new DOMException("OCR cancelled", "AbortError");
        const rot = rotateCanvas(canvas, deg);
        try {
          const altRes = await worker.recognize(rot, {}, { blocks: true });
          const altParsed = runInvoicePipeline([
            tesseractResultToSpatialPage(altRes.data, 1, rot.width, rot.height),
          ]);
          if (
            altParsed.line_items.length > bestParsed.line_items.length ||
            (altParsed.line_items.length === bestParsed.line_items.length &&
              altParsed.ocr_confidence > bestParsed.ocr_confidence)
          ) {
            bestParsed = altParsed;
          }
        } finally {
          rot.width = 0;
          rot.height = 0;
        }
      }
    }

    if (signal?.aborted) {
      throw new DOMException("OCR cancelled", "AbortError");
    }
    return bestParsed;
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    await worker.terminate();
  }
}
