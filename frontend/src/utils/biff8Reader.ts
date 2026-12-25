/**
 * Safe, zero-dependency CFBF (OLE2) + BIFF8 (.xls) reader.
 * Extracts worksheets and cell values without eval or prototype mutation.
 */

export interface Biff8Sheet {
  name: string;
  rows: string[][];
}

const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;

function readUint16LE(buf: Uint8Array, off: number): number {
  return buf[off] | (buf[off + 1] << 8);
}

function readUint32LE(buf: Uint8Array, off: number): number {
  return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}

function readInt32LE(buf: Uint8Array, off: number): number {
  return buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24);
}

function readFloat64LE(buf: Uint8Array, off: number): number {
  const view = new DataView(buf.buffer, buf.byteOffset + off, 8);
  return view.getFloat64(0, true);
}

function decodeRk(rk: number): number {
  const isInt = (rk & 0x02) !== 0;
  const div100 = (rk & 0x01) !== 0;
  let val: number;
  if (isInt) {
    val = rk >> 2;
  } else {
    const tmp = new Uint8Array(8);
    const view = new DataView(tmp.buffer);
    view.setUint32(4, rk & 0xfffffffc, true);
    val = view.getFloat64(0, true);
  }
  return div100 ? val / 100 : val;
}

function decodeUtf16Le(buf: Uint8Array, off: number, charCount: number): string {
  let out = "";
  for (let i = 0; i < charCount && off + i * 2 + 1 < buf.length; i++) {
    out += String.fromCharCode(readUint16LE(buf, off + i * 2));
  }
  return out;
}

function decodeLatin1(buf: Uint8Array, off: number, charCount: number): string {
  let out = "";
  for (let i = 0; i < charCount && off + i < buf.length; i++) {
    out += String.fromCharCode(buf[off + i]);
  }
  return out;
}

function extractWorkbookStreamFromCfbf(bytes: Uint8Array): Uint8Array {
  if (
    bytes.length < 512 ||
    bytes[0] !== 0xd0 ||
    bytes[1] !== 0xcf ||
    bytes[2] !== 0x11 ||
    bytes[3] !== 0xe0
  ) {
    throw new Error("Invalid CFBF/OLE2 .xls header.");
  }

  const sectorShift = readUint16LE(bytes, 30);
  const sectorSize = 1 << sectorShift;
  if (sectorSize < 512 || sectorSize > 4096) {
    throw new Error("Unsupported .xls sector size.");
  }
  const firstDirSector = readUint32LE(bytes, 48);
  const firstMiniFatSector = readUint32LE(bytes, 60);
  const numMiniFatSectors = readUint32LE(bytes, 64);

  const sectorOffset = (secId: number): number => 512 + secId * sectorSize;

  // Read DIFAT entries from header (109 entries starting at offset 76)
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const s = readUint32LE(bytes, 76 + i * 4);
    if (s !== FREESECT && s !== ENDOFCHAIN) fatSectors.push(s);
  }

  const fat: number[] = [];
  for (const sec of fatSectors) {
    const off = sectorOffset(sec);
    if (off + sectorSize > bytes.length) break;
    for (let j = 0; j < sectorSize; j += 4) {
      fat.push(readUint32LE(bytes, off + j));
    }
  }

  const readChain = (startSec: number, maxBytes?: number): Uint8Array => {
    const chunks: Uint8Array[] = [];
    let cur = startSec;
    const visited = new Set<number>();
    let total = 0;
    while (cur !== ENDOFCHAIN && cur !== FREESECT && cur < fat.length && !visited.has(cur)) {
      visited.add(cur);
      const off = sectorOffset(cur);
      if (off + sectorSize > bytes.length) break;
      chunks.push(bytes.subarray(off, off + sectorSize));
      total += sectorSize;
      if (maxBytes !== undefined && total >= maxBytes) break;
      cur = fat[cur];
    }
    const out = new Uint8Array(maxBytes !== undefined ? Math.min(total, maxBytes) : total);
    let pos = 0;
    for (const c of chunks) {
      const len = Math.min(c.length, out.length - pos);
      if (len <= 0) break;
      out.set(c.subarray(0, len), pos);
      pos += len;
    }
    return out;
  };

  const dirBytes = readChain(firstDirSector);
  let rootStartSector = ENDOFCHAIN;
  let workbookEntry: { start: number; size: number } | null = null;

  for (let off = 0; off + 128 <= dirBytes.length; off += 128) {
    const nameLen = readUint16LE(dirBytes, off + 64);
    if (nameLen < 2 || nameLen > 64) continue;
    const name = decodeUtf16Le(dirBytes, off, (nameLen - 2) / 2);
    const entryType = dirBytes[off + 66];
    const startSec = readUint32LE(dirBytes, off + 116);
    const size = readUint32LE(dirBytes, off + 120);
    if (entryType === 5) {
      rootStartSector = startSec;
    } else if (name === "Workbook" || name === "Book") {
      workbookEntry = { start: startSec, size };
      break;
    }
  }

  if (!workbookEntry) {
    throw new Error("Workbook stream not found in .xls file.");
  }

  if (workbookEntry.size >= 4096 || rootStartSector === ENDOFCHAIN) {
    return readChain(workbookEntry.start, workbookEntry.size);
  }

  // Mini-stream fallback for small workbooks (< 4096 bytes)
  const miniStream = readChain(rootStartSector);
  const miniFatBytes = numMiniFatSectors > 0 ? readChain(firstMiniFatSector) : new Uint8Array(0);
  const miniFat: number[] = [];
  for (let j = 0; j + 4 <= miniFatBytes.length; j += 4) {
    miniFat.push(readUint32LE(miniFatBytes, j));
  }
  const out = new Uint8Array(workbookEntry.size);
  let cur = workbookEntry.start;
  let pos = 0;
  const visited = new Set<number>();
  while (cur !== ENDOFCHAIN && cur !== FREESECT && cur < miniFat.length && !visited.has(cur) && pos < out.length) {
    visited.add(cur);
    const mOff = cur * 64;
    const len = Math.min(64, out.length - pos, miniStream.length - mOff);
    if (len <= 0) break;
    out.set(miniStream.subarray(mOff, mOff + len), pos);
    pos += len;
    cur = miniFat[cur];
  }
  return out;
}

