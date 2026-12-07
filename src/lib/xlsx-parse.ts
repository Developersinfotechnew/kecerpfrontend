/**
 * Minimal in-browser .xlsx reader — no package.
 *
 * A .xlsx is a zip of XML parts. The browser has no unzip, but it has
 * `DecompressionStream` (Chrome 80+, Firefox 113+, Safari 17+), which covers
 * the raw-deflate stream zip stores. This reads the first worksheet plus
 * the shared-string table, and returns a plain string grid — the same shape
 * the CSV path of ImportExcelModal produces, so header mapping is shared.
 *
 * Legacy .xls (the old BIFF binary) is NOT supported: it is a different
 * format, not a zip. The caller gets a clear error telling the user to
 * re-save as .xlsx or CSV. Google Sheets "Download → Microsoft Excel"
 * produces .xlsx; "Download → CSV" produces CSV. Both work here.
 */

/** Grid = one array of cell strings per sheet row, first row = header. */
export type XlsxCsvGrid = string[][];

export class XlsxParseError extends Error {}

function readU32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

/** A .xlsx zip ends with the EOCD record; scan backwards for it. */
function findEndOfCentralDirectory(buf: Uint8Array): number {
  // EOCD is 22 bytes + an optional comment (≤ 65535). Scan back 66KB.
  const min = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= min; i -= 1) {
    const v = buf.subarray(i, i + 4);
    if (v[0] === 0x50 && v[1] === 0x4b && v[2] === 0x05 && v[3] === 0x06) return i;
  }
  return -1;
}

interface ZipEntry {
  name: string;
  method: number;
  dataOffset: number;
  compSize: number;
}

function listEntries(buf: Uint8Array, eocd: number): ZipEntry[] {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const count = view.getUint16(eocd + 10, true);
  let cursor = readU32(view, eocd + 16);
  const entries: ZipEntry[] = [];

  for (let i = 0; i < count; i += 1) {
    // Central directory signature 0x02014b50.
    if (buf[cursor] !== 0x50 || buf[cursor + 1] !== 0x4b || buf[cursor + 2] !== 0x01 || buf[cursor + 3] !== 0x02) {
      break;
    }
    const method = view.getUint16(cursor + 10, true);
    const compSize = readU32(view, cursor + 20);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localOffset = readU32(view, cursor + 42);
    const name = new TextDecoder().decode(buf.subarray(cursor + 46, cursor + 46 + nameLen));

    // The local header repeats name/length fields; the data sits right after
    // them, not at the central entry's position.
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    entries.push({
      name,
      method,
      dataOffset: localOffset + 30 + localNameLen + localExtraLen,
      compSize,
    });
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new XlsxParseError('This browser cannot decompress .xlsx files (needs Chrome 80+, Firefox 113+, Safari 17+). Download the sheet as CSV instead.');
  }
  const stream = new Response(data as unknown as BodyInit).body;
  if (!stream) {
    // Defensive: a zero-length entry is still valid, so read it as-is.
    return data;
  }
  const decompressed = stream.pipeThrough(new DecompressionStream('deflate-raw'));
  const buf = await new Response(decompressed).arrayBuffer();
  return new Uint8Array(buf);
}

async function entryText(buf: Uint8Array, entries: ZipEntry[], name: string): Promise<string | null> {
  const entry = entries.find((e) => e.name === name);
  if (!entry) return null;
  const raw = buf.subarray(entry.dataOffset, entry.dataOffset + entry.compSize);
  const expanded = entry.method === 8 ? await inflateRaw(raw) : raw;
  return new TextDecoder().decode(expanded);
}

function a1ToCol(ref: string | null): number {
  if (!ref) return 0;
  let col = 0;
  for (const ch of ref) {
    if (ch >= 'A' && ch <= 'Z') col = col * 26 + (ch.charCodeAt(0) - 64);
    else break;
  }
  return Math.max(0, col - 1);
}

/** The shared-string table: one <si> per index. Rich-text <si> nests runs. */
function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const out: string[] = [];
  doc.querySelectorAll('si').forEach((si) => {
    out.push(Array.from(si.getElementsByTagName('t')).map((t) => t.textContent ?? '').join(''));
  });
  return out;
}

/** One named worksheet of the workbook, as a string grid. */
export interface XlsxSheet {
  name: string;
  grid: XlsxCsvGrid;
}

/**
 * The workbook's tab names, in display order. xl/workbook.xml lists them
 * (sheet1, sheet2, … in file order); we pair them by index with the
 * xl/worksheets/sheetN.xml parts, which is how Excel and Google Sheets both
 * write them.
 */
function sheetNamesFor(entries: ZipEntry[], workbookXml: string | null): string[] {
  const files = entries
    .filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name))
    .sort((a, b) => {
      const na = Number(a.name.match(/\d+/)?.[0] ?? 0);
      const nb = Number(b.name.match(/\d+/)?.[0] ?? 0);
      return na - nb;
    });
  const names: string[] = [];
  if (workbookXml) {
    const doc = new DOMParser().parseFromString(workbookXml, 'application/xml');
    doc.querySelectorAll('sheet').forEach((s) => names.push(String(s.getAttribute('name') ?? '')));
  }
  return files.map((f, i) => names[i] || f.name.replace(/^xl\/worksheets\/|\.xml$/g, ''));
}

