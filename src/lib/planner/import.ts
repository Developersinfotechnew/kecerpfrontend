/**
 * Excel import for the planner — reads the client's own L1/L2 schedule files
 * ("Project Schedule, L1/L2") and turns them into the live task tree.
 *
 * A row is either a phase (Task = 1, 2, …) or a task under it (1.01, 2.03).
 * Dependencies are written "<number> - FS" and are resolved back to the tree
 * by their display number. Status maps to progress (Completed = 100,
 * In Progress = 50, Pending = 0); Remarks is kept on the task.
 */
import { PTask, newTask } from './engine';
import { excelSerialToISO, tryParseDate } from '../xlsx-parse';

export interface ImportResult {
  roots: PTask[];
  phases: number;
  tasks: number;
  skipped: string[];
  /** Project start date from sheet header row, ISO yyyy-mm-dd when found. */
  projStart: string | null;
}

/**
 * The client's sheets store WBS task numbers as NUMBER cells, and the file's
 * writer dumps the stored doubles at full precision — Excel's 2.02 is
 * physically 2.0199999999999996, 10.012 is 10.011999999999999. Rounding
 * Rounding to 6 decimal places kills the double-noise while keeping every
 * significant digit: the client's deepest task number in the schedule is 5
 * decimals (10.02001 … 10.02205), so 4 places would collapse 10.02001 and
 * 10.02002 onto 10.02 and graft children onto the wrong parent. Rounding
 * both task numbers and their dependency targets to 6 places fixes the
 * display AND keeps 2.02 / 3.0601 / 10.012 distinct.
 */
const wbsClean = (s: string): string => {
  const m = /^-?\d+(\.\d+)?$/.exec(s.trim());
  if (!m) return s.trim();
  // Clean short decimals stay verbatim — "3.10" must survive as "3.10",
  // not collapse to "3.1": a collapsed "3.1" is a string prefix of "3.11"
  // and the parent walk would hang 3.11 under the Hazop row instead of
  // under phase 3.
  const frac = m[1] ? m[1].length : 0;
  if (frac <= 6) return m[0];
  // Full-precision float noise (2.0199999999999996, 10.011999999999999)
  // rounds to 6 places.
  return String(Math.round(Number(m[0]) * 1e6) / 1e6);
};

/**
 * Normalise a WBS number (task column or a dependency's reference) for
 * lookup and display. Numeric cells round via `wbsClean`; non-numeric text
 * keeps its segments, stripping leading-zero padding per segment only.
 */
const cleanNum = (s: string): string => {
  const t = s.trim();
  if (/^-?\d+(\.\d+)?$/.test(t)) {
    return wbsClean(t);
  }
  // Non-numeric WBS text: strip leading-zero padding per segment only.
  return t
    .split('.')
    .map((seg) => {
      const trimmed = seg.replace(/^0+/, '');
      return trimmed === '' ? '0' : trimmed;
    })
    .join('.');
};

const depKeys = (raw: string): string[] =>
  raw
    .split(/[,;]+/)
    .map((s) => cleanNum(s.replace(/\s*[-–]?\s*(FS|SS|FF)\s*$/i, '').trim()))
    .filter(Boolean);

const statusToPct = (raw: string): number => {
  const s = raw.toLowerCase();
  if (s.includes('complet') || s.includes('done')) return 100;
  if (s.includes('progress') || s.includes('wip')) return 50;
  return 0;
};

/**
 * "Start Month (approx.)" → absolute date ISO yyyy-mm-dd + day offset.
 * The client writes text dates like "1-Sep-26", "2-Jan-00", "10-Jan-00"
 * (d-Mmm-yy with 2-digit year). "00" year means year unknown — filled from
 * the project's start date year, or current year as last resort.
 * Returns the parsed ISO date, or null on failure.
 */
const localIso = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;

const parseStartDate = (raw: string, refYear?: number): string | null => {
  const t = raw.trim();
  if (!t) return null;
  // Try standard date parsers first
  const d = tryParseDate(t);
  if (d) return localIso(d);
  // Try "d-Mmm-yy" / "dd-Mmm-yy" pattern like "1-Sep-26", "10-Jan-00"
  const m = t.match(/^(\d{1,2})[-\s/]?([A-Za-z]{3})[-\s/]?(\d{2,4})$/);
  if (m) {
    const day = Number(m[1]);
    const monStr = m[2].charAt(0).toUpperCase() + m[2].slice(1).toLowerCase();
    let yr = m[3].length === 2 ? Number(m[3]) : Number(m[3].slice(0, 4));
    if (m[3].length === 2) {
      // 00 = year unknown → use reference year
      if (yr === 0 && refYear) yr = refYear;
      else yr = yr <= 49 ? 2000 + yr : 1900 + yr;
    }
    const months: Record<string, number> = { Jan:0,Feb:1,Mar:2,Apr:3,May:4,Jun:5,Jul:6,Aug:7,Sep:8,Oct:9,Nov:10,Dec:11 };
    const mi = months[monStr];
    if (mi === undefined || day < 1 || day > 31) return null;
    const dt = new Date(yr, mi, day);
    if (dt.getFullYear() !== yr || dt.getMonth() !== mi || dt.getDate() !== day) return null;
    return localIso(dt);
  }
  return null;
};