function readBiff8Records(stream: Uint8Array): Array<{ type: number; offset: number; data: Uint8Array }> {
  const recs: Array<{ type: number; offset: number; data: Uint8Array }> = [];
  let pos = 0;
  while (pos + 4 <= stream.length) {
    const type = readUint16LE(stream, pos);
    const len = readUint16LE(stream, pos + 2);
    const dataStart = pos + 4;
    const dataEnd = Math.min(stream.length, dataStart + len);
    recs.push({ type, offset: pos, data: stream.subarray(dataStart, dataEnd) });
    pos = dataEnd;
  }
  return recs;
}

function parseSst(records: Array<{ type: number; data: Uint8Array }>, sstIdx: number): string[] {
  const sstRec = records[sstIdx];
  if (!sstRec || sstRec.data.length < 8) return [];
  const totalUnique = readUint32LE(sstRec.data, 4);

  // Merge SST + any immediate CONTINUE (0x003C) records
  const chunks: Uint8Array[] = [sstRec.data];
  let idx = sstIdx + 1;
  while (idx < records.length && records[idx].type === 0x003c) {
    chunks.push(records[idx].data);
    idx++;
  }
  const combined = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.length;
  }

  const strings: string[] = [];
  let pos = 8;
  for (let i = 0; i < totalUnique && pos + 3 <= combined.length; i++) {
    const charCount = readUint16LE(combined, pos);
    const flags = combined[pos + 2];
    pos += 3;
    const isUtf16 = (flags & 0x01) !== 0;
    const hasExt = (flags & 0x04) !== 0;
    const hasRich = (flags & 0x08) !== 0;
    const richRuns = hasRich && pos + 2 <= combined.length ? readUint16LE(combined, pos) : 0;
    if (hasRich) pos += 2;
    const extLen = hasExt && pos + 4 <= combined.length ? readUint32LE(combined, pos) : 0;
    if (hasExt) pos += 4;

    const byteLen = charCount * (isUtf16 ? 2 : 1);
    const text = isUtf16
      ? decodeUtf16Le(combined, pos, charCount)
      : decodeLatin1(combined, pos, charCount);
    strings.push(text);
    pos += byteLen + richRuns * 4 + extLen;
  }
  return strings;
}