function parseSheetXml(xml: string, shared: string[]): XlsxCsvGrid {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const grid: string[][] = [];

  doc.querySelectorAll('row').forEach((rowEl) => {
    const rowIdx = Number(rowEl.getAttribute('r') ?? '0') - 1;
    while (grid.length < rowIdx) grid.push([]);
    const cells = grid[rowIdx] ?? (grid[rowIdx] = []);

    rowEl.querySelectorAll('c').forEach((c) => {
      const type = c.getAttribute('t');
      const col = a1ToCol(c.getAttribute('r'));
      let value = '';
      if (type === 'inlineStr') {
        value = Array.from(c.querySelector('is')?.querySelectorAll('t') ?? []).map((t) => t.textContent ?? '').join('');
      } else if (type === 'd') {
        const raw = c.querySelector('v')?.textContent ?? '';
        value = raw ? raw.slice(0, 10) : '';
      } else {
        const vEl = c.querySelector('v');
        const rawVal = vEl?.textContent ?? '';
        value = type === 's' ? (shared[Number(rawVal)] ?? rawVal) : rawVal;
      }
      while (cells.length < col) cells.push('');
      cells[col] = value;
    });
  });

  return grid.filter((r) => r.some((c) => c !== ''));
}

/** Every worksheet of the workbook (name + grid), in display order. */
export async function parseXlsxSheets(buf: ArrayBuffer | Uint8Array): Promise<XlsxSheet[]> {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const eocd = findEndOfCentralDirectory(bytes);
  if (eocd < 0) {
    throw new XlsxParseError('This file is not a valid .xlsx. Google Sheets: File → Download → "Microsoft Excel (.xlsx)". Legacy .xls is not supported — re-save it.');
  }
  const entries = listEntries(bytes, eocd);

  const shared = parseSharedStrings(await entryText(bytes, entries, 'xl/sharedStrings.xml'));
  const workbookXml = await entryText(bytes, entries, 'xl/workbook.xml');
  const names = sheetNamesFor(entries, workbookXml);
  if (names.length === 0) {
    throw new XlsxParseError('No worksheet found in the .xlsx. Pick the sheet file, not the folder.');
  }

  const files = entries
    .filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name))
    .sort((a, b) => {
      const na = Number(a.name.match(/\d+/)?.[0] ?? 0);
      const nb = Number(b.name.match(/\d+/)?.[0] ?? 0);
      return na - nb;
    });

  const out: XlsxSheet[] = [];
  for (let i = 0; i < files.length; i += 1) {
    const xml = await entryText(bytes, entries, files[i].name);
    if (xml === null) continue;
    out.push({ name: names[i] ?? `Sheet ${i + 1}`, grid: parseSheetXml(xml, shared) });
  }
  return out;
}

/**
 * First worksheet of the workbook (or the one named `sheetName`, when a
 * multi-tab file needs a specific tab — e.g. the client's "Project Schedule,
 * L2" tab of a workbook that also holds L1).
 */
export async function parseXlsxGrid(buf: ArrayBuffer | Uint8Array, sheetName?: string): Promise<XlsxCsvGrid> {
  const sheets = await parseXlsxSheets(buf);
  if (sheetName === undefined) return sheets[0]?.grid ?? [];
  const hit = sheets.find((s) => s.name === sheetName);
  if (!hit) throw new XlsxParseError(`Tab "${sheetName}" not found in the workbook.`);
  return hit.grid;
}

/** The workbook's tab names, for the import sheet picker. */
export async function listXlsxSheets(buf: ArrayBuffer | Uint8Array): Promise<string[]> {
  return (await parseXlsxSheets(buf)).map((s) => s.name);
}

/**
 * Excel serial date → ISO day. Sheets store dates as a number (e.g. 45321).
 * The epoch is 1899-12-30 (the 1900 leap-year bug, which every reader
 * compensates for). Used by the importer to turn a date-typed column into
 * the ISO days the register expects.
 */
export function excelSerialToISO(serial: number): string {
  const ms = Date.UTC(1899, 11, 30) + Math.round(serial) * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/** True when the bytes start with the zip signature (a .xlsx/.xls-zip). */
export function looksLikeZip(buf: ArrayBuffer): boolean {
  const v = new Uint8Array(buf, 0, 2);
  return v[0] === 0x50 && v[1] === 0x4b;
}

/**
 * Parse an ISO date string (yyyy-mm-dd), "d-Mmm-yy" text date, or an Excel
 * serial number into a Date. Returns null if unparseable.
 */
export function tryParseDate(raw: string): Date | null {
  const t = raw.trim();
  if (!t) return null;
  // ISO date: "2027-09-07" or "2027-09-07T00:00:00"
  // Use Date.UTC to avoid timezone shift when caller does .toISOString().slice(0,10).
  const m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  // Text date: "1-Sep-26", "01-Sep-2026", "01 Sep 2026"
  const m2 = t.match(/^(\d{1,2})[-\s/]?([A-Za-z]{3})[-\s/]?(\d{2,4})$/);
  if (m2) {
    const day = +m2[1], monStr = m2[2][0].toUpperCase() + m2[2].slice(1).toLowerCase();
    let yr = m2[3].length === 2 ? +m2[3] : +m2[3].slice(0, 4);
    if (m2[3].length === 2) yr = yr <= 49 ? 2000 + yr : 1900 + yr;
    const months: Record<string, number> = { Jan:0,Feb:1,Mar:2,Apr:3,May:4,Jun:5,Jul:6,Aug:7,Sep:8,Oct:9,Nov:10,Dec:11 };
    const mi = months[monStr]; if (mi === undefined) return null;
    return new Date(Date.UTC(yr, mi, day));
  }
  // Excel serial (e.g. "46266")
  const n = Number(t);
  if (!Number.isNaN(n) && n > 30000) return new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86400000);
  return null;
}

/**
 * Days between two ISO/date-serial strings. Returns 0 if either is unparseable.
 */
export function dateSpanDays(startRaw: string, endRaw: string): number {
  const s = tryParseDate(startRaw);
  const e = tryParseDate(endRaw);
  if (s && e) return Math.max(1, Math.round((e.getTime() - s.getTime()) / 86400000));
  return 0;
}
