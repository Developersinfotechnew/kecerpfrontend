/**
 * Excel import for the planner — reads the client's own L1/L2 schedule files
 * ("Project Schedule, L1/L2") and turns them into the live task tree.
 *
 * The tree comes from the sheet's OWN structure, in order of trust:
 *  1. the row's Excel outline level (row indent), when the file carries it;
 *  2. the task cell's text-alignment indent, when the file carries it;
 *  3. the displayed WBS numbers themselves — the client's L2 file has NO
 *     indentation at all (outlineLevel=0, indent=0), so the numbers ARE the
 *     structure. The client numbers each group with a flat SEQUENTIAL
 *     counter, and General cells drop the trailing zero: task #50 of a
 *     3-decimal counter reads "10.05" but means "10.050", so "10.051" is
 *     task #51 — its SIBLING, not a child. A row opens a children group
 *     only when its NEXT number starts uneven under it: the next number
 *     refines this row's digits AND is not a uniform continuation of the
 *     step that brought us here (3.05 -> 3.06 -> 3.0601: +0.01 then
 *     +0.0001, so 3.06 owns 3.0601...; 10.182 -> 10.02 -> 10.02001, so
 *     10.02 owns 10.02001...; 10.049 -> 10.05 -> 10.051 is +0.001 twice,
 *     so 10.05 is just task #50 mid-run, a leaf). Every other row is a
 *     leaf that attaches to the most recent group header above it (or to
 *     the phase when no header is open) — a whole flat counter run stays
 *     one sibling set under its single header.
 *
 * Display shows each number the way ITS OWN cell shows it: a fixed-decimal
 * format (0.0000_ ) pads the value ("3.061" -> "3.0610"); General shows the
 * de-noised double ("10.020009999..." -> "10.02001", "10.020001" stays
 * "10.020001"). A row never changes digits to fit the file's other rows.
 *
 * Dependencies are written "<number> - FS" and are resolved back to the tree
 * by value after the whole sheet has been walked, so forward references and
 * mixed-width references both link. Status maps to progress (Completed =
 * 100, In Progress = 50, Pending = 0); Remarks is kept on the task.
 */