/**
 * "Start Month (approx.)" → a day offset from project start.
 * Accepts: month position (3 = month 3), Excel serial, or text date "1-Sep-26".
 * Returns offset + optional ISO date of the parsed start.
 */
const parseStartOffset = (raw: string, refYear?: number): { off: number; note: string | null; date: string | null } => {
  const t = raw.trim();
  if (!t) return { off: 0, note: null, date: null };
  // Try text date first
  const iso = parseStartDate(t, refYear);
  if (iso) return { off: 0, note: null, date: iso };
  // Numeric: month position or Excel serial
  const n = Number(t);
  if (!Number.isNaN(n)) {
    if (n >= 20000) return { off: 0, note: `Start "${t}" looks like serial — use text date format instead`, date: null };
    return { off: Math.max(0, Math.round((n - 1) * 30)), note: null, date: null };
  }
  return { off: 0, note: `Start "${t}" not parseable — kept at project start`, date: null };
};

/** Header cell → role. Loose matching: the client sheet renames columns often. */
function roleOf(header: string): 'num' | 'name' | 'dur' | 'dep' | 'float' | 'status' | 'rem' | 'off' | 'planend' | 'projstart' | null {
  const h = header.toLowerCase();
  if (/start/.test(h) && /month/.test(h)) return 'off';
  if (/project\s*start|plan\s*start|start\s*date/i.test(h)) return 'projstart';
  if (/^start$/i.test(h)) return 'off';
  if (/^end$/i.test(h)) return 'planend';
  if (/sr|task|no\.?\s*$/.test(h) && !/descript/.test(h)) return 'num';
  if (/activity|descript|work\s?scope|^name$|phase/.test(h)) return 'name';
  if (/duration|dur/.test(h)) return 'dur';
  if (/depend|predecess|pred/.test(h)) return 'dep';
  if (/float|slack/.test(h)) return 'float';
  if (/status/.test(h)) return 'status';
  if (/remark|note/.test(h)) return 'rem';
  if (/plan\s*end/.test(h)) return 'planend';
  return null;
}

/**
 * Find the header row (within the first 12 rows) that names both a task-number
 * column and a description column. Also picks up any project-start date cell
 * in the rows above the header (row 0 "Project Start: 2026-05-12" style, or
 * a "Project Start" / "Plan start" column whose first data-row value is a date,
 * or a bare date cell in the first few rows).
 * Returns the row index + column indices by role + optional project-start ISO.
 */
function findHeader(grid: string[][]): { roles: Record<string, number>; row: number; projStart: string | null } | null {
  let projStart: string | null = null;
  const projStartLabel = /project\s*start|plan\s*start|start\s*date/i;

  // Scan for the header row first so we know how far down to look for projStart.
  let headerRow = -1;
  for (let r = 0; r < Math.min(25, grid.length); r += 1) {
    const roles: Record<string, number> = {};
    grid[r].forEach((cell, c) => {
      const role = roleOf(String(cell ?? '').trim());
      if (role && !(role in roles)) roles[role] = c;
    });
    if ('num' in roles && 'name' in roles) { headerRow = r; break; }
  }
  if (headerRow < 0) return null;

  // Scan rows from top through the header row for a project-start date.
  // The label may appear above, beside, or below the header block.
  for (let r = 0; r < Math.min(headerRow + 5, grid.length) && !projStart; r += 1) {
    const row = grid[r];
    for (let c = 0; c < row.length; c += 1) {
      if (projStartLabel.test(String(row[c] ?? '').trim())) {
        for (let c2 = 0; c2 < row.length; c2 += 1) {
          if (c2 === c) continue;
          const d = tryParseDate(row[c2]);
          if (d) {
            const iso = localIso(d);
            const yr = Number(iso.slice(0, 4));
            if (yr >= 1990 && yr <= 2040) { projStart = iso; break; }
          }
        }
        if (projStart) break;
      }
    }
    if (!projStart && r + 1 < grid.length) {
      const hasLabel = row.some((cellVal) => projStartLabel.test(String(cellVal ?? '').trim()));
      if (hasLabel) {
        const nextRow = grid[r + 1];
        for (const cellVal of nextRow) {
          const d = tryParseDate(cellVal);
          if (d) {
            const iso = localIso(d);
            const yr = Number(iso.slice(0, 4));
            if (yr >= 1990 && yr <= 2040) { projStart = iso; break; }
          }
        }
      }
    }
  }

  const roles: Record<string, number> = {};
  grid[headerRow].forEach((cell, c) => {
    const role = roleOf(String(cell ?? '').trim());
    if (role && !(role in roles)) roles[role] = c;
  });
  return { roles, row: headerRow, projStart };
}