export function parseBiff8Xls(bytes: Uint8Array): Biff8Sheet[] {
  const stream = extractWorkbookStreamFromCfbf(bytes);
  const records = readBiff8Records(stream);

  const sheetsMeta: Array<{ name: string; bofOffset: number }> = [];
  let sst: string[] = [];

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (rec.type === 0x002f) {
      throw new Error("Password-protected or encrypted .xls workbooks are not supported.");
    }
    if (rec.type === 0x0085 && rec.data.length >= 8) {
      // BOUNDSHEET
      const bofOffset = readUint32LE(rec.data, 0);
      const nameLen = rec.data[6];
      const flags = rec.data[7];
      const isUtf16 = (flags & 0x01) !== 0;
      const name = isUtf16
        ? decodeUtf16Le(rec.data, 8, nameLen)
        : decodeLatin1(rec.data, 8, nameLen);
      sheetsMeta.push({ name: name || `Sheet ${sheetsMeta.length + 1}`, bofOffset });
    } else if (rec.type === 0x00fc) {
      sst = parseSst(records, i);
    }
  }

  if (sheetsMeta.length === 0) {
    sheetsMeta.push({ name: "Sheet 1", bofOffset: 0 });
  }

  return sheetsMeta.map((meta, sIdx) => {
    const nextBof = sIdx + 1 < sheetsMeta.length ? sheetsMeta[sIdx + 1].bofOffset : Infinity;
    const cellMap = new Map<number, Map<number, string>>();
    let maxRow = -1;
    let maxCol = -1;

    const setCell = (r: number, c: number, val: string) => {
      if (r < 0 || c < 0) return;
      if (r > maxRow) maxRow = r;
      if (c > maxCol) maxCol = c;
      let rowMap = cellMap.get(r);
      if (!rowMap) {
        rowMap = new Map();
        cellMap.set(r, rowMap);
      }
      rowMap.set(c, val);
    };

    for (const rec of records) {
      if (rec.offset < meta.bofOffset || rec.offset >= nextBof) continue;
      const d = rec.data;
      if (rec.type === 0x00fd && d.length >= 10) {
        // LABELSST
        const r = readUint16LE(d, 0);
        const c = readUint16LE(d, 2);
        const sstIdx = readUint32LE(d, 6);
        setCell(r, c, sst[sstIdx] ?? "");
      } else if (rec.type === 0x0204 && d.length >= 8) {
        // LABEL
        const r = readUint16LE(d, 0);
        const c = readUint16LE(d, 2);
        const len = readUint16LE(d, 6);
        const isUtf16 = d.length > 8 && (d[8] & 0x01) !== 0;
        const text = isUtf16 ? decodeUtf16Le(d, 9, len) : decodeLatin1(d, 9, len);
        setCell(r, c, text);
      } else if (rec.type === 0x0203 && d.length >= 14) {
        // NUMBER
        const r = readUint16LE(d, 0);
        const c = readUint16LE(d, 2);
        const num = readFloat64LE(d, 6);
        setCell(r, c, Number.isFinite(num) ? String(num) : "");
      } else if (rec.type === 0x027e && d.length >= 10) {
        // RK
        const r = readUint16LE(d, 0);
        const c = readUint16LE(d, 2);
        const rk = readInt32LE(d, 6);
        setCell(r, c, String(decodeRk(rk)));
      } else if (rec.type === 0x00bd && d.length >= 10) {
        // MULRK
        const r = readUint16LE(d, 0);
        const colFirst = readUint16LE(d, 2);
        const colLast = readUint16LE(d, d.length - 2);
        for (let c = colFirst; c <= colLast; c++) {
          const rkOff = 4 + (c - colFirst) * 6 + 2;
          if (rkOff + 4 <= d.length - 2) {
            setCell(r, c, String(decodeRk(readInt32LE(d, rkOff))));
          }
        }
      } else if (rec.type === 0x0006 && d.length >= 14) {
        // FORMULA cached numeric result (when bytes 12..13 != 0xFFFF)
        const r = readUint16LE(d, 0);
        const c = readUint16LE(d, 2);
        if (!(d[12] === 0xff && d[13] === 0xff)) {
          const num = readFloat64LE(d, 6);
          if (Number.isFinite(num)) setCell(r, c, String(num));
        }
      }
    }

    const rows: string[][] = [];
    for (let r = 0; r <= maxRow; r++) {
      const rowMap = cellMap.get(r);
      const rowArr: string[] = [];
      for (let c = 0; c <= maxCol; c++) {
        rowArr.push(rowMap?.get(c) ?? "");
      }
      if (rowArr.some((cell) => cell.trim().length > 0)) {
        rows.push(rowArr);
      }
    }
    return { name: meta.name, rows };
  });
}