import { PTask, newTask } from './engine';
import { tryParseDate } from '../xlsx-parse';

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
 * writer dumps the stored doubles — 10.02001 is physically
 * 10.020009999999999, and 3.0610 arrives as the double 3.061 (a double
 * cannot hold trailing zeros). Anything past 6 decimal places is float noise
 * (the client's WBS tops out at 6 digits), so round to 6; shorter decimals
 * stay verbatim.
 */
const wbsClean = (s: string): string => {
  const m = /^-?\d+(\.\d+)?$/.exec(s.trim());
  if (!m) return s.trim();
  if ((m[1] ?? '').length <= 6) return m[0];
  return String(Math.round(Number(m[0]) * 1e6) / 1e6);
};

/**
 * Normalise a WBS number (task column or a dependency reference). Numeric
 * cells denoise via `wbsClean`; non-numeric text keeps its segments,
 * stripping leading-zero padding per segment only.
 */
const cleanNum = (s: string): string => {
  const t = s.trim();
  if (/^-?\d+(\.\d+)?$/.test(t)) {
    return wbsClean(t);
  }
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
 * imported as a leaf that keeps that duration (the client's L1 "Overall"
 * style); the engine only recomputes a duration when the node actually has
 * children. A second header block (the sheet's lower "Gantt Timeline" table)
 * ends the run.
 */
export interface ImportMeta {
  /** Row outline level (Excel row indent) per grid row; null = none. */
  outline?: (number | null)[];
  /** Per-cell style index per grid row; feeds `indentFor` / `decimalsFor`. */
  styles?: (number | null)[][];
  /** (style index) → text-alignment indent, or null. */
  indentFor?: ((si: number) => number | null) | null;
  /** (style index) → fixed decimals of the cell's number format, or null. */
  decimalsFor?: ((si: number) => number | null) | null;
}

export function importScheduleGrid(grid: string[][], meta?: ImportMeta): ImportResult {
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
  const numCol = col('num');

  const roots: PTask[] = [];
  /** Display string -> first node shown that way (text-WBS dependency fallback). */
  const byDisplay = new Map<string, PTask>();
  /** De-noised value -> every node carrying it, in sheet order. */
  const byValue = new Map<number, PTask[]>();
  /**
   * Number-mode rows in sheet order. Parenting is deferred to the post-walk
   * pass below, because "does this row have children" depends on the width
   * of the row that follows: a uniform counter stays a leaf (10.049 -> 10.05
   * -> 10.051 all read 3 decimals, so "10.05" is just task #50 with no
   * children), while a step into a finer width opens a group (3.06 -> 3.0601
   * goes 2 -> 4; 10.02 -> 10.02001 goes 2 -> 5). The post-walk pass recovers
   * each row's true decimal width from its uniform-step run, then nests a row
   * under the nearest preceding row with a strictly smaller width.
   */
  const numRows: { node: PTask; micro: number; num: string }[] = [];
  const rowIndexOf = new Map<PTask, number>();
  /** Dependencies, resolved by value after the whole sheet is walked. */
  const deps: { node: PTask; refs: string[]; row: number }[] = [];

  /** Index a freshly created row for parenting + dependency resolution. */
  const registerRow = (n: PTask, displayNum: string, rowIdx: number): void => {
    const vkey = Math.round(Number(displayNum) * 1e6);
    if (Number.isFinite(vkey)) {
      const list = byValue.get(vkey);
      if (list) list.push(n);
      else byValue.set(vkey, [n]);
    }
    if (!byDisplay.has(displayNum)) byDisplay.set(displayNum, n);
    rowIndexOf.set(n, rowIdx);
  };

  interface PendingNode {
    node: PTask;
    startDate: string | null;
  }
  const pending: PendingNode[] = [];

  // The sheet's OWN indentation, when it exists: the Excel row outline level,
  // falling back to the number cell's text-alignment indent. Authoritative
  // over the numbers — a file that indents its rows is indented on purpose.
  const rowIndentAt = (r: number): number | null => {
    const o = meta?.outline?.[r];
    if (o !== null && o !== undefined && Number.isFinite(o)) return Math.round(o);
    const si = meta?.styles?.[r]?.[numCol] ?? null;
    if (si !== null) {
      const f = meta?.indentFor;
      if (f) {
        const ind = f(si);
        if (ind !== null && ind > 0) return ind;
      }
    }
    return null;
  };
  const useIndent = meta ? grid.some((_, r) => rowIndentAt(r) !== null) : false;
  /** Open-ancestor stack for indent mode: [ {level, node}, … ]. */
  const stack: { level: number; node: PTask }[] = [];
  /** Rows carrying no indent signal inherit the depth of the row above. */
  let lastLevel = 0;

  /**
   * The task number exactly as this cell displays it: the stored value under
   * the cell's own number format (a "0.0000_ " WBS column shows 3.061 as
   * "3.0610"; General shows 10.02001 as "10.02001" and keeps 10.020001 as
   * "10.020001"). Whatever Excel shows, the planner shows.
   */
  const numDisplay = (raw: string, r: number): string => {
    if (!raw.trim()) return '';
    const v = Number(raw);
    if (!Number.isFinite(v)) return cleanNum(raw); // text WBS: keep verbatim
    const si = meta?.styles?.[r]?.[numCol] ?? null;
    const d = si !== null ? (meta?.decimalsFor?.(si) ?? null) : null;
    const clean = Math.round(v * 1e6) / 1e6;
    if (d === null) return String(clean);
    return clean.toFixed(Math.min(d, 6));
  };

  const addNode = (num: string, name: string, dur: number, depRaw: string, status: string, rem: string, off: number, peRaw: string, startIso: string | null, lvl: number | null, r: number): void => {
    const node = newTask(name, dur, statusToPct(status));
    // The sheet's own task number in the form its cell displays: the display
    // WBS keeps it instead of the engine's positional walk number.
    node.no = num;
    node.rem = rem;
    if (off > 0 && !startIso) node.off = off;
    const peDate = tryParseDate(peRaw);
    if (peDate) node.pe = localIso(peDate);
    node.pred = [];
    deps.push({ node, refs: depKeys(depRaw), row: r });

    if (lvl !== null) {
      // Indentation mode: the parent is the last row whose indent is
      // strictly smaller — exactly how the sheet indents its rows.
      while (stack.length > 0 && stack[stack.length - 1].level >= lvl) stack.pop();
      const parent = stack.length > 0 ? stack[stack.length - 1].node : null;
      node.parent = parent;
      if (parent) parent.kids.push(node);
      else roots.push(node);
      stack.push({ level: lvl, node });
      pending.push({ node, startDate: startIso });
      registerRow(node, num, r);
      return;
    }

    // Displayed-number mode (the client's L2 file carries no indentation):
    // structure comes entirely from the numbers. Record the row here and defer
    // parenting to the post-walk pass below, which decides from each row's
    // step IN and step OUT whether it opens a group.
    const micro = Math.round(Number(num) * 1e6);
    numRows.push({ node, micro: Number.isFinite(micro) ? micro : -1, num });
    pending.push({ node, startDate: startIso });
    registerRow(node, num, r);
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
    const rawNum = cell(row, numCol);
    const num = numDisplay(rawNum, r);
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
    // In indentation mode every row resolves to a level; a row with no
    // explicit signal stays at the depth of the row above it. Without
    // indentation level stays null and the number-depth walk drives the tree.
    let lvl: number | null = null;
    if (useIndent) {
      lvl = rowIndentAt(r) ?? lastLevel;
      lastLevel = lvl;
    }
    addNode(num, name, dur, cell(row, col('dep')), cell(row, col('status')), cell(row, col('rem')), offRes.off, peIso, offRes.date, lvl, r);
    if (isPhaseNum) phases += 1;
    else tasks += 1;
  }

  if (noDur > 0) skipped.push(`${noDur} row(s) had no duration — defaulted to 1 day`);

  // Number-mode parenting (only when the sheet carries no indentation). The
  // structure comes entirely from the numbers. Two facts about the client's
  // sheet: (a) a running counter keeps one decimal width per run, and General-
  // format cells drop that width's trailing zeros (task #50 shows "10.05",
  // really 10.050); (b) a row owns children only when the NEXT row drops into
  // a finer width. So recover each row's true width from its uniform-step run,
  // then nest a row under the nearest preceding row with a strictly smaller
  // width. "10.050"/"10.051" share width 3 -> siblings; "10.02"(w2)->"10.02001"
  // (w5) and "3.06"(w2)->"3.0601"(w4) nest.
  if (!useIndent && numRows.length > 0) {
    const n = numRows.length;
    const finite = (i: number): boolean => numRows[i].micro >= 0;
    const visDec = (i: number): number => {
      const m = /\.(\d+)$/.exec(numRows[i].num);
      return m ? m[1].length : 0;
    };
    // Step into row i from its predecessor, in micro-units (-1 when unknown).
    const stepInto = new Array<number>(n).fill(-1);
    for (let i = 1; i < n; i += 1) {
      if (finite(i) && finite(i - 1)) stepInto[i] = Math.abs(numRows[i].micro - numRows[i - 1].micro);
    }
    // True width of a row = the max visible-decimals across its uniform-step
    // run (recovery for dropped trailing zeros). A run is a maximal stretch of
    // equal stepInto.
    const trueW = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i += 1) {
      const base = stepInto[i];
      let j = i;
      while (j + 1 < n && stepInto[j + 1] === base && base >= 0) j += 1;
      let mx = visDec(i);
      for (let k = i; k <= j; k += 1) mx = Math.max(mx, visDec(k));
      for (let k = i; k <= j; k += 1) trueW[k] = mx;
      i = j;
    }
    // Monotonic stack: the parent is the nearest preceding row whose true
    // width is strictly smaller. Keeps widths increasing down the stack, so a
    // same-width sibling never parents the next row.
    const open: number[] = [];
    for (let i = 0; i < n; i += 1) {
      const w = trueW[i];
      while (open.length > 0 && trueW[open[open.length - 1]] >= w) open.pop();
      const node = numRows[i].node;
      if (open.length > 0) {
        const par = numRows[open[open.length - 1]].node;
        node.parent = par;
        par.kids.push(node);
      } else {
        node.parent = null;
        roots.push(node);
      }
      open.push(i);
    }
  }

  // Earliest parsed date becomes the project start so offsets are relative to reality.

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

  // Third pass: wire the dependencies now that every row has been seen.
  // A reference is the sheet's task number; match by value (so a mixed-width
  // "10.021" links to a "10.0210" row), preferring the most recent row
  // written BEFORE the referrer, never the referrer itself.
  for (const d of deps) {
    d.node.pred = d.refs
      .map((ref) => {
        const vkey = Math.round(Number(ref) * 1e6);
        if (!Number.isFinite(vkey)) {
          const hit = byDisplay.get(ref);
          return hit && hit !== d.node ? hit.id : undefined;
        }
        const rows = byValue.get(vkey);
        if (!rows || rows.length === 0) return undefined;
        const prior = rows.filter((x) => (rowIndexOf.get(x) ?? -1) < d.row);
        const pick = prior.length > 0 ? prior[prior.length - 1] : rows.find((x) => x !== d.node);
        return pick ? pick.id : undefined;
      })
      .filter((x): x is number => x !== undefined);
  }

  return { roots, phases, tasks, skipped, projStart: finalProjStart };
}