const cell = (row: string[], idx: number): string => (idx < 0 ? '' : String(row[idx] ?? '').trim());

/**
 * Parse the client sheet into a task tree. Data starts the row after the
 * header. A top-level row (1, 2, …) with its own duration and no sub-rows is
 * imported as a leaf that keeps that duration (the client's L1 "Overall" style);
 * the engine only recomputes a duration when the node actually has children.
 * A second header block (the sheet's lower "Gantt Timeline" table) ends the run.
 */
export function importScheduleGrid(grid: string[][]): ImportResult {
  const found = findHeader(grid);
  const skipped: string[] = [];
  if (!found) {
    // Surface what we saw so a missed header is diagnosable, not a mystery:
    // the first few non-empty lines, truncated.
    const preview = grid
      .slice(0, 8)
      .map((r) => r.map((c) => c.slice(0, 14)).filter(Boolean).join(' | '))
      .filter(Boolean)
      .slice(0, 5)
      .join('  //  ');
    skipped.push(`No header row with task numbers + descriptions found. First lines: ${preview || '(sheet is empty)'}`);
    return { roots: [], phases: 0, tasks: 0, skipped, projStart: null };
  }
  const { roles, row: headerRow, projStart } = found;
  const col = (role: string): number => (role in roles ? roles[role] : -1);

  const byNum = new Map<string, PTask>();
  const roots: PTask[] = [];
  /** Tracks the first occurrence of each raw Excel task number for auto-reparenting. */
  const firstByExcelNum = new Map<string, PTask>();

  interface PendingNode {
    node: PTask;
    startDate: string | null;
  }
  const pending: PendingNode[] = [];

  const addNode = (num: string, name: string, dur: number, depRaw: string, status: string, rem: string, off: number, peRaw: string, startIso: string | null, rawExcelNum: string): void => {
    const node = newTask(name, dur, statusToPct(status));
    // The sheet's own task number, verbatim (10, 10.1, 10.11): the display
    // WBS keeps it instead of the engine's positional walk number.
    node.no = num;
    node.rem = rem;
    if (off > 0 && !startIso) node.off = off;
    const peDate = tryParseDate(peRaw);
    if (peDate) node.pe = localIso(peDate);
    // If this task number already appeared in the sheet, the first
    // occurrence is the parent/summary — nest subsequent duplicates
    // under it (matches the Excel's indented structure).
    const existing = firstByExcelNum.get(rawExcelNum);
    if (existing) {
      node.parent = existing;
      existing.kids.push(node);
      // Also register under the cleaned number so dep resolution works.
      const mapKey = byNum.has(num) ? `${num}_${byNum.size + 1}` : num;
      byNum.set(mapKey, node);
      node.pred = depKeys(depRaw)
        .map((k) => byNum.get(k)?.id)
        .filter((x): x is number => x !== undefined && x !== node.id);
      pending.push({ node, startDate: startIso });
      return;
    }
    firstByExcelNum.set(rawExcelNum, node);
    // If this task number already exists (cleaned key collision), keep the
    // original for parent/dependency lookups but store the new node under a
    // suffixed key so earlier rows are not lost.
    const mapKey = byNum.has(num) ? `${num}_${byNum.size + 1}` : num;
    byNum.set(mapKey, node);
    // Parent = the longest EXISTING string prefix of this number. The
    // client's WBS is a flat decimal — 10 -> 10.01 (group) -> 10.011
    // (activity under the group) — so "strip the last dot-segment" is wrong:
    // the parent of 10.011 is 10.01, not 10. Walking from the longest prefix
    // down (10.01 -> 10) lands on the deepest summary already imported.
    let parentNum: string | null = null;
    if (num.includes('.')) {
      // A 2-decimal task ("3.11" = task 11 under phase 3) must not attach
      // under a 1-decimal prefix ("3.1"): with the client's flat positional
      // decimals, "3.1" is either a collapsed "3.10" (task 10, e.g. Hazop
      // Study) or task 1 — task 11's parent is the phase in both cases.
      // Deeper children still attach under their own summary: "3.1601"
      // under "3.16", "3.0753" under "3.075" (3+ decimal prefixes are
      // unaffected by this guard).
      const numIs2dec = /^-?\d+\.\d\d$/.test(num);
      for (let len = num.length - 1; len >= 1; len -= 1) {
        const pre = num.slice(0, len);
        if (!byNum.has(pre)) continue;
        const mP = /^(\d+)\.(\d)$/.exec(pre);
        const mN = numIs2dec ? /^(\d+)\.(\d\d)$/.exec(num) : null;
        if (mN && mP && mN[1] === mP[1] && mN[2][0] === mP[2]) continue;
        parentNum = pre;
        break;
      }
    }
    if (parentNum) {
      const parent = byNum.get(parentNum);
      if (parent) {
        node.parent = parent;
        parent.kids.push(node);
      } else {
        skipped.push(`Row ${num}: parent "${parentNum}" not found — added as top-level`);
        node.parent = null;
        roots.push(node);
      }
    } else {
      node.parent = null;
      roots.push(node);
    }
    node.pred = depKeys(depRaw)
      .map((k) => byNum.get(k)?.id)
      .filter((x): x is number => x !== undefined && x !== node.id);
    pending.push({ node, startDate: startIso });
  };

  let phases = 0;
  let tasks = 0;
  let noDur = 0;

  // Collect parsed start dates to derive the project start (earliest date).
  const parsedDates: string[] = [];
  if (projStart) parsedDates.push(projStart);
  // Reference year: from project start, or current year. Used to resolve
  // "00" year in text dates like "10-Jan-00" → "10-Jan-2026".
  const refYear = Number((projStart || '').slice(0, 4)) || new Date().getFullYear();

  for (let r = headerRow + 1; r < grid.length; r += 1) {
    const row = grid[r] ?? [];
    const rawNum = cell(row, col('num'));
    const num = cleanNum(rawNum);
    const name = cell(row, col('name'));
    if (!num || !name) continue;
    // the second block's rows leave a column empty
    const isPhaseNum = /^\d+$/.test(num);
    if (!isPhaseNum && !/^\d+\.\d+$/.test(num)) {
      // First non-numeric "number" is the lower "Gantt Timeline" block header — stop.
      break;
    }

    const rawDur = Number(cell(row, col('dur')) || 0);
    // Phase-numbered rows ("1", "2") may have no duration of their own — they
    // become summaries whose span the engine derives from the sub-rows. Leaf
    // rows without a duration default to 1 day; count them and say it once.
    if (!(rawDur >= 1) && !isPhaseNum) noDur += 1;
    const dur = Math.max(1, Math.round(rawDur || 1));

    const startCol = cell(row, col('off'));
    const offRes = parseStartOffset(startCol, refYear);
    if (offRes.date) parsedDates.push(offRes.date);
    if (offRes.note) skipped.push(`Row ${num}: ${offRes.note}`);

    // Parse "Finish Month" date column — same "d-Mmm-yy" format as start,
    // but also accept Excel serial / ISO for backward compatibility.
    const finishRaw = cell(row, col('planend'));
    const peTry = parseStartDate(finishRaw, refYear);
    const peIso = peTry || (tryParseDate(finishRaw) ? localIso(tryParseDate(finishRaw)!) : '');
    addNode(num, name, dur, cell(row, col('dep')), cell(row, col('status')), cell(row, col('rem')), offRes.off, peIso, offRes.date, rawNum);
    if (isPhaseNum) phases += 1;
    else tasks += 1;
  }

  if (noDur > 0) skipped.push(`${noDur} row(s) had no duration — defaulted to 1 day`);

  // Earliest parsed date becomes the project start so offsets are relative to reality.
  const earliest = parsedDates.length > 0
    ? parsedDates.slice().sort().slice(0, 1)[0]
    : null;
  const finalProjStart = projStart || earliest;

  // Second pass: compute day-offsets for nodes whose Start Month parsed as a date.
  if (finalProjStart) {
    const [pY, pM, pD] = finalProjStart.split('-').map(Number);
    const p0 = Date.UTC(pY, pM - 1, pD);
    for (const p of pending) {
      if (p.startDate) {
        const [y, m, d] = p.startDate.split('-').map(Number);
        const ms = Date.UTC(y, m - 1, d);
        p.node.off = Math.max(0, Math.round((ms - p0) / 86400000));
      }
    }
  }

  return { roots, phases, tasks, skipped, projStart: finalProjStart };
}
