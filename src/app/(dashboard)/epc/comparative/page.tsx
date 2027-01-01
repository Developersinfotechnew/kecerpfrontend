'use client';

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useSearchParams } from 'next/navigation';

import { RecordForm } from '@/components/RecordForm';
import { TermsEditor } from '@/components/TermsEditor';
import { RFQ_DEFAULT_TERMS, RfqFormBody, checkRfqIndentQty, type RfqSupplierRow, type RfqTermRow } from '@/components/RfqFormBody';
import { BOQ_KEY, IND_KEY, counts, fmtDay, inr, isoDay, linesOf, qtyf } from '@/components/IndentDialog';
import {
  Button, Chip, DataTable, Notice, PageHead, Panel, type ChipTone,
} from '@/components/ui';
import { toast } from '@/components/toast';
import {
  AWD_KEY, CST_KEY, awardedTotal, awardsOf, clearChecks, commStats, criteriaOf,
  defaultCriteria, decisionsOf, isCleared, isSkipped, lowestOf, marksOf, qrate,
  remarksOf, supplierContact, suppliersOf, termsOf, techResult, techScore, techState, viewOf,
  type ClearCheck, type CstCriterion, type MarkValue, type RfqView, type SupplierStats,
} from '@/lib/comparative';
import { lineRate } from '@/lib/boq-price';
import { buildL1PoDraft, poDraftData, type L1PoDraft } from '@/lib/po-draft';
import { openPrintReport } from '@/lib/print-report';
import { projects, records } from '@/lib/services';
import { parseXlsxGrid } from '@/lib/xlsx-parse';
import { useSession } from '@/app/session';
import type { FileValue, RecordRow, RecordType } from '@/lib/types';

/**
 * Comparative statement — the client's "BOQ Indent Desk" two-stage comparison
 * of an RFQ's quotations, ported onto the live registers:
 *
 *   1. Technical evaluation: marks against weighted criteria, a recorded
 *      decision per supplier, then a named clearance. Everything locks.
 *   2. Commercial comparison: only the qualified suppliers, ranked on the
 *      landed total (basic + GST + freight), with L1/L2 and per-item awards.
 *
 * Nothing is stored as a snapshot: the numbers are derived from
 * rfq_registers (suppliers + terms), rfq_quotes (the rates) and the
 * comparative_statements row (marks, decisions, clearance). award_lines
 * carry the awarded vendor and rate — exactly what the PO module inherits.
 * The print formats and CSV exports mirror the desk's print-and-export tab.
 */

const RFQ_KEY = 'rfq_registers';
const QUOTE_KEY = 'rfq_quotes';
const PO_KEY = 'purchase_orders';

const RFQ_STATUSES = [
  'Not yet issued', 'RFQ issued', 'Awaiting offers', 'Offers received',
  'Technical evaluation', 'Commercial evaluation', 'PO placed', 'Awarded', 'Closed',
];

const RFQ_STATUS_TONE: Record<string, ChipTone> = {
  'Not yet issued': 'mute',
  'RFQ issued': 'info',
  'Awaiting offers': 'warn',
  'Offers received': 'warn',
  'Technical evaluation': 'warn',
  'Commercial evaluation': 'warn',
  'PO placed': 'ok',
  // 6.2: the RFQ shows Awarded once the L1 PO is issued.
  Awarded: 'ok',
  Closed: 'ok',
};

const TECH_TONE: Record<string, ChipTone> = {
  Cleared: 'ok',
  Skipped: 'info',
  'In evaluation': 'warn',
  'Not started': 'mute',
};

const INP = 'mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none';
const INP_STYLE: CSSProperties = { border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' };
const CELL_BORDER: CSSProperties = { border: '1px solid var(--line)' };
const TH: CSSProperties = { border: '1px solid var(--line)', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.04em', fontSize: 11, fontWeight: 600 };
const TH_STYLE: CSSProperties = { ...TH, background: 'var(--panel-2)' };
const TERM_INPUT: CSSProperties = { ...INP_STYLE, width: 92, marginTop: 0, padding: '3px 6px' };

/** The RFQ page's Vendor quotations buttons deep-link here (?rfq= the
 *  register's ref, ?view= tech|comm). Once the registers are in, open that
 *  RFQ on the requested view; a plain visit (?-less) leaves the module's
 *  own selection alone. The applied ref keeps later reloads (post-save)
 *  from overwriting a manual choice. Suspense-wrapped: useSearchParams is
 *  not safe during static pre-render. */
function RfqUrlSync({ rfqs, loading, onOpen }: {
  rfqs: RecordRow[];
  loading: boolean;
  onOpen: (id: string, comm: boolean) => void;
}) {
  const searchParams = useSearchParams();
  const applied = useRef(false);
  useEffect(() => {
    if (applied.current || loading || rfqs.length === 0) return;
    const f = searchParams.get('rfq');
    const v = searchParams.get('view');
    if (!f && !v) return;
    const target = (f ? rfqs.find((r) => r.ref === f) : undefined) ?? rfqs[0];
    if (!target) return;
    applied.current = true;
    onOpen(target.id, v === 'comm');
  }, [loading, rfqs, searchParams, onOpen]);
  return null;
}

/** Today as YYYY-MM-DD from LOCAL date pieces. toISOString() is UTC: at
 *  UTC+5:30 the first 5:30 of the morning would report yesterday. */
function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addDaysIso(base: string, days: number): string {
  const d = new Date(`${base}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The engine answers a bad field with "Record failed validation" and the real
 * reason in `details`, keyed by field. Showing only the headline reads as a
 * dead button; spell out the named fields so the operator can act on it.
 */
function saveError(e: unknown, fallback: string): string {
  const details = (e as { details?: unknown })?.details;
  if (details && typeof details === 'object' && !Array.isArray(details)) {
    const parts = Object.entries(details as Record<string, unknown>)
      .map(([k, v]) => `${k}: ${String(v)}`);
    if (parts.length > 0) return parts.join(' · ');
  }
  return e instanceof Error && e.message ? e.message : fallback;
}

/** The desk's date format, dd-mm-yyyy: the `rfqDate` field is free text and
 *  prints exactly as the operator typed it — no ISO conversion. */
function todayDmy(): string {
  const d = new Date();
  return String(d.getDate()).padStart(2, '0') + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getFullYear());
}

/** Same escaping as the BOQ Indent Desk's CSV download. */
function downloadCsv(name: string, rows: (string | number)[][]): void {
  const csv = rows
    .map((r) =>
      r
        .map((c) => {
          const s = String(c ?? '');
          return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(','),
    )
    .join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** RFC-4180 CSV, the same grid shape parseXlsxGrid returns. */
function parseCsvText(text: string): string[][] {
  const grid: string[][] = [];
  let cell = '';
  let row: string[] = [];
  let inQ = false;
  const first = text.split('\n')[0] ?? '';
  const tabs = first.split('\t').length;
  const commas = first.split(',').length;
  const semis = first.split(';').length;
  const delim = tabs > semis && tabs > commas ? '\t' : semis > commas ? ';' : ',';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQ = false;
      } else cell += c;
      continue;
    }
    if (c === '"') {
      inQ = true;
      continue;
    }
    if (c === delim) {
      row.push(cell);
      cell = '';
      continue;
    }
    if (c === '\n') {
      row.push(cell);
      grid.push(row);
      row = [];
      cell = '';
      continue;
    }
    if (c === '\r') continue;
    cell += c;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    grid.push(row);
  }
  return grid.filter((r) => r.some((c) => c.trim() !== ''));
}

type CstTable = Array<Record<string, unknown>>;

function asRows(v: unknown): CstTable {
  if (!Array.isArray(v)) return [];
  return v.filter((r): r is Record<string, unknown> => r !== null && typeof r === 'object' && !Array.isArray(r));
}

function mergeMark(rows: unknown, s: string, c: string, v: MarkValue | null): unknown {
  const list = asRows(rows);
  const i = list.findIndex((r) => String(r.s ?? '') === s && String(r.c ?? '') === c);
  if (v === null) {
    if (i >= 0) list.splice(i, 1);
  } else if (i >= 0) {
    list[i] = { s, c, v };
  } else {
    list.push({ s, c, v });
  }
  return list;
}

function mergeDecide(rows: unknown, s: string, decision: string, remark: string): unknown {
  const list = asRows(rows);
  const i = list.findIndex((r) => String(r.supplier ?? '') === s);
  const entry = { supplier: s, decision, remark };
  if (i >= 0) list[i] = entry;
  else list.push(entry);
  return list;
}

function mergeTerm(rows: unknown, s: string, key: string, value: string): unknown {
  const list = asRows(rows);
  const i = list.findIndex((r) => String(r.s ?? '') === s);
  if (i >= 0) list[i] = { ...list[i], [key]: value };
  else list.push({ s, [key]: value });
  return list;
}

/** The L1 supplier of a stats map, or null when nobody quoted every item. */
function l1Of(stats: Map<string, SupplierStats>): string | null {
  const hit = [...stats.entries()].find(([, x]) => x.rank === 1);
  return hit ? hit[0] : null;
}

export default function EpcComparativePage() {
  const { can } = useSession();
  const mayCreate = can('procurement:create');
  const mayBoq = can('boq:update');

  const [tab, setTab] = useState<'cst' | 'rfq'>('cst');

  /* registers */
  const [rfqs, setRfqs] = useState<RecordRow[]>([]);
  const [quotes, setQuotes] = useState<RecordRow[]>([]);
  const [boq, setBoq] = useState<RecordRow[]>([]);
  const [indents, setIndents] = useState<RecordRow[]>([]);
  const [csts, setCsts] = useState<RecordRow[]>([]);
  const [awards, setAwards] = useState<RecordRow[]>([]);
  /* 3.1: the Purchase order tab — existing POs feed the PO-number series;
     the project names are the delivery-site fallback when the RFQ carries
     no site of its own. */
  const [pos, setPos] = useState<RecordRow[]>([]);
  const [poType, setPoType] = useState<RecordType | null>(null);
  const [projectSites, setProjectSites] = useState<string[]>([]);
  /* 4.1: the vendor master — the draft lifts the vendor's GSTIN and
     registered address onto the PO. */
  const [vendors, setVendors] = useState<RecordRow[]>([]);
  /* The L1 draft modal: the record form opens pre-filled from the RFQ. */
  const [poDraft, setPoDraft] = useState<L1PoDraft | null>(null);
  /* 5.2/5.3(e): the saved default terms (company_profile.defaultTerms) —
     a new PO draft starts from them; the nine standard terms otherwise. */
  const [defaultTerms, setDefaultTerms] = useState('');
  const [defaultTermsBusy, setDefaultTermsBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The RFQ's first statement before its row exists in the register: cell
   *  edits render off this draft and the debounced push creates the record. */
  const [pendingCst, setPendingCst] = useState<Record<string, unknown> | null>(null);
  const [pendingBusy, setPendingBusy] = useState(false);
  const pushTimer = useRef<number | null>(null);

  /* the selected RFQ and its statement */
  const [selId, setSelId] = useState('');
  const [cstView, setCstView] = useState<'tech' | 'comm'>('tech');

  /* RFQ form (create / edit items, suppliers, terms) */
  const [rfqForm, setRfqForm] = useState<RecordRow | 'new' | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [formErr, setFormErr] = useState('');
  const [fItem, setFItem] = useState('');
  const [fPrRef, setFPrRef] = useState('');
  const [fDueDate, setFDueDate] = useState('');
  const [fVendorsInvited, setFVendorsInvited] = useState('0');
  const [fRemarks, setFRemarks] = useState('');
  const [fStatus, setFStatus] = useState('Not yet issued');
  const [fLines, setFLines] = useState<Record<string, string>>({});
  const [fFilter, setFFilter] = useState('');
  /* The desk's New RFQ dialog head fields: date, delivery site, subject and
     the terms printed on the RFQ. */
  const [fRfqDate, setFRfqDate] = useState('');
  const [fDeliverySite, setFDeliverySite] = useState('');
  const [fSubject, setFSubject] = useState('');
  const [fRfqTerms, setFRfqTerms] = useState(RFQ_DEFAULT_TERMS);
  const [supList, setSupList] = useState<RfqSupplierRow[]>([]);
  const [termRows, setTermRows] = useState<Record<string, RfqTermRow>>({});
  /* RFQ attachments (the register's `files` field) and the upload section's
     last error, cleared on the next successful batch. */
  const [rfqFiles, setRfqFiles] = useState<FileValue[]>([]);
  const [rfqFilesErr, setRfqFilesErr] = useState('');

  /* rate entry: the grid, the paste box and the sheet import */
  const [rateDraft, setRateDraft] = useState<Record<string, Record<string, string>>>({});
  const [pasteSup, setPasteSup] = useState('');
  const [pasteText, setPasteText] = useState('');
  const importRef = useRef<HTMLInputElement>(null);

  const boqByRef = useMemo(() => new Map(boq.map((b) => [b.ref, b])), [boq]);

  /* The same indent balance the RFQ form body prefills from. */
  const indented = useMemo(() => {
    const byRef = new Map<string, number>();
    for (const p of indents) {
      if (!counts(p)) continue;
      for (const l of linesOf(p)) byRef.set(l.boqRef, (byRef.get(l.boqRef) ?? 0) + l.qty);
    }
    return byRef;
  }, [indents]);

  /* Live selections for the form body's footer. */
  const [nSel, selValue] = useMemo(() => {
    let n = 0;
    let t = 0;
    for (const [ref, v] of Object.entries(fLines)) {
      const qn = Number(v) || 0;
      if (qn <= 0) continue;
      n += 1;
      t += qn * lineRate(boqByRef.get(ref));
    }
    return [n, t];
  }, [fLines, boqByRef]);

  /* ------------------------------------------------------------------ */
  /*  Load                                                               */
  /* ------------------------------------------------------------------ */

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const failed: string[] = [];
    try {
      setRfqs((await records.list(RFQ_KEY, { limit: 500 })).items);
    } catch (err) {
      failed.push(`RFQ register — ${err instanceof Error ? err.message : 'could not load'} — if the register is missing, restart the backend so the catalogue sync seeds it`);
    }
    try {
      setQuotes((await records.list(QUOTE_KEY, { limit: 500 })).items);
    } catch {
      setQuotes([]);
    }
    try {
      const [bPage, iPage] = await Promise.all([
        records.list(BOQ_KEY, { limit: 500 }),
        records.list(IND_KEY, { limit: 500 }),
      ]);
      setBoq(bPage.items);
      setIndents(iPage.items);
    } catch {
      setBoq([]);
      setIndents([]);
    }
    try {
      setCsts((await records.list(CST_KEY, { limit: 500 })).items);
    } catch (err) {
      failed.push(`Statements — ${err instanceof Error ? err.message : 'could not load'} — if the register is missing, restart the backend so the catalogue sync seeds it`);
    }
    try {
      setAwards((await records.list(AWD_KEY, { limit: 500 })).items);
    } catch {
      setAwards([]);
    }
    /* 3.1: the PO-number series counts from the existing purchase orders, and
       the delivery-site fallback pulls from the project list. A failure here
       must not blank the statement: the PO tab degrades to an editable number. */
    try {
      const [poTypeRes, poPage] = await Promise.all([
        records.type(PO_KEY),
        records.list(PO_KEY, { limit: 500 }),
      ]);
      setPoType(poTypeRes);
      setPos(poPage.items);
    } catch {
      setPos([]);
    }
    try {
      const stages = await projects.list({ kind: 'stage' });
      const names = new Set<string>();
      for (const p of stages) if (String(p.name ?? '').trim()) names.add(String(p.name).trim());
      setProjectSites([...names]);
    } catch {
      setProjectSites([]);
    }
    /* 4.1: the vendor master feeds the draft's GSTIN and registered
       address. The company GSTIN (printed on every PO) lives on the
       boq-indent desk's Print and export tab. */
    try {
      setVendors((await records.list('vendor_master', { limit: 500 })).items);
    } catch {
      setVendors([]);
    }
    /* 5.2/5.3(e): the default terms — read off the one company_profile
       row; written only from a PO draft's clause editor. */
    try {
      const cp = (await records.list('company_profile', { limit: 1 })).items;
      setDefaultTerms(String(cp[0]?.data.defaultTerms ?? '').trim());
    } catch {
      setDefaultTerms('');
    }
    if (failed.length > 0) setError(failed.join(' · '));
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /* ------------------------------------------------------------------ */
  /*  The selected RFQ's live view                                       */
  /* ------------------------------------------------------------------ */

  const rfq = useMemo(() => rfqs.find((r) => r.id === selId) ?? null, [rfqs, selId]);
  const cstRow = useMemo(
    () => (rfq ? csts.find((c) => String(c.data.rfqRef ?? '') === rfq.ref) : undefined),
    [csts, rfq],
  );
  /** RFQ-scoped view of the pending draft, so switching RFQs mid-flight
   *  can't leak one statement's draft into another's first row. */
  const pendingDraft = pendingCst && rfq && String(pendingCst.rfqRef ?? '') === rfq.ref ? pendingCst : null;
  const view = useMemo(() => {
    if (!rfq) return null;
    // Until the first save creates the server row, the pending draft (RFQ-
    // scoped, so switching RFQs can't carry one statement into another)
    // drives the view: marks, decisions and the recommended chips all render
    // off it. An empty-id row stands in so nothing downstream treats it as
    // "no statement yet".
    const cst: RecordRow | undefined =
      cstRow ??
      (pendingDraft
        ? {
            id: '',
            ref: rfq.ref,
            projectId: null,
            data: pendingDraft,
            createdBy: { id: '', email: '', name: '' },
            updatedBy: { id: '', email: '', name: '' },
            createdAt: '',
            updatedAt: '',
          }
        : undefined);
    return viewOf(rfq, quotes, cst);
  }, [rfq, quotes, cstRow, pendingDraft]);
  const viewAwards = useMemo(
    () => (rfq ? awardsOf(awards, rfq.ref) : new Map<string, string>()),
    [awards, rfq],
  );
  const stats = useMemo(
    () => (view ? commStats(view, boqByRef) : new Map<string, SupplierStats>()),
    [view, boqByRef],
  );
  const cleared = view ? isCleared(view.cst) : false;
  const skipped = view ? isSkipped(view.cst) : false;
  /** Commercial is open when the technical stage was cleared OR skipped. */
  const commOpen = cleared || skipped;

  /** Auto-skip the technical stage: the requester asked for commercial
   *  explicitly and no technical marks/decisions exist yet. */
  async function skipStatementFor(r: RecordRow, c?: RecordRow): Promise<void> {
    try {
      if (c) {
        // Patch the loaded data (the engine merges anyway) so a half-written
        // row can't drop fields a concurrent edit just added.
        await records.update(CST_KEY, c.id, { data: { ...c.data, skipTech: true, status: 'Commercial only' } });
      } else {
        await records.create(CST_KEY, {
          data: {
            rfqRef: r.ref,
            rfqNo: String(r.data.item ?? r.ref),
            subject: String(r.data.subject ?? r.data.remarks ?? ''),
            cutoff: 60,
            criteria: defaultCriteria().map((x) => ({ ...x })),
            skipTech: true,
            status: 'Commercial only',
          },
        });
      }
      await records.update(RFQ_KEY, r.id, { data: { status: 'Commercial evaluation' } }).catch(() => undefined);
      await load();
      toast('Technical stage skipped — commercial comparison is open for all invited suppliers.', 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not skip the technical stage', 'warn');
    }
  }

  /** Explicit "Commercial comparison" request (module button or deep link).
   *  Cleared or skipped statements just open; a statement with no technical
   *  marks yet is auto-skipped; a started evaluation keeps the locked panel
   *  with its skip/reopen choices. */
  async function requestComm(): Promise<void> {
    if (!rfq || !view) return;
    setCstView('comm');
    if (isCleared(view.cst) || isSkipped(view.cst)) return;
    if (marksOf(view.cst).size > 0 || decisionsOf(view.cst).size > 0) return;
    void skipStatementFor(rfq, view.cst);
  }

  function selectRfq(id: string, forceComm?: boolean) {
    setSelId(id);
    const r = rfqs.find((x) => x.id === id);
    const c = r ? csts.find((x) => String(x.data.rfqRef ?? '') === r.ref) : undefined;
    setCstView(forceComm === true || isCleared(c) || isSkipped(c) ? 'comm' : 'tech');
    // An explicit commercial request on a statement whose technical stage has
    // not started skips it; the comparison opens for all invited suppliers.
    if (forceComm === true && r && !isCleared(c) && !isSkipped(c)) {
      if (marksOf(c).size === 0 && decisionsOf(c).size === 0) void skipStatementFor(r, c);
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Statement persistence                                              */
  /* ------------------------------------------------------------------ */

  /** Seed a fresh statement's data: the RFQ's own subject when it has one;
   *  remarks on old rows. */
  function seedCst(): Record<string, unknown> {
    if (!rfq) return {};
    return {
      rfqRef: rfq.ref,
      rfqNo: String(rfq.data.item ?? rfq.ref),
      subject: String(rfq.data.subject ?? rfq.data.remarks ?? ''),
      cutoff: 60,
      criteria: defaultCriteria().map((c) => ({ ...c })),
      status: 'In progress',
    };
  }

  /** Cell edits (Yes/No/Ok marks, decisions, remarks): patch the local row
   *  synchronously so the recommended-result chip recomputes on the pick
   *  itself, then persist the latest draft with a debounced background save.
   *  No reload, no unmount, and rapid picks stack instead of clobbering. */
  function commitCst(mut: (d: Record<string, unknown>) => void): void {
    // An existing row: always apply the local patch — the debounced update is
    // idempotent and last-wins, so a pick mid-write must never be dropped (that
    // drop is what kept the recommended-result chip from recomputing).
    // A still-pending row (no server record yet): wait out the in-flight write
    // so a fresh draft can't race the create and lose marks.
    if (!rfq || !view || busy) return;
    if (!cstRow && pendingBusy) return;
    const base: Record<string, unknown> = cstRow
      ? { ...cstRow.data }
      : pendingDraft
        ? { ...pendingDraft }
        : seedCst();
    const draft = structuredClone(base);
    mut(draft);
    if (cstRow) {
      const id = cstRow.id;
      setCsts((rows) => rows.map((r) => (r.id === id ? { ...r, data: draft } : r)));
    } else {
      setPendingCst(draft);
    }
    void pushCst(draft);
  }

  /** Debounced background write. An edit's save never re-fetches the
   *  register — the local state is the source of truth until a macro
   *  transition or page reload pulls fresh data. A failed push is retried
   *  on the next edit; the UI never waits on it. */
  function pushCst(draft: Record<string, unknown>): void {
    if (pushTimer.current !== null) window.clearTimeout(pushTimer.current);
    pushTimer.current = window.setTimeout(async () => {
      pushTimer.current = null;
      setPendingBusy(true);
      try {
        if (cstRow) {
          await records.update(CST_KEY, cstRow.id, { data: draft });
        } else {
          await records.create(CST_KEY, { data: draft });
          setPendingCst(null);
          await load();
        }
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Could not save the statement', 'warn', 8000);
      } finally {
        setPendingBusy(false);
      }
    }, 300);
  }

  /** Macro transitions — clear, skip, unskip, reopen, apply-recommended.
   *  These also rewrite the RFQ register, so { reload: true } refetches
   *  everything. Cell edits use commitCst above and never touch the RFQ
   *  register. */
  async function saveCst(mut: (d: Record<string, unknown>) => void, opts?: { reload?: boolean }): Promise<boolean> {
    if (!rfq || !view || busy || pendingBusy) return false;
    // A cell edit's push is queued — cancel it so it can't overwrite this
    // macro's write a moment later.
    if (pushTimer.current !== null) {
      window.clearTimeout(pushTimer.current);
      pushTimer.current = null;
    }
    setBusy(true);
    const base: Record<string, unknown> = cstRow
      ? { ...cstRow.data }
      : pendingDraft
        ? { ...pendingDraft }
        : seedCst();
    const draft = structuredClone(base);
    mut(draft);
    try {
      if (cstRow) {
        const id = cstRow.id;
        await records.update(CST_KEY, id, { data: draft });
        setCsts((rows) => rows.map((r) => (r.id === id ? { ...r, data: draft } : r)));
      } else {
        // First-ever save: create the row, keep rendering off the draft,
        // then refetch so every register sees the new statement.
        await records.create(CST_KEY, { data: draft });
        setPendingCst(draft);
        await load();
      }
      // Macro transitions (clear / skip) also rewrite the RFQ register, so
      // they refetch everything after the patch lands. The pending branch
      // above already reloaded; no second fetch.
      if (opts?.reload && cstRow) await load();
      return true;
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save the statement', 'warn', 8000);
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** The desk's rule: after clearance the technical inputs are locked; the
   *  sub-views read `cleared` directly. */

  function onCstField(key: string, value: string | boolean): void {
    commitCst((d) => {
      d[key] = value; // clearedBy, clearanceRemark, …
    });
  }

  async function applyRecommended(): Promise<void> {
    if (!view || cleared) return;
    await saveCst((d) => {
      const list = asRows(d.decision);
      // The recommendation is relative: rank the completed suppliers by
      // technical score (Yes=2, Ok=1, No=0) against each other — the lowest
      // is Disqualified, everyone above it is Qualified.
      const ranks = view.sups
        .map((s) => ({ s, score: techScore(view, s) }))
        .filter((x): x is { s: string; score: number } => x.score !== null)
        .sort((a, b) => a.score - b.score);
      const worst = ranks.length > 0 ? ranks[0].score : 0;
      for (const s of view.sups) {
        const res = techResult(view, s);
        const rec =
          res.auto === 'Qualified' ? 'Qualified'
          : res.auto === 'On hold' ? 'Hold'
          : res.auto === 'Disqualified' ? 'Disqualified'
          : '';
        if (!rec) continue;
        const me = ranks.find((x) => x.s === s);
        const i = list.findIndex((r) => String(r.supplier ?? '') === s);
        const cur = i >= 0 ? list[i] : undefined;
        const keep = String(cur?.remark ?? '');
        const bits: string[] = [];
        if (me) bits.push(`Score ${me.score} — ${me.score === worst ? 'lowest of the completed suppliers' : 'above the lowest'}`);
        if (rec === 'Disqualified' && res.fails.length > 0) bits.push(`Answered "No": ${res.fails.join(', ')}`);
        const remark = bits.length > 0 ? keep || bits.join('; ') : keep;
        const entry = { supplier: s, decision: rec, remark };
        if (i >= 0) list[i] = entry;
        else list.push(entry);
      }
      d.decision = list;
    });
  }

  async function clearTech(): Promise<void> {
    if (!view) return;
    const bad = clearChecks(view).filter((c) => !c.ok);
    if (bad.length > 0) {
      toast(`Cannot clear yet: ${bad[0].label}${bad[0].detail ? ` (${bad[0].detail})` : ''}`, 'warn', 10000);
      return;
    }
    const okSave = await saveCst((d) => {
      d.cleared = true;
      d.clearedOn = todayIso();
      d.status = 'Cleared';
    }, { reload: true });
    if (okSave && rfq) {
      await records.update(RFQ_KEY, rfq.id, { data: { status: 'Commercial evaluation' } }).catch(() => undefined);
      setCstView('comm');
      toast('Technical evaluation cleared. Commercial comparison is open.', 'ok');
    }
  }

  /** Some RFQs need no technical evaluation: mark the stage skipped and open
   *  the commercial comparison — every invited supplier is compared on price. */
  async function skipTech(): Promise<void> {
    if (!view) return;
    const okSave = await saveCst((d) => {
      d.skipTech = true;
      d.status = 'Commercial only';
    }, { reload: true });
    if (okSave && rfq) {
      await records.update(RFQ_KEY, rfq.id, { data: { status: 'Commercial evaluation' } }).catch(() => undefined);
      setCstView('comm');
      toast('Technical evaluation skipped. Commercial comparison is open for all invited suppliers.', 'ok');
    }
  }

  /** Undo a skip: back to the technical stage, commercial re-locked. */
  async function unskipTech(): Promise<void> {
    if (!view || !rfq) return;
    const okSave = await saveCst((d) => {
      d.skipTech = false;
      if (!d.cleared) d.status = 'In progress';
    });
    if (okSave) {
      await records.update(RFQ_KEY, rfq.id, { data: { status: 'Offers received' } }).catch(() => undefined);
      setCstView('tech');
      toast('Technical evaluation reopened. Commercial comparison is locked again.', 'ok');
      await load();
    }
  }

  async function reopenTech(): Promise<void> {
    if (!view || !rfq) return;
    if (!window.confirm('Reopen the technical evaluation? Recorded awards for this RFQ will be removed.')) return;
    await saveCst((d) => {
      d.cleared = false;
      d.clearanceRemark = '';
      d.status = 'In progress';
    });
    for (const a of awards) {
      if (String(a.data.rfqRef ?? '') === rfq.ref) {
        await records.remove(AWD_KEY, a.id).catch(() => undefined);
      }
    }
    await records.update(RFQ_KEY, rfq.id, { data: { status: 'Offers received' } }).catch(() => undefined);
    setCstView('tech');
    toast('Technical evaluation reopened. Awards were removed.', 'ok');
    await load();
  }

  /* ------------------------------------------------------------------ */
  /*  Commercial stage actions                                          */
  /* ------------------------------------------------------------------ */

  /** Write one award line (upsert). An empty supplier removes it. */
  async function applyAward(boqRef: string, supplier: string): Promise<void> {
    if (!view || !rfq) return;
    const line = view.lines.find((l) => l.boqRef === boqRef);
    if (!line) return;
    const rate = supplier ? qrate(view, supplier, boqRef) : 0;
    const existing = awards.find(
      (a) => String(a.data.rfqRef ?? '') === rfq.ref && String(a.data.boqRef ?? '') === boqRef,
    );
    const payload: Record<string, unknown> = {
      rfqRef: rfq.ref,
      rfqNo: String(rfq.data.item ?? rfq.ref),
      boqRef,
      item: String(boqByRef.get(boqRef)?.data.description ?? boqRef),
      qty: line.qty,
      vendor: supplier,
      // award_lines.status is required and the engine does NOT apply field
      // defaults on create (only on update), so a missing status 400s with
      // "Record failed validation" — every first award pick used to fail here.
      status: 'Awarded',
    };
    if (supplier && rate > 0) {
      payload.awardedRate = rate;
      payload.amount = Math.round(rate * line.qty * 100) / 100;
    }
    try {
      if (!supplier) {
        if (existing) await records.remove(AWD_KEY, existing.id);
      } else if (existing) {
        await records.update(AWD_KEY, existing.id, { data: payload });
      } else {
        await records.create(AWD_KEY, { data: payload });
      }
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save the award', 'warn');
    }
  }

  async function awardAll(mode: 'lowest' | 'l1'): Promise<void> {
    if (!view || !rfq) return;
    if (!commOpen) {
      toast('Technical stage is pending. Clear it on the technical tab — or skip it — first.', 'warn');
      return;
    }
    const chosen = new Map<string, string>();
    if (mode === 'l1') {
      const l1 = l1Of(stats);
      if (!l1) {
        toast('No supplier quoted every item, so there is no L1 to award everything to.', 'warn', 8000);
        return;
      }
      for (const l of view.lines) {
        if (qrate(view, l1, l.boqRef) > 0) chosen.set(l.boqRef, l1);
      }
    } else {
      for (const l of view.lines) {
        const lo = lowestOf(view, l.boqRef, true);
        if (lo) chosen.set(l.boqRef, lo.supplier);
      }
    }
    if (chosen.size === 0) {
      toast('No qualified supplier has rates to award.', 'warn');
      return;
    }
    await Promise.all([...chosen.entries()].map(([b, s]) => applyAward(b, s)));
    toast(`Awarded ${chosen.size} item(s).`, 'ok');
  }

  /** CR-6: write the awarded supplier's rate back into the BOQ register. */
  async function updateBoqRates(): Promise<void> {
    if (!view || !rfq) return;
    if (!mayBoq) {
      toast('You do not have BOQ update rights.', 'warn');
      return;
    }
    let n = 0;
    for (const l of view.lines) {
      const s = viewAwards.get(l.boqRef);
      if (!s) continue;
      const rate = qrate(view, s, l.boqRef);
      if (!(rate > 0)) continue;
      const bRow = boqByRef.get(l.boqRef);
      if (!bRow) continue;
      try {
        await records.update(BOQ_KEY, bRow.id, { data: { rate: String(Math.round(rate)) } });
        n++;
      } catch {
        // One failed line is reported in the total; the rest stand.
      }
    }
    await load();
    toast(n > 0 ? `Updated ${n} BOQ rate(s) from the awarded quotes.` : 'Award some items first.', n > 0 ? 'ok' : 'warn', 8000);
  }

  /** The PO handoff: one PO per awarded item, writing poRef back. */
  async function createPos(): Promise<void> {
    if (!view || !rfq) return;
    if (!mayCreate) {
      toast('You do not have PO create rights.', 'warn');
      return;
    }
    const missing = awards.filter(
      (a) => String(a.data.rfqRef ?? '') === rfq.ref && !String(a.data.poRef ?? '').trim(),
    );
    if (missing.length === 0) {
      toast('Every awarded item already has a PO reference.', 'warn');
      return;
    }
    let n = 0;
    for (const a of missing) {
      const rate = Number(a.data.awardedRate ?? 0);
      const qty = Number(a.data.qty ?? 0);
      const vendor = String(a.data.vendor ?? '').trim();
      if (!vendor || !(rate > 0)) continue;
      try {
        const created = await records.create(PO_KEY, {
          data: {
            vendor,
            item: String(a.data.item ?? '').trim() || String(a.data.boqRef ?? ''),
            qty,
            rate,
            value: Math.round((rate * qty) / 100000 * 100) / 100, // ₹L
            prRef: String(rfq.data.prRef ?? rfq.ref),
            rfqRef: rfq.ref,
            // purchase_orders requires status + serviceLine and the engine
            // does not auto-fill defaults on create — send them explicitly.
            serviceLine: 'EPC',
            status: 'Draft',
          },
        });
        await records.update(AWD_KEY, a.id, { data: { poRef: created.ref } });
        n++;
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Could not create the PO', 'warn', 10000);
        return;
      }
    }
    await load();
    toast(`Created ${n} PO(s) from ${missing.length} awarded item(s).`, 'ok', 10000);
  }

  /* ------------------------------------------------------------------ */
  /*  3.1 — Create PO to L1: the draft pulled from the RFQ and its       */
  /*        L1 quotation (3.2 field table), opened as a pre-filled       */
  /*        draft on the Purchase order tab's form.                      */
  /* ------------------------------------------------------------------ */

  function openPoDraft(): void {
    if (!view) return;
    const draft = buildL1PoDraft({ rfq: view.rfq, view, stats, boqByRef, projectSites, pos, vendors, defaultTerms });
    if (!draft) {
      toast('No L1 supplier — no vendor has quoted every item on this RFQ.', 'warn', 8000);
      return;
    }
    setPoDraft(draft);
  }


  /** RecordForm hands back { data }; the series number rides on `data.poNo`. */
  async function savePoDraft(body: Record<string, unknown>): Promise<void> {
    const data = (body.data ?? {}) as Record<string, unknown>;
    try {
      await records.create(PO_KEY, { data });
      setPoDraft(null);
      await load();
      toast(`PO ${String(data.poNo ?? 'draft')} drafted from ${poDraft?.sourceRfq ?? 'the RFQ'} — vendor and rates inherited from the L1 quote.`, 'ok', 10000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not create the PO draft', 'warn', 10000);
    }
  }

  /* 5.3(e): "Save these as default terms" — the clause list typed in the
     draft becomes the starting list for every new PO. A $set patch on the
     company_profile row: defaultTerms only; the GSTIN is kept. */
  async function saveDefaultTerms(terms: string): Promise<void> {
    setDefaultTermsBusy(true);
    try {
      const existing = (await records.list('company_profile', { limit: 1 })).items;
      if (existing.length) await records.update('company_profile', existing[0].id, { data: { defaultTerms: terms } });
      else await records.create('company_profile', { data: { company: 'KEC Agritech', defaultTerms: terms } });
      setDefaultTerms(terms);
      toast('Default terms saved — every new PO starts from this list.', 'ok', 6000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save the default terms.', 'warn', 8000);
    } finally {
      setDefaultTermsBusy(false);
    }
  }

  /** GST/freight etc. live on the RFQ (supTerms); the grid edits in place. */
  async function setTerm(s: string, key: 'pay' | 'days' | 'valid' | 'gst' | 'freight', value: string): Promise<void> {
    if (!rfq) return;
    try {
      const next = mergeTerm(asRows(rfq.data.supTerms), s, key, value);
      await records.update(RFQ_KEY, rfq.id, { data: { supTerms: next } });
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save the terms', 'warn');
    }
  }

  /* ------------------------------------------------------------------ */
  /*  RFQ form: open / save                                              */
  /* ------------------------------------------------------------------ */

  function nextRfqNo(): string {
    let mx = 0;
    for (const r of rfqs) {
      const m = /(\d+)$/.exec(String(r.data.item ?? ''));
      if (m) mx = Math.max(mx, Number(m[1]));
    }
    return `RFQ-${new Date().getFullYear()}-${String(mx + 1).padStart(3, '0')}`;
  }

  function openRfqForm(row: RecordRow | 'new') {
    setRfqForm(row);
    setFormErr('');
    setFFilter('');
    setRateDraft({});
    setPasteSup('');
    setPasteText('');
    if (row === 'new') {
      setFItem(nextRfqNo());
      setFPrRef('');
      // Desk defaults: a seven-day quotation window, today's date (dd-mm-yyyy
      // text), the standard terms printed on every RFQ.
      setFDueDate(addDaysIso(todayIso(), 7));
      setFRfqDate(todayDmy());
      setFDeliverySite('');
      setFSubject('');
      setFRfqTerms(RFQ_DEFAULT_TERMS);
      setFVendorsInvited('0');
      setFRemarks('');
      setFStatus('Not yet issued');
      setFLines({});
      setSupList([]);
      setTermRows({});
      setRfqFiles([]);
      setRfqFilesErr('');
      return;
    }
    setFItem(String(row.data.item ?? ''));
    setFPrRef(String(row.data.prRef ?? ''));
    setFDueDate(isoDay(row.data.dueDate));
    setFVendorsInvited(String(row.data.vendorsInvited ?? '0'));
    setFRemarks(String(row.data.remarks ?? ''));
    setFStatus(String(row.data.status ?? 'Not yet issued'));
    setFRfqDate(String(row.data.rfqDate ?? ''));
    setFDeliverySite(String(row.data.deliverySite ?? ''));
    setFSubject(String(row.data.subject ?? ''));
    setFRfqTerms(String(row.data.rfqTerms ?? RFQ_DEFAULT_TERMS));
    const init: Record<string, string> = {};
    for (const l of linesOf(row)) init[l.boqRef] = String(l.qty);
    setFLines(init);
    // Suppliers and terms back into the editors.
    const ss = suppliersOf(row);
    setSupList(ss.map((s) => {
      const c = supplierContact(row, s);
      return { name: s, contact: c.contact, phone: c.phone, email: c.email, gst: c.gst };
    }));
    const tt = termsOf(row);
    const initTerms: Record<string, RfqTermRow> = {};
    for (const [s, t] of tt) initTerms[s] = { pay: t.pay ?? '', days: t.days ?? '', valid: t.valid ?? '', gst: t.gst ?? '', freight: t.freight ?? '' };
    setTermRows(initTerms);
    // Attachments back into the upload section; legacy rows have no key.
    const fl = Array.isArray(row.data.files) ? row.data.files : [];
    setRfqFiles(fl.filter((x): x is FileValue => !!x && typeof x === 'object' && 'url' in x && 'name' in x));
    setRfqFilesErr('');
  }

  async function saveRfq(): Promise<void> {
    if (!mayCreate) {
      setFormErr('You do not have procurement create rights for RFQs.');
      return;
    }
    const outLines = Object.entries(fLines)
      .map(([boqRef, v]) => ({ boqRef, qty: Number(v) || 0 }))
      .filter((l) => l.qty > 0);
    if (outLines.length === 0) {
      setFormErr('Enter a quantity above zero for at least one item.');
      return;
    }
    if (!fItem.trim()) {
      setFormErr('RFQ number is required before saving.');
      return;
    }
    const stored = rfqForm !== 'new' && rfqForm ? linesOf(rfqForm) : [];
    const carried = stored.filter((c) => !(c.boqRef in fLines));
    // Indent cap: the lines saved with the RFQ (table cells + carried lines)
    // may not exceed the linked indent's outstanding quantity. The backend
    // repeats the check on every save.
    const capErr = checkRfqIndentQty({
      lines: [...outLines, ...carried],
      prRef: fPrRef,
      indents,
      rfqs,
      selfId: rfqForm !== 'new' && rfqForm ? rfqForm.id : undefined,
    });
    if (capErr) {
      setFormErr(capErr);
      return;
    }
    const supOut = supList.map((s) => ({ s: s.name.trim(), contact: s.contact, phone: s.phone, email: s.email, gst: s.gst })).filter((x) => x.s);
    const termsOut = Object.entries(termRows)
      .map(([s, t]) => ({ s, pay: t.pay, days: t.days, valid: t.valid, gst: t.gst, freight: t.freight }))
      .filter((x) => x.s);
    setFormBusy(true);
    setFormErr('');
    const data: Record<string, unknown> = {
      item: fItem.trim(),
      prRef: fPrRef,
      boqRef: outLines[0].boqRef,
      dueDate: fDueDate || undefined,
      vendorsInvited: supOut.length > 0 ? supOut.length : Number(fVendorsInvited) || 0,
      remarks: fRemarks,
      lines: [...outLines, ...carried],
      suppliers: supOut,
      supTerms: termsOut,
      rfqDate: fRfqDate || undefined,
      deliverySite: fDeliverySite,
      subject: fSubject,
      rfqTerms: fRfqTerms,
      files: rfqFiles,
    };
    try {
      if (rfqForm === 'new') {
        const created = await records.create(RFQ_KEY, { data: { ...data, status: 'Not yet issued' } });
        setSelId(created.id);
      } else if (rfqForm) {
        await records.update(RFQ_KEY, rfqForm.id, { data: { ...data, status: fStatus } });
      }
      setRfqForm(null);
      await load();
    } catch (e) {
      setFormErr(e instanceof Error ? e.message : 'Could not save the RFQ');
      return;
    } finally {
      setFormBusy(false);
    }
  }

  /** Inline status change on the detail strip. */
  async function setRfqStatusWord(status: string): Promise<void> {
    if (!rfq) return;
    try {
      await records.update(RFQ_KEY, rfq.id, { data: { status } });
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Status update failed', 'warn');
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Rate entry: the grid, the paste box, the sheet import             */
  /* ------------------------------------------------------------------ */

  async function saveRateGrid(): Promise<void> {
    if (!rfq || !view) return;
    const rows: Record<string, unknown>[] = [];
    for (const [s, items] of Object.entries(rateDraft)) {
      for (const [b, v] of Object.entries(items)) {
        const rate = Number(v);
        if (!(rate > 0)) continue;
        const line = view.lines.find((l) => l.boqRef === b);
        const bRow = boqByRef.get(b);
        rows.push({
          rfqRef: rfq.ref,
          boqRef: b,
          boqItemDesc: bRow ? String(bRow.data.description ?? '') : '',
          boqUnit: bRow ? String(bRow.data.unit ?? '') : '',
          boqQty: line?.qty ?? 0,
          vendor: s,
          unitRate: rate,
          quantity: line?.qty ?? 0,
          totalAmount: Math.round(rate * (line?.qty ?? 0) * 100) / 100,
          status: 'Received',
        });
      }
    }
    if (rows.length === 0) {
      toast('Enter some rates in the grid first.', 'warn');
      return;
    }
    try {
      await records.createBulk(QUOTE_KEY, { rows });
      setRateDraft({});
      await load();
      toast(`Saved ${rows.length} quote rate(s).`, 'ok');
    } catch (err) {
      toast(saveError(err, 'Could not save the rates'), 'warn', 8000);
    }
  }

  /** Paste a column of rates (Excel → copy one column): one per RFQ line. */
  async function applyPaste(): Promise<void> {
    if (!rfq || !view) return;
    const sup = pasteSup || view.sups[0] || '';
    if (!sup) {
      toast('Add a supplier to the RFQ first.', 'warn');
      return;
    }
    const lines = pasteText.replace(/\s+$/, '').split(/\r?\n/);
    const rows: Record<string, unknown>[] = [];
    view.lines.forEach((l, i) => {
      if (i >= lines.length) return;
      const cells = lines[i].split('\t');
      const rate = Number(cells[cells.length - 1]);
      if (!(rate > 0)) return;
      const bRow = boqByRef.get(l.boqRef);
      rows.push({
        rfqRef: rfq.ref,
        boqRef: l.boqRef,
        boqItemDesc: bRow ? String(bRow.data.description ?? '') : '',
        boqUnit: bRow ? String(bRow.data.unit ?? '') : '',
        boqQty: l.qty,
        vendor: sup,
        unitRate: rate,
        quantity: l.qty,
        totalAmount: Math.round(rate * l.qty * 100) / 100,
        status: 'Received',
      });
    });
    if (rows.length === 0) {
      toast('Paste rates in the item order, one per line.', 'warn');
      return;
    }
    try {
      await records.createBulk(QUOTE_KEY, { rows });
      setPasteText('');
      await load();
      toast(`Applied ${rows.length} rates for ${sup}.`, 'ok');
    } catch (err) {
      toast(saveError(err, 'Could not apply the pasted rates'), 'warn', 8000);
    }
  }

  /** The desk's rate sheet: item columns + one rate column per vendor, with
   *  the vendor term rows (payment, delivery, validity, GST, freight). A
   *  vendor name not yet on the RFQ is added, like the desk does. */
  async function importRateSheet(file: File): Promise<void> {
    if (!rfq || !view) return;
    const current = view;
    try {
      let grid: string[][] = [];
      const ext = file.name.toLowerCase();
      if (ext.endsWith('.xlsx') || ext.endsWith('.xls')) {
        grid = await parseXlsxGrid(await file.arrayBuffer());
      } else {
        grid = parseCsvText(await file.text());
      }
      // Heading row: the first of the top 25 rows that names an item and a description.
      let hi = -1;
      for (let i = 0; i < Math.min(grid.length, 25); i++) {
        const cells = grid[i].map((c) => String(c ?? '').trim().toLowerCase());
        if (cells.some((c) => /^(item\s*no|item\s*code|code|item)\b/.test(c)) && cells.some((c) => /desc|particular/.test(c))) {
          hi = i;
          break;
        }
      }
      if (hi < 0) {
        toast('No heading row with an item and a description was found.', 'warn');
        return;
      }
      const hr = grid[hi];
      const reserved = /^(sl|sr|s\.?\s?no|item\s*no|item\s*code|code|item|description|particulars?|unit|uom|qty|quantity|boq rate|budget rate|amount|total)\b/i;
      let ci = -1;
      let di = -1;
      const supCols: { i: number; name: string }[] = [];
      for (let i = 0; i < hr.length; i++) {
        const x = String(hr[i] ?? '').trim();
        if (!x || reserved.test(x)) continue;
        if (/^(item\s*no|item\s*code|code|item)\b/i.test(x) && ci < 0) ci = i;
        else if (/desc|particular/i.test(x) && di < 0) di = i;
        else supCols.push({ i, name: x });
      }
      if (supCols.length === 0) {
        toast('No supplier columns found. Put each supplier name in a heading cell.', 'warn');
        return;
      }
      // Match the sheet's item rows to the RFQ's lines (by BOQ ref or description).
      const lineFinder = (code: string, desc: string): string | null => {
        const c = code.trim().toLowerCase();
        const d = desc.trim().toLowerCase();
        for (const l of current.lines) {
          if (c && l.boqRef.toLowerCase() === c) return l.boqRef;
          const bRow = boqByRef.get(l.boqRef);
          if (d && bRow && String(bRow.data.description ?? '').trim().toLowerCase() === d) return l.boqRef;
        }
        return null;
      };
      const rows: Record<string, unknown>[] = [];
      const newSups: string[] = [];
      const termPatches: Record<string, string>[] = [];
      const labelKeys: [RegExp, 'pay' | 'days' | 'valid' | 'gst' | 'freight'][] = [
        [/payment/i, 'pay'],
        [/deliver/i, 'days'],
        [/validity|valid/i, 'valid'],
        [/^gst\b/i, 'gst'],
        [/freight/i, 'freight'],
      ];
      let ok = 0;
      for (let i = hi + 1; i < grid.length; i++) {
        const row = grid[i];
        const code = ci >= 0 ? String(row[ci] ?? '').trim() : '';
        const desc = di >= 0 ? String(row[di] ?? '').trim() : '';
        if (!code) {
          // A term row: 'Payment terms', 'GST (%)' etc. in the description column.
          for (const [re, key] of labelKeys) {
            if (!re.test(desc)) continue;
            for (const sc of supCols) {
              const val = String(row[sc.i] ?? '').trim();
              if (val !== '') termPatches.push({ s: sc.name, [key]: val });
            }
          }
          continue;
        }
        const boqRef = lineFinder(code, desc);
        const line = boqRef ? current.lines.find((l) => l.boqRef === boqRef) : undefined;
        const bRow = boqRef ? boqByRef.get(boqRef) : undefined;
        for (const sc of supCols) {
          if (!current.sups.includes(sc.name)) newSups.push(sc.name);
          const rate = Number(String(row[sc.i] ?? '').replace(/,/g, ''));
          if (!(rate > 0) || !boqRef) continue;
          rows.push({
            rfqRef: rfq.ref,
            boqRef,
            boqItemDesc: bRow ? String(bRow.data.description ?? '') : desc,
            boqUnit: bRow ? String(bRow.data.unit ?? '') : '',
            boqQty: line?.qty ?? 0,
            vendor: sc.name,
            unitRate: rate,
            quantity: line?.qty ?? 0,
            totalAmount: Math.round(rate * (line?.qty ?? 0) * 100) / 100,
            status: 'Received',
          });
          ok++;
        }
      }
      try {
        if (rows.length > 0) await records.createBulk(QUOTE_KEY, { rows });
        if (newSups.length > 0) {
          const merged = [...suppliersOf(rfq), ...newSups.filter((s) => !suppliersOf(rfq).includes(s))];
          await records.update(RFQ_KEY, rfq.id, { data: { suppliers: merged.map((s) => ({ s, contact: '', phone: '' })) } });
        }
        if (termPatches.length > 0) {
          const cur = termsOf(rfq);
          const next: Record<string, unknown>[] = [];
          for (const p of termPatches) {
            const s = p.s;
            const base = { ...(cur.get(s) ?? {}) };
            for (const [k, v] of Object.entries(p)) {
              if (k !== 's' && v !== '') base[k] = v;
            }
            next.push({ s, ...base });
          }
          await records.update(RFQ_KEY, rfq.id, { data: { supTerms: next } });
        }
        await load();
        toast(`Imported ${ok} rate cell(s) from ${supCols.length} supplier column(s).`, 'ok', 8000);
      } catch (err) {
        toast(saveError(err, 'Could not import the rate sheet'), 'warn', 8000);
      }
    } catch {
      toast('Could not read that file. Pick the .xlsx or CSV rate sheet.', 'warn');
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Print formats and CSV export                                       */
  /* ------------------------------------------------------------------ */

  function rfqMeta(): string[] {
    if (!view || !rfq) return [];
    const meta = [
      `RFQ no: ${String(rfq.data.item ?? rfq.ref)}`,
      `Date: ${String(rfq.data.rfqDate ?? todayDmy())}`,
      `Last date for quotation: ${fmtDay(rfq.data.dueDate)}`,
      `Source: ${String(rfq.data.prRef ?? '') || 'BOQ'}`,
      `Suppliers: ${view.sups.join(', ') || '—'}`,
    ];
    const site = String(rfq.data.deliverySite ?? '').trim();
    const subj = String(rfq.data.subject ?? '').trim();
    // Desk's rfqMeta order: Source (indent ref) first, then site, then subject.
    if (subj) meta.splice(4, 0, `Subject: ${subj}`);
    if (site) meta.splice(4, 0, `Delivery site: ${site}`);
    return meta;
  }

  function printRfqDoc(): void {
    if (!view || !rfq) return;
    openPrintReport({
      title: 'Request for Quotation',
      sub: String(rfq.data.item ?? rfq.ref),
      meta: rfqMeta(),
      tables: [
        {
          title: 'Items',
          head: ['Sl', 'Item no', 'Description', 'Unit', 'Qty', 'Rate (₹)', 'Amount (₹)'],
          aligns: ['left', 'left', 'left', 'left', 'right', 'right', 'right'],
          rows: view.lines.map((l, i) => {
            const b = boqByRef.get(l.boqRef);
            return [
              String(i + 1),
              l.boqRef,
              b ? String(b.data.description ?? '') : l.boqRef,
              b ? String(b.data.unit ?? '') : '',
              String(l.qty),
              '',
              '',
            ];
          }),
        },
      ],
      notes: `Terms: ${String(rfq.data.rfqTerms ?? rfq.data.remarks ?? '') || '—'}`,
      signatures: ['Issued by', 'Authorised signatory', 'Supplier signature and seal'],
    });
  }

  function printTcs(): void {
    if (!view || !rfq) return;
    const crits = criteriaOf(view.cst);
    const marks = marksOf(view.cst);
    const decs = decisionsOf(view.cst);
    const r = view.cst;
    openPrintReport({
      title: 'Technical Comparative Statement',
      sub: `${String(rfq.data.item ?? rfq.ref)} — ${String(rfq.data.remarks ?? '')}`,
      meta: [...rfqMeta()],
      tables: [
        {
          title: 'Evaluation',
          head: ['Sl', 'Criterion', ...view.sups],
          aligns: ['left', 'left', ...view.sups.map(() => 'right' as const)],
          rows: [
            ...crits.map((c, i) => {
              const row: string[] = [String(i + 1), c.name];
              for (const s of view.sups) {
                const v = marks.get(s)?.get(c.id);
                row.push(v ?? '-');
              }
              return row;
            }),
            ['', '"No" answers (lower the technical score)', '', ...view.sups.map((s) => {
              const x = techResult(view, s);
              return x.fails.length > 0 ? x.fails.join('; ') : '—';
            })],
            ['', 'Recommended result', '', ...view.sups.map((s) => techResult(view, s).auto)],
            ['', 'Decision', '', ...view.sups.map((s) => decs.get(s) ?? 'Pending')],
          ],
        },
      ],
      notes: skipped
        ? 'Technical evaluation skipped — commercial comparison runs on all invited suppliers.'
        : cleared
          ? `Technical evaluation cleared by ${String(r?.data.clearedBy ?? '')} on ${String(r?.data.clearedOn ?? '')}.${String(r?.data.clearanceRemark ?? '')}`
          : 'Technical clearance pending. Commercial comparison is not released.',
      signatures: ['Prepared by', 'Technical member', 'Approved by'],
    });
  }

  function printCcs(): void {
    if (!view || !rfq) return;
    if (!commOpen) {
      toast('Commercial comparison is released only after technical clearance — or a skip.', 'warn');
      return;
    }
    const Q = [...stats.keys()];
    const terms = view.terms;
    const head = [
      'Sl', 'Item no', 'Description', 'Unit', 'Qty',
      ...Q.flatMap((s) => [`${s} (₹/unit)`, `${s} amount`]),
      'Lowest', 'Awarded to',
    ];
    // flatMap would infer string[] here and break the 'left' | 'right'
    // literal type, so the supplier-cell alignments come from a typed const.
    const SUPPLIER_COL_ALIGNS: Array<'left' | 'right'> = ['right', 'right'];
    const aligns: Array<'left' | 'right'> = [
      'left', 'left', 'left', 'left', 'right',
      ...Q.flatMap(() => SUPPLIER_COL_ALIGNS),
      'right', 'left',
    ];
    const lineRows = view.lines.map((l, i) => {
      const b = boqByRef.get(l.boqRef);
      const lo = lowestOf(view, l.boqRef, true);
      const row: string[] = [
        String(i + 1),
        l.boqRef,
        b ? String(b.data.description ?? '') : l.boqRef,
        b ? String(b.data.unit ?? '') : '',
        String(l.qty),
      ];
      for (const s of Q) {
        const v = qrate(view, s, l.boqRef);
        row.push(v > 0 ? inr(v) : '-', v > 0 ? inr(v * l.qty) : '-');
      }
      row.push(lo ? inr(lo.rate) : '-', viewAwards.get(l.boqRef) ?? '');
      return row;
    });
    const tail = 5 + Q.length * 2 + 2; // so footer rows line up with head
    const pad = (row: string[]): string[] => {
      while (row.length < tail) row.push('');
      return row;
    };
    openPrintReport({
      title: 'Commercial Comparative Statement',
      sub: `${String(rfq.data.item ?? rfq.ref)} — ${String(rfq.data.remarks ?? '')}`,
      meta: [...rfqMeta(), skipped
        ? 'Technical evaluation skipped — all invited suppliers compared on price.'
        : `Technical clearance: ${String(view.cst?.data.clearedBy ?? '')}, ${String(view.cst?.data.clearedOn ?? '')}`],
      tables: [
        {
          title: 'Landed comparison',
          head,
          aligns,
          rows: [
            ...lineRows,
            pad(['', 'Basic total (₹)', '', '', '', ...Q.flatMap((s) => [inr(stats.get(s)?.basic ?? 0), ''])]),
            pad(['', 'GST', '', '', '', ...Q.flatMap((s) => [`${terms.get(s)?.gst ?? ''}%`, ''])]),
            pad(['', 'Freight & other (₹)', '', '', '', ...Q.flatMap((s) => [inr(Number(terms.get(s)?.freight) || 0), ''])]),
            pad(['', 'Landed total (₹)', '', '', '', ...Q.flatMap((s) => [inr(stats.get(s)?.landed ?? 0), ''])]),
            pad(['', 'Rank', '', '', '', ...Q.flatMap((s) => [stats.get(s)?.rank ? `L${stats.get(s)?.rank}` : 'Partial', ''])]),
          ],
        },
      ],
      notes: `Total of awarded items: ${inr(Math.round(awardedTotal(view, viewAwards) * 100) / 100)}`,
      signatures: ['Prepared by', 'Checked by', 'Purchase manager', 'Approved by'],
    });
  }

  function exportTcsCsv(): void {
    if (!view) return;
    const crits = criteriaOf(view.cst);
    const marks = marksOf(view.cst);
    const decs = decisionsOf(view.cst);
    const head = ['Sl', 'Criterion', ...view.sups];
    const rows: (string | number)[][] = [head];
    crits.forEach((c, i) => {
      rows.push([
        i + 1, c.name,
        ...view.sups.map((s) => {
          const v = marks.get(s)?.get(c.id);
          return v ?? '';
        }),
      ]);
    });
    rows.push(['', '"No" answers (lower the technical score)', ...view.sups.map((s) => {
      const x = techResult(view, s);
      return x.fails.length > 0 ? x.fails.join('; ') : '';
    })]);
    rows.push(['', 'Recommended', ...view.sups.map((s) => techResult(view, s).auto)]);
    rows.push(['', 'Decision', '', '', '', ...view.sups.map((s) => decs.get(s) ?? 'Pending')]);
    rows.push([], [
      skipped
        ? 'Technical evaluation skipped — commercial comparison runs on all invited suppliers.'
        : cleared ? `Cleared by ${String(view.cst?.data.clearedBy ?? '')} on ${String(view.cst?.data.clearedOn ?? '')}` : 'Technical clearance pending',
    ]);
    downloadCsv(`Technical-${String(view.rfq.data.item ?? view.rfq.ref)}.csv`, rows);
  }

  function exportCcsCsv(): void {
    if (!view || !rfq) return;
    if (!commOpen) {
      toast('Commercial comparison is released only after technical clearance — or a skip.', 'warn');
      return;
    }
    const Q = [...stats.keys()];
    const terms = view.terms;
    const head = [
      'Sl', 'Item No', 'Description', 'Unit', 'Qty', 'BOQ Rate',
      ...Q.flatMap((s) => [`${s} Rate`, `${s} Amount`]),
      'Lowest Rate', 'Awarded To', 'Awarded Amount',
    ];
    const rows: (string | number)[][] = [
      [String(rfq.data.item ?? rfq.ref)],
      ['COMMERCIAL COMPARATIVE STATEMENT'],
      head,
    ];
    view.lines.forEach((l, i) => {
      const b = boqByRef.get(l.boqRef);
      const lo = lowestOf(view, l.boqRef, true);
      const aw = viewAwards.get(l.boqRef) ?? '';
      const row: (string | number)[] = [
        i + 1, l.boqRef,
        b ? String(b.data.description ?? '') : '',
        b ? String(b.data.unit ?? '') : '',
        l.qty,
        b ? lineRate(b) : '',
      ];
      for (const s of Q) {
        const v = qrate(view, s, l.boqRef);
        row.push(v > 0 ? v : '', v > 0 ? Math.round(v * l.qty * 100) / 100 : '');
      }
      row.push(lo ? lo.rate : '', aw, aw ? Math.round(qrate(view, aw, l.boqRef) * l.qty * 100) / 100 : '');
      rows.push(row);
    });
    rows.push(['', 'Basic total', '', '', '', '', ...Q.flatMap((s) => [stats.get(s)?.basic ?? 0, '']), '', '', '']);
    rows.push(['', 'GST %', '', '', '', '', ...Q.flatMap((s) => [Number(terms.get(s)?.gst) || 0, '']), '', '', '']);
    rows.push(['', 'Freight', '', '', '', '', ...Q.flatMap((s) => [Number(terms.get(s)?.freight) || 0, '']), '', '', '']);
    rows.push(['', 'Landed total', '', '', '', '', ...Q.flatMap((s) => [Math.round((stats.get(s)?.landed ?? 0) * 100) / 100, '']), '', '', '']);
    rows.push(['', 'Rank', '', '', '', '', ...Q.flatMap((s) => [stats.get(s)?.rank ? `L${stats.get(s)?.rank}` : 'Partial', '']), '', '', '']);
    rows.push(['', 'Total of awarded items', '', '', '', '', '', '', '', Math.round(awardedTotal(view, viewAwards) * 100) / 100]);
    downloadCsv(`Commercial-${String(rfq.data.item ?? rfq.ref)}.csv`, rows);
  }

  function exportRateSheetCsv(): void {
    if (!view || !rfq) return;
    const head = ['Item No', 'Description', 'Unit', 'Qty', ...view.sups];
    const rows: (string | number)[][] = [head];
    view.lines.forEach((l) => {
      const b = boqByRef.get(l.boqRef);
      rows.push([
        l.boqRef,
        b ? String(b.data.description ?? '') : '',
        b ? String(b.data.unit ?? '') : '',
        l.qty,
        ...view.sups.map((s) => qrate(view, s, l.boqRef) || ''),
      ]);
    });
    const termOut: Array<[string, (s: string) => string]> = [
      ['Payment terms', (s) => view.terms.get(s)?.pay ?? ''],
      ['Delivery (days)', (s) => view.terms.get(s)?.days ?? ''],
      ['Validity (days)', (s) => view.terms.get(s)?.valid ?? ''],
      ['GST (%)', (s) => view.terms.get(s)?.gst ?? ''],
      ['Freight & other (₹)', (s) => view.terms.get(s)?.freight ?? ''],
    ];
    for (const [label, fn] of termOut) {
      rows.push(['', label, '', '', ...view.sups.map(fn)]);
    }
    downloadCsv(`Rate-sheet-${String(rfq.data.item ?? rfq.ref)}.csv`, rows);
  }

  /* ------------------------------------------------------------------ */
  /*  Render                                                             */
  /* ------------------------------------------------------------------ */

  const cstProps = {
    rfqs,
    selId,
    onSelect: selectRfq,
    view: view ?? undefined,
    cstView,
    setCstView,
    cleared,
    skipped,
    onSkip: () => void skipTech(),
    onUnskip: () => void unskipTech(),
    onRequestComm: () => void requestComm(),
    stats,
    viewAwards,
    boqByRef,
    onMark: (s: string, c: string, v: MarkValue | null) => {
      commitCst((d) => {
        d.marks = mergeMark(d.marks, s, c, v);
      });
    },
    onCstField,
    onDecision: (s: string, v: string, rm: string) => {
      commitCst((d) => {
        d.decision = mergeDecide(d.decision, s, v, rm);
      });
    },
    onApplyRecommended: () => void applyRecommended(),
    onClear: () => void clearTech(),
    onReopen: () => void reopenTech(),
    onAward: (b: string, s: string) => void applyAward(b, s),
    onAwardAll: (m: 'lowest') => void awardAll(m),
    onAwardL1: () => void awardAll('l1'),
    onCreatePos: () => void createPos(),
    onCreateL1Po: () => void openPoDraft(),
    onUpdateBoq: () => void updateBoqRates(),
    onTerm: (s: string, k: 'pay' | 'days' | 'valid' | 'gst' | 'freight', v: string) => void setTerm(s, k, v),
    onOpenRfq: () => setTab('rfq'),
    onPrintTcs: printTcs,
    onPrintCcs: printCcs,
    onCsvTcs: exportTcsCsv,
    onCsvCcs: exportCcsCsv,
  };

  return (
    <>
      <PageHead
        title="Comparative statement"
        description="Technical evaluation first, then commercial comparison of the qualified suppliers. Awards carry the vendor and rate into the PO module."
      />

      {error ? <Notice>{error}</Notice> : null}
      {/* Mounted outside the loading branch so a data reload (every save calls
          load()) can't unmount it: that reset of `applied` is what re-fired the
          deep-link and yanked the view to commercial mid-edit. */}
      <Suspense fallback={null}>
        <RfqUrlSync rfqs={rfqs} loading={loading} onOpen={selectRfq} />
      </Suspense>
      {loading ? (
        <div className="py-10 text-center text-[13px]" style={{ color: 'var(--muted)' }}>Loading…</div>
      ) : (
        <>
          {/* tab bar */}
          <div className="mb-4 mt-3 flex gap-1 overflow-x-auto" style={{ borderBottom: '1px solid var(--line)' }} role="tablist">
            {([
              ['cst', 'Comparative statement'],
              ['rfq', 'RFQ and quotations'],
            ] as const).map(([k, label]) => (
              <button
                key={k}
                role="tab"
                aria-selected={tab === k}
                onClick={() => setTab(k)}
                className="whitespace-nowrap px-3.5 py-2 text-[13px] font-medium"
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: tab === k ? 'var(--accent)' : 'var(--muted)',
                  borderBottom: tab === k ? '2px solid var(--accent)' : '2px solid transparent',
                  cursor: 'pointer',
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === 'cst' ? <CstTab {...cstProps} /> : null}

          {tab === 'rfq' ? (
            <RfqTab
              rfqs={rfqs}
              indents={indents}
              selId={selId}
              onSelect={(id) => selectRfq(id)}
              quotes={quotes}
              view={view ?? undefined}
              boq={boq}
              boqByRef={boqByRef}
              indented={indented}
              status={String(rfq?.data.status ?? 'Not yet issued')}
              onStatus={(s) => void setRfqStatusWord(s)}
              rfqForm={rfqForm}
              onNew={() => openRfqForm('new')}
              onEdit={(r) => openRfqForm(r)}
              onCloseForm={() => setRfqForm(null)}
              onSaveForm={() => void saveRfq()}
              formBusy={formBusy}
              formErr={formErr}
              item={fItem} setItem={setFItem}
              prRef={fPrRef} setPrRef={setFPrRef}
              dueDate={fDueDate} setDueDate={setFDueDate}
              vendorsInvited={fVendorsInvited} setVendorsInvited={setFVendorsInvited}
              remarks={fRemarks} setRemarks={setFRemarks}
              statusWord={fStatus} setStatusWord={setFStatus}
              lines={fLines} setLines={setFLines}
              filter={fFilter} setFilter={setFFilter}
              nSel={nSel} total={selValue}
              rfqDate={fRfqDate} setRfqDate={setFRfqDate}
              deliverySite={fDeliverySite} setDeliverySite={setFDeliverySite}
              subject={fSubject} setSubject={setFSubject}
              rfqTerms={fRfqTerms} setRfqTerms={setFRfqTerms}
              supList={supList} setSupList={setSupList}
              termRows={termRows} setTermRows={setTermRows}
              rfqFiles={rfqFiles} setRfqFiles={setRfqFiles}
              rfqFilesErr={rfqFilesErr} setRfqFilesErr={setRfqFilesErr}
              vendorMasters={vendors}
              rateDraft={rateDraft}
              setRateCell={(s, b, v) =>
                setRateDraft((d) => ({ ...d, [s]: { ...(d[s] ?? {}), [b]: v } }))
              }
              onSaveRates={() => void saveRateGrid()}
              pasteSup={pasteSup} setPasteSup={setPasteSup}
              pasteText={pasteText} setPasteText={setPasteText}
              onPaste={() => void applyPaste()}
              onImportSheet={importRateSheet}
              importRef={importRef}
              onPrintRfq={printRfqDoc}
              onCsvRatesheet={exportRateSheetCsv}
              onCompare={(id, comm) => {
                selectRfq(id, comm);
                setTab('cst');
              }}
            />
          ) : null}
        </>
      )}

      {/* 3.1/4: the L1 PO draft, opened from the top of the commercial
          comparison. The 4.3 on-screen totals ride on the strip under the
          title. */}
      {poType && poDraft ? (
        <RecordForm
          type={poType}
          record={null}
          initialValues={{
            ...poDraftData(poDraft),
            item: poDraft.lines.map((l) => `${l.boqRef} ${l.desc}`.trim()).join('; ') || poDraft.poNo,
            qty: String(poDraft.lines.reduce((s, l) => s + (Number(l.qty) || 0), 0)),
            status: 'Draft',
            serviceLine: 'EPC',
            discipline: 'Process',
            prRef: poDraft.sourceRfq,
            rfqRef: poDraft.sourceRfq,
          }}
          headerNote={
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 18px' }}>
              <span>Source RFQ: <b>{poDraft.sourceRfq}</b> · Vendor (L1): <b>{poDraft.vendor}</b></span>
              <span>Basic ₹{poDraft.basic.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</span>
              <span>GST {Number(poDraft.gstPct) || 0}% ₹{poDraft.gstAmt.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</span>
              <span>Freight ₹{poDraft.freight ? Number(poDraft.freight).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '0'}</span>
              <span style={{ fontWeight: 600 }}>Total ₹{poDraft.total.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</span>
              <span>{poDraft.totalWords}</span>
            </div>
          }
          fieldOverrides={{
            /* 5.3: the terms field renders the clause editor; the value
               still lands on the row as the numbered clause list. */
            terms: ({ value, onChange }) => (
              <TermsEditor
                value={String(value ?? '')}
                onChange={(t) => onChange(t)}
                onSaveDefault={saveDefaultTerms}
                savingDefault={defaultTermsBusy}
              />
            ),
          }}
          onCancel={() => setPoDraft(null)}
          onSubmit={savePoDraft}
        />
      ) : null}
    </>
  );
}

/* ================================================================== */
/*  Statement tab                                                     */
/* ================================================================== */

interface CstTabProps {
  rfqs: RecordRow[];
  selId: string;
  onSelect: (id: string, comm?: boolean) => void;
  view: RfqView | undefined;
  cstView: 'tech' | 'comm';
  setCstView: (v: 'tech' | 'comm') => void;
  cleared: boolean;
  stats: Map<string, SupplierStats>;
  viewAwards: Map<string, string>;
  boqByRef: Map<string, RecordRow>;
  onMark: (s: string, c: string, v: MarkValue | null) => void;
  onCstField: (key: string, value: string | boolean) => void;
  onDecision: (s: string, v: string, rm: string) => void;
  onApplyRecommended: () => void;
  onClear: () => void;
  onReopen: () => void;
  /** Technical stage skipped (no evaluation needed) — commercial is open. */
  skipped: boolean;
  onSkip: () => void;
  onUnskip: () => void;
  /** "Commercial comparison" button: auto-skips an unstarted stage. */
  onRequestComm: () => void;
  onAward: (b: string, s: string) => void;
  onAwardAll: (m: 'lowest') => void;
  onAwardL1: () => void;
  onCreatePos: () => void;
  /* 3.1: the L1 draft, opened from the top of the commercial comparison. */
  onCreateL1Po: () => void;
  onUpdateBoq: () => void;
  onTerm: (s: string, key: 'pay' | 'days' | 'valid' | 'gst' | 'freight', value: string) => void;
  onOpenRfq: () => void;
  onPrintTcs: () => void;
  onPrintCcs: () => void;
  onCsvTcs: () => void;
  onCsvCcs: () => void;
}

function CstTab(p: CstTabProps) {
  const { view } = p;
  const checks = view ? clearChecks(view) : [];
  const checksOpen = checks.some((c) => !c.ok);

  if (p.rfqs.length === 0) {
    return (
      <Panel title="Comparative statement">
        <p className="m-0 text-[13px]" style={{ color: 'var(--muted)' }}>
          No RFQs yet. Create one on the RFQ tab and the statement is built from its quotations.
        </p>
      </Panel>
    );
  }

  return (
    <div className="space-y-4">
      <Panel title="RFQ" bodyless>
        <div className="flex flex-wrap items-center gap-2 p-3">
          <select
            className={INP}
            style={{ ...INP_STYLE, marginTop: 0, minWidth: 320 }}
            value={p.selId}
            onChange={(e) => p.onSelect(e.target.value)}
          >
            {p.rfqs.map((r) => (
              <option key={r.id} value={r.id}>
                {String(r.ref)}{String(r.data.item ?? '').trim() !== String(r.ref) ? ` (${String(r.data.item)})` : ''}
                {' — '}{String(r.data.dueDate ?? '').trim() ? `due ${fmtDay(r.data.dueDate)}` : String(r.data.remarks ?? '')}
              </option>
            ))}
          </select>
          {view ? <Chip tone={TECH_TONE[techState(view)] ?? 'mute'}>{techState(view)}</Chip> : null}
          <Button variant="small" onClick={p.onOpenRfq}>Open RFQ</Button>
        </div>
      </Panel>

      {view ? (
        <>
          {/* the desk's three-step strip */}
          <Panel bodyless>
            <div className="flex flex-wrap gap-2 p-3">
              {[
                ['1. Technical evaluation', p.skipped ? 'Skipped' : p.cleared ? 'Done' : marksOf(view.cst ?? undefined).size > 0 ? 'In progress' : 'Not started', p.skipped ? 'ok' : p.cleared ? 'ok' : 'warn'],
                ['2. Technical clearance', p.skipped ? 'Skipped' : p.cleared ? 'Cleared' : 'Pending', p.skipped ? 'ok' : p.cleared ? 'ok' : 'warn'],
                ['3. Commercial comparison', p.cleared || p.skipped ? 'Open' : 'Locked', p.cleared || p.skipped ? 'ok' : 'bad'],
              ].map(([label, state, tone]) => (
                <div
                  key={String(label)}
                  className="flex min-w-[180px] flex-1 items-center justify-between rounded px-3 py-2 text-[12.5px]"
                  style={{ ...CELL_BORDER, background: 'var(--panel)' }}
                >
                  <b>{String(label)}</b>
                  <Chip tone={(tone === 'ok' ? 'ok' : tone === 'warn' ? 'warn' : 'bad') as ChipTone}>{String(state)}</Chip>
                </div>
              ))}
            </div>
          </Panel>

          <div className="flex flex-wrap items-center gap-2">
            <Button variant={p.cstView === 'tech' ? 'primary' : 'small'} onClick={() => p.setCstView('tech')}>
              Technical comparison
            </Button>
            <Button variant={p.cstView === 'comm' ? 'primary' : 'small'} onClick={() => p.onRequestComm()}>
              Commercial comparison{p.cleared || p.skipped ? '' : ' (locked)'}
            </Button>
            <span className="flex-1" />
            <Button variant="small" onClick={p.onPrintTcs}>Print technical</Button>
            <Button variant="small" onClick={p.onCsvTcs}>Technical CSV</Button>
            <Button variant="small" disabled={!p.cleared && !p.skipped} onClick={p.onPrintCcs}>Print commercial</Button>
            <Button variant="small" disabled={!p.cleared && !p.skipped} onClick={p.onCsvCcs}>Commercial CSV</Button>
          </div>

          {p.cstView === 'tech' ? (
            <TechView p={p} checks={checks} checksOpen={checksOpen} />
          ) : p.cleared || p.skipped ? (
            <CommView p={p} />
          ) : (
            <Panel title="Commercial comparison is locked">
              <p className="m-0 text-[13px]" style={{ color: 'var(--muted)' }}>
                Clear the technical evaluation to compare the qualified suppliers on price.
                For an RFQ that needs no technical evaluation, skip the stage — every invited
                supplier is compared instead.
              </p>
              <div className="mt-3 flex gap-2">
                <Button variant="primary" onClick={() => p.setCstView('tech')}>Go to technical evaluation</Button>
                <Button variant="small" onClick={() => { if (window.confirm('Skip the technical evaluation? The commercial comparison opens for all invited suppliers.')) p.onSkip(); }}>
                  Skip technical evaluation
                </Button>
              </div>
            </Panel>
          )}
        </>
      ) : null}
    </div>
  );
}

function TechView({ p, checks, checksOpen }: { p: CstTabProps; checks: ClearCheck[]; checksOpen: boolean }) {
  const { view } = p;
  if (!view) return null;
  const crits = criteriaOf(view.cst);
  const marks = marksOf(view.cst);
  const decs = decisionsOf(view.cst);
  const rmks = remarksOf(view.cst);
  const locked = p.cleared;

  /** Per-vendor readout under the grid: the outcome in one place per vendor,
   *  so a column of Yes/No/Ok answers resolves into "who is in, who is held,
   *  who is out and why". */
  const recOf = (auto: string): string =>
    auto === 'Qualified' ? 'Qualified'
    : auto === 'On hold' ? 'Hold'
    : auto === 'Disqualified' ? 'Disqualified'
    : '';
  const analysis = view.sups.map((s) => {
    const res = techResult(view, s);
    const rec = recOf(res.auto);
    const dec = decs.get(s) ?? 'Pending';
    const note = (rmks.get(s) ?? '').trim();
    const deviates = res.all && dec !== 'Pending' && dec !== rec && !note;
    const answered = crits.filter((c) => marks.get(s)?.get(c.id) !== undefined).length;
    return { s, res, rec, dec, note, deviates, answered };
  });
  const counts = {
    qualified: analysis.filter((a) => a.res.auto === 'Qualified').length,
    hold: analysis.filter((a) => a.res.auto === 'On hold').length,
    disqualified: analysis.filter((a) => a.res.auto === 'Disqualified').length,
    open: analysis.filter((a) => a.res.auto === 'Incomplete').length,
  };
  const AUTO_TONES: Record<string, ChipTone> = { Qualified: 'ok', 'On hold': 'warn', Disqualified: 'bad', Incomplete: 'warn' };
  /** Tone of a recorded Decision chip — coloured by what the decision is,
   *  not whether it matches the recommendation. */
  const DEC_TONES: Record<string, ChipTone> = { Qualified: 'ok', Hold: 'warn', Disqualified: 'bad' };

  const markInput = (s: string, c: CstCriterion) => {
    const v = marks.get(s)?.get(c.id);
    return (
      <select
        className="rounded px-1 py-1 text-[12px] outline-none"
        style={{
          width: 84,
          border: `1px solid ${v === 'No' ? 'var(--danger)' : 'var(--line)'}`,
          background: 'var(--panel)',
          color: v === 'No' ? 'var(--danger)' : undefined,
          textAlignLast: 'center',
        }}
        value={v ?? ''}
        disabled={locked}
        onChange={(e) => {
          const val = e.target.value;
          // An empty choice clears the answer so the supplier shows as pending again.
          void p.onMark(s, c.id, val === '' ? null : (val as MarkValue));
        }}
      >
        <option value="">—</option>
        <option value="Yes">Yes</option>
        <option value="No">No</option>
        <option value="Ok">Ok</option>
      </select>
    );
  };

  return (
    <div className="space-y-4">
      {view.sups.length === 0 ? (
        <Notice>
          No suppliers invited on this RFQ yet. Use <b>Open RFQ</b> → Edit items, invite the suppliers and record their quote terms; the grids build from that.
        </Notice>
      ) : null}

      {/* marks grid */}
      <Panel title="Technical comparison" bodyless>
        <div className="overflow-x-auto p-3">
          <table className="w-full border-collapse text-[12.5px]" style={{ minWidth: 300 + view.sups.length * 140 }}>
            <thead style={{ background: 'var(--panel-2)' }}>
              <tr>
                <th className="px-2 py-1 text-left" style={TH}>Criterion</th>
                {view.sups.map((s) => (
                  <th key={s} className="px-2 py-1 text-center" style={TH}>{s}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {crits.map((c) => (
                <tr key={c.id}>
                  <td className="px-2 py-1" style={CELL_BORDER}>{c.name}</td>
                  {view.sups.map((s) => (
                    <td key={s} className="px-1 py-1 text-center" style={CELL_BORDER}>
                      {markInput(s, c)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            <tfoot style={{ background: 'var(--panel-2)' }}>
              <FootRow label={'Lowering "No" / "Ok" answers (score Yes=2, Ok=1, No=0)'} view={view} cells={(s) => {
                const x = techResult(view, s);
                const parts = [
                  x.fails.length > 0 ? `No: ${x.fails.join(', ')}` : '',
                  x.oks.length > 0 ? `Ok: ${x.oks.join(', ')}` : '',
                ].filter(Boolean);
                if (parts.length > 0) return parts.join(' · ');
                return x.all ? 'None' : '—';
              }} />
              <FootRow label="Recommended result" view={view} cells={(s) => techResult(view, s).auto} chip={(s) => {
                // A plain object literal widens its values to `string`, which the
                // `chip` callback can't return; pin them to ChipTone up front.
                const tones: Record<string, ChipTone> = {
                  Qualified: 'ok',
                  Disqualified: 'bad',
                  'On hold': 'warn',
                  Incomplete: 'warn',
                };
                return tones[techResult(view, s).auto] ?? 'mute';
              }} />
              <FootRow label="Decision" view={view} action={(s) => (
                <select
                  className="w-[130px] rounded px-1.5 py-1 text-[12.5px] outline-none"
                  style={{ ...INP_STYLE, marginTop: 0 }}
                  value={decs.get(s) ?? ''}
                  disabled={locked}
                  onChange={(e) => p.onDecision(s, e.target.value, rmks.get(s) ?? '')}
                >
                  <option value="">Pending</option>
                  <option>Qualified</option>
                  <option>Hold</option>
                  <option>Disqualified</option>
                </select>
              )} />
              <FootRow label="Remarks" view={view} action={(s) => (
                <input
                  className="w-[160px] rounded px-1.5 py-1 text-[12.5px] outline-none"
                  style={INP_STYLE}
                  value={rmks.get(s) ?? ''}
                  disabled={locked}
                  placeholder="required when you override"
                  onBlur={(e) => p.onDecision(s, decs.get(s) ?? '', e.target.value)}
                />
              )} />
            </tfoot>
          </table>
        </div>
      </Panel>

      {/* per-vendor readout: the outcome of each column, under the grid */}
      <Panel title="Supplier outcome" bodyless>
        <div className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-2 xl:grid-cols-3">
          {analysis.map((a) => (
            <div key={a.s} className="rounded p-2.5 text-[12.5px]" style={{ ...CELL_BORDER, background: 'var(--panel)' }}>
              <div className="flex flex-wrap items-center gap-2">
                <b style={{ color: 'var(--text)' }}>{a.s}</b>
                <Chip tone={AUTO_TONES[a.res.auto] ?? 'mute'}>{a.res.auto}</Chip>
                {/* the operator's recorded decision, shown whenever it was
                    entered. Coloured by what the decision IS (a Disqualified
                    call is red even when it matches the recommendation); an
                    override still shows the deviates note below. */}
                {a.dec !== 'Pending' ? (
                  <Chip tone={(DEC_TONES[a.dec] ?? 'info') as ChipTone}>Decision: {a.dec}</Chip>
                ) : null}
              </div>
              <p className="mt-2 mb-0 text-[12px]" style={{ color: 'var(--muted)' }}>
                {a.answered}/{crits.length} criteria answered
                {a.res.fails.length > 0 ? ` · "No" on: ${a.res.fails.join(', ')}` : ''}
                {a.res.oks.length > 0 ? ` · "Ok" on: ${a.res.oks.join(', ')}` : ''}
                {a.res.auto === 'On hold' ? ' — held out of commercial comparison' : ''}
                {a.res.auto === 'Disqualified' ? ' — lowest technical score of the completed suppliers' : ''}
                {a.res.auto === 'Qualified' ? ' — technical score above the lowest' : ''}
              </p>
              {a.deviates ? (
                <p className="mt-1 mb-0 text-[11.5px]" style={{ color: 'var(--danger)' }}>
                  Decision differs from the recommendation — a remark is required before clearance.
                </p>
              ) : null}
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-2 border-t p-3 text-[12px]" style={{ ...CELL_BORDER, borderColor: 'var(--line)' }}>
          <span style={{ color: 'var(--muted)' }}>Summary:</span>
          <Chip tone="ok">{counts.qualified} qualified</Chip>
          {counts.hold > 0 ? <Chip tone="warn">{counts.hold} on hold</Chip> : null}
          {counts.disqualified > 0 ? <Chip tone="bad">{counts.disqualified} disqualified</Chip> : null}
          {counts.open > 0 ? <Chip tone="warn">{counts.open} incomplete</Chip> : null}
          <span style={{ color: 'var(--muted)' }}>
            {' — '}{counts.qualified + counts.hold === 0 && counts.open === 0
              ? 'no supplier is clear for commercial comparison'
              : `commercial comparison runs on the ${counts.qualified} qualified supplier${counts.qualified === 1 ? '' : 's'}`}
            {counts.hold > 0 ? '; held suppliers are excluded until their decision is recorded' : ''}.
          </span>
        </div>
      </Panel>

      {/* clearance */}
      {p.skipped ? (
        <Panel title="Technical evaluation skipped">
          <p className="m-0 text-[13px]">
            This RFQ compares <b>all invited suppliers</b> on price — no technical evaluation.
          </p>
          <div className="mt-3 flex gap-2">
            <Button variant="primary" onClick={() => p.setCstView('comm')}>Go to commercial comparison</Button>
            <Button
              variant="small"
              onClick={() => { if (window.confirm('Reopen the technical evaluation? The commercial comparison locks again until it is cleared.')) p.onUnskip(); }}
            >
              Reopen technical evaluation
            </Button>
          </div>
        </Panel>
      ) : p.cleared ? (
        <Panel title="Technical evaluation cleared">
          <div className="text-[13px]">
            <p className="m-0">
              Cleared by <b>{String(view.cst?.data.clearedBy ?? '')}</b> on <b>{fmtDay(view.cst?.data.clearedOn)}</b>.
              {String(view.cst?.data.clearanceRemark ?? '') ? ` ${String(view.cst?.data.clearanceRemark)}` : ''}
            </p>
            <p className="mt-1 mb-0 text-[12.5px]" style={{ color: 'var(--muted)' }}>
              Qualified for commercial comparison: <b>{view.sups.filter((s) => decs.get(s) === 'Qualified').join(', ') || '—'}</b>.
            </p>
          </div>
          <div className="mt-3 flex gap-2">
            <Button variant="primary" onClick={() => p.setCstView('comm')}>Go to commercial comparison</Button>
            <Button variant="small" onClick={p.onReopen}>Reopen technical evaluation</Button>
          </div>
        </Panel>
      ) : (
        <Panel title="Technical clearance">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Button variant="small" onClick={p.onApplyRecommended}>Apply recommended decisions</Button>
            <span className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Fills the Decision row from the recommendation: suppliers are ranked against each other — the lowest technical score (Yes=2, Ok=1, No=0) is Disqualified, everyone above it is Qualified. Edit any decision and give a remark.
            </span>
          </div>
          <div className="grid gap-1">
            {checks.map((c) => (
              <div key={c.label} className="flex items-baseline gap-2 text-[12.5px]">
                <Chip tone={c.ok ? 'ok' : 'warn'}>{c.ok ? 'Done' : 'Open'}</Chip>
                <span>
                  {c.label}
                  {c.ok || !c.detail ? '' : ` — ${c.detail}`}
                </span>
              </div>
            ))}
          </div>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Cleared by (name and designation)
              <input
                className={INP}
                style={INP_STYLE}
                value={String(view.cst?.data.clearedBy ?? '')}
                placeholder="e.g. R. Patil, Project Manager"
                onBlur={(e) => void p.onCstField('clearedBy', e.target.value)}
              />
            </label>
            <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Clearance remarks
              <input
                className={INP}
                style={INP_STYLE}
                value={String(view.cst?.data.clearanceRemark ?? '')}
                onBlur={(e) => void p.onCstField('clearanceRemark', e.target.value)}
              />
            </label>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <Button variant="primary" disabled={checksOpen || locked} onClick={p.onClear}>
              Clear technical evaluation
            </Button>
            <span className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Commercial comparison opens only after this step.
            </span>
          </div>
        </Panel>
      )}
    </div>
  );

  /* footer row across the supplier columns */
  function FootRow({ label, view: v, cells, chip, action }: {
    label: string;
    view: RfqView;
    cells?: (s: string) => string;
    chip?: (s: string) => ChipTone;
    action?: (s: string) => ReactNode;
  }) {
    return (
      <tr>
        {/* colSpan 1: the header has a single Criterion column — a colSpan of 2
            pushed every footer value into the NEXT vendor's column. */}
        <td className="px-2 py-1 text-right font-semibold" style={CELL_BORDER}>{label}</td>
        {v.sups.map((s) => (
          <td key={s} className="px-1 py-1 text-right" style={CELL_BORDER}>
            {action ? action(s) : chip ? <Chip tone={chip(s)}>{cells?.(s) ?? ''}</Chip> : cells?.(s) ?? ''}
          </td>
        ))}
      </tr>
    );
  }
}

function CommView({ p }: { p: CstTabProps }) {
  const { view } = p;
  if (!view) return null;
  const Q = [...p.stats.keys()];
  const terms = view.terms;
  const l1 = l1Of(p.stats);
  const outside = view.sups.filter((s) => !Q.includes(s));

  const fixedRows: Array<{ label: string; fn: (s: string) => string; bold?: boolean }> = [
    { label: 'Basic total', fn: (s) => inr(p.stats.get(s)?.basic ?? 0) },
    {
      label: 'Against BOQ rate',
      fn: (s) => {
        const x = p.stats.get(s);
        if (!x || x.boqBase <= 0) return '—';
        return `${x.vsBoqPct > 0 ? '+' : ''}${x.vsBoqPct.toFixed(1)}%`;
      },
    },
    { label: 'GST amount', fn: (s) => inr(p.stats.get(s)?.gstAmt ?? 0) },
    { label: 'Landed total', fn: (s) => inr(p.stats.get(s)?.landed ?? 0), bold: true },
    { label: 'Rank', fn: (s) => (p.stats.get(s)?.rank ? `L${p.stats.get(s)?.rank}` : 'Partial quote') },
  ];

  const termRowsDef: Array<{ label: string; key: 'pay' | 'days' | 'valid' | 'gst' | 'freight' }> = [
    { label: 'Payment terms', key: 'pay' },
    { label: 'Delivery (days)', key: 'days' },
    { label: 'Validity (days)', key: 'valid' },
    { label: 'GST (%)', key: 'gst' },
    { label: 'Freight & other (₹)', key: 'freight' },
  ];

  return (
    <Panel title="Commercial comparison" bodyless>
      <div className="flex flex-wrap items-center gap-2 p-3">
        <Button variant="small" onClick={() => p.onAwardAll('lowest')}>Award lowest per item</Button>
        <Button variant="small" onClick={p.onAwardL1}>Award all to L1{l1 ? ` (${l1})` : ''}</Button>
        <Button variant="small" onClick={p.onCreatePos}>Create POs from awards</Button>
        {/* 3.1: build the single L1 PO draft from the RFQ + its L1 quote. */}
        <Button variant="small" onClick={p.onCreateL1Po}>Create PO to L1</Button>
        <Button variant="small" onClick={p.onUpdateBoq}>Update BOQ rates from awards</Button>
        <span className="text-[12px]" style={{ color: 'var(--muted)' }}>
          {p.skipped
            ? <>Compared on all {Q.length} invited supplier{Q.length === 1 ? '' : 's'} (technical stage skipped).</>
            : <>Compared on {Q.length} qualified supplier{Q.length === 1 ? '' : 's'}.</>}
          {outside.length > 0 ? ` Not compared (disqualified): ${outside.join(', ')}.` : ''}
          {l1 ? ` L1: ${l1}.` : ''} Total of awarded items: {inr(Math.round(awardedTotal(view, p.viewAwards) * 100) / 100)}.
        </span>
      </div>
      <div className="overflow-x-auto p-3 pt-0">
        <table className="w-full border-collapse text-[12.5px]" style={{ minWidth: 700 + Q.length * 110 }}>
          <thead style={{ background: 'var(--panel-2)' }}>
            <tr>
              <th className="px-2 py-1 text-left" style={TH}>Item no</th>
              <th className="px-2 py-1 text-left" style={{ ...TH, minWidth: 200 }}>Description</th>
              <th className="px-2 py-1 text-left" style={TH}>Unit</th>
              <th className="px-2 py-1 text-right" style={TH}>Qty</th>
              <th className="px-2 py-1 text-right" style={TH}>BOQ rate</th>
              {Q.map((s) => (
                <th key={s} className="num px-2 py-1 text-right" style={TH}>{s}</th>
              ))}
              <th className="px-2 py-1 text-right" style={TH}>Lowest</th>
              <th className="px-2 py-1 text-left" style={TH}>Award to</th>
              <th className="px-2 py-1 text-right" style={TH}>Awarded amount</th>
            </tr>
          </thead>
          <tbody>
            {view.lines.map((l) => {
              const b = p.boqByRef.get(l.boqRef);
              const lo = lowestOf(view, l.boqRef, true);
              const sid = p.viewAwards.get(l.boqRef) ?? '';
              return (
                <tr key={l.boqRef}>
                  <td className="num px-2 py-1" style={CELL_BORDER}>{l.boqRef}</td>
                  <td className="px-2 py-1" style={CELL_BORDER}>{b ? String(b.data.description ?? '') : l.boqRef}</td>
                  <td className="px-2 py-1" style={CELL_BORDER}>{b ? String(b.data.unit ?? '') : ''}</td>
                  <td className="num px-2 py-1 text-right" style={CELL_BORDER}>{qtyf(l.qty)}</td>
                  <td className="num px-2 py-1 text-right" style={CELL_BORDER}>{b ? inr(lineRate(b)) : '—'}</td>
                  {Q.map((s) => {
                    const v = qrate(view, s, l.boqRef);
                    const isLo = lo !== null && v === lo.rate && v > 0;
                    return (
                      <td
                        key={s}
                        className="num px-2 py-1 text-right"
                        style={{
                          ...CELL_BORDER,
                          background: isLo ? 'var(--panel-2)' : undefined,
                          color: isLo ? 'var(--ok, #16a34a)' : undefined,
                          fontWeight: isLo ? 700 : undefined,
                        }}
                      >
                        {v > 0 ? inr(v) : '—'}
                      </td>
                    );
                  })}
                  <td className="num px-2 py-1 text-right font-semibold" style={CELL_BORDER}>{lo ? inr(lo.rate) : '—'}</td>
                  <td className="px-2 py-1" style={CELL_BORDER}>
                    <select
                      className="w-[150px] rounded px-1.5 py-1 text-[12.5px] outline-none"
                      style={INP_STYLE}
                      value={sid}
                      onChange={(e) => p.onAward(l.boqRef, e.target.value)}
                    >
                      <option value="">—</option>
                      {Q.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </td>
                  <td className="num px-2 py-1 text-right" style={CELL_BORDER}>
                    {sid ? inr(qrate(view, sid, l.boqRef) * l.qty) : ''}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot style={{ background: 'var(--panel-2)' }}>
            {fixedRows.map((fr) => (
              <tr key={fr.label}>
                <td colSpan={5} className="num px-2 py-1 text-right font-semibold" style={CELL_BORDER}>{fr.label}</td>
                {Q.map((s) => (
                  <td key={s} className="num px-2 py-1 text-right" style={{ ...CELL_BORDER, fontWeight: fr.bold ? 700 : undefined }}>
                    {fr.fn(s)}
                  </td>
                ))}
                <td colSpan={3} style={CELL_BORDER} />
              </tr>
            ))}
            {termRowsDef.map((tr) => (
              <tr key={tr.key}>
                <td colSpan={5} className="num px-2 py-1 text-right" style={CELL_BORDER}>{tr.label}</td>
                {Q.map((s) => (
                  <td key={s} className="px-2 py-1 text-right" style={CELL_BORDER}>
                    <input
                      inputMode="decimal"
                      className="num w-[88px] rounded px-1 text-right text-[12px] outline-none"
                      style={TERM_INPUT}
                      value={terms.get(s)?.[tr.key] ?? ''}
                      placeholder={tr.key === 'gst' ? '0' : ''}
                      onBlur={(e) => p.onTerm(s, tr.key, e.target.value)}
                    />
                  </td>
                ))}
                <td colSpan={3} style={CELL_BORDER} />
              </tr>
            ))}
          </tfoot>
        </table>
        <p className="mt-2 mb-0 text-[12px]" style={{ color: 'var(--muted)' }}>
          Ranking uses the landed total (basic plus GST plus freight) of suppliers who quoted every item. A supplier with a partial quote is shown but not ranked.
        </p>
      </div>
    </Panel>
  );
}

/* ================================================================== */
/*  RFQ tab                                                           */
/* ================================================================== */

interface RfqTabProps {
  rfqs: RecordRow[];
  /** BOQ indent rows: the form's linked-indent quantities are derived from them. */
  indents: RecordRow[];
  selId: string;
  onSelect: (id: string) => void;
  quotes: RecordRow[];
  view: RfqView | undefined;
  boq: RecordRow[];
  boqByRef: Map<string, RecordRow>;
  indented: Map<string, number>;
  status: string;
  onStatus: (s: string) => void;
  rfqForm: RecordRow | 'new' | null;
  onNew: () => void;
  onEdit: (r: RecordRow) => void;
  onCloseForm: () => void;
  onSaveForm: () => void;
  formBusy: boolean;
  formErr: string;
  item: string;
  setItem: (v: string) => void;
  prRef: string;
  setPrRef: (v: string) => void;
  dueDate: string;
  setDueDate: (v: string) => void;
  vendorsInvited: string;
  setVendorsInvited: (v: string) => void;
  remarks: string;
  setRemarks: (v: string) => void;
  statusWord: string;
  setStatusWord: (v: string) => void;
  lines: Record<string, string>;
  setLines: (v: Record<string, string>) => void;
  filter: string;
  setFilter: (v: string) => void;
  nSel: number;
  total: number;
  rfqDate: string;
  setRfqDate: (v: string) => void;
  deliverySite: string;
  setDeliverySite: (v: string) => void;
  subject: string;
  setSubject: (v: string) => void;
  rfqTerms: string;
  setRfqTerms: (v: string) => void;
  supList: RfqSupplierRow[];
  setSupList: (v: RfqSupplierRow[]) => void;
  termRows: Record<string, RfqTermRow>;
  setTermRows: (v: Record<string, RfqTermRow>) => void;
  rfqFiles: FileValue[];
  setRfqFiles: (v: FileValue[]) => void;
  rfqFilesErr: string;
  setRfqFilesErr: (v: string) => void;
  /** Vendor master rows — the "Vendors invited" picker's options. */
  vendorMasters: RecordRow[];
  rateDraft: Record<string, Record<string, string>>;
  setRateCell: (s: string, b: string, v: string) => void;
  onSaveRates: () => void;
  pasteSup: string;
  setPasteSup: (v: string) => void;
  pasteText: string;
  setPasteText: (v: string) => void;
  onPaste: () => void;
  onImportSheet: (f: File) => void;
  importRef: { current: HTMLInputElement | null };
  onPrintRfq: () => void;
  onCsvRatesheet: () => void;
  onCompare: (id: string, comm?: boolean) => void;
}

function RfqTab(p: RfqTabProps) {
  const rfq = p.rfqs.find((r) => r.id === p.selId);
  const showList = rfq === undefined && p.rfqForm === null;
  // Local const so the `view` narrowing survives into the .map() callbacks
  // below — narrowing `p.view` (a property access) is not kept across them.
  const view = p.view;
  /* RFQ list filters (only shown when no RFQ is open). */
  const [listQ, setListQ] = useState('');
  const [listStatus, setListStatus] = useState('');

  /* Per-RFQ quotation line counts and the search/status-filtered list. */
  const quotesByRfq = useMemo(() => {
    const m = new Map<string, number>();
    for (const q of p.quotes) {
      const k = String(q.data.rfqRef ?? '');
      if (k) m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  }, [p.quotes]);
  const listQuery = listQ.trim().toLowerCase();
  const listRows = useMemo(() => {
    return p.rfqs.filter((r) => {
      const st = String(r.data.status ?? '');
      if (listStatus && st !== listStatus) return false;
      if (!listQuery) return true;
      return [r.ref, r.data.item, r.data.subject, r.data.prRef, r.data.remarks, st].some((v) =>
        String(v ?? '').toLowerCase().includes(listQuery),
      );
    });
  }, [p.rfqs, listQuery, listStatus]);
  const listStatuses = useMemo(() => {
    const present = new Set(p.rfqs.map((r) => String(r.data.status ?? '')));
    return RFQ_STATUSES.filter((s) => present.has(s));
  }, [p.rfqs]);
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const isOverdue = (r: RecordRow): boolean => {
    const st = String(r.data.status ?? '');
    if (['Awarded', 'PO placed', 'Closed'].includes(st)) return false;
    const d = new Date(String(r.data.dueDate ?? ''));
    return !Number.isNaN(d.getTime()) && d.getTime() < startOfToday.getTime();
  };

  return (
    <div className="space-y-4">
      {p.rfqForm ? (
        <Panel title={p.rfqForm === 'new' ? 'New RFQ' : `Edit ${String(p.rfqForm.data.item ?? p.rfqForm.ref)}`} bodyless>
          <div className="p-3">
            <RfqFormBody
              existing={p.rfqForm}
              boq={p.boq}
              indented={p.indented}
              item={p.item} setItem={p.setItem}
              prRef={p.prRef} setPrRef={p.setPrRef}
              remarks={p.remarks} setRemarks={p.setRemarks}
              err={p.formErr}
              suppliers={p.supList} setSuppliers={p.setSupList}
              terms={p.termRows} setTerms={p.setTermRows}
              files={p.rfqFiles} setFiles={p.setRfqFiles}
              filesUploadError={p.rfqFilesErr} setFilesUploadError={p.setRfqFilesErr}
              rfqDate={p.rfqDate} setRfqDate={p.setRfqDate}
              deliverySite={p.deliverySite} setDeliverySite={p.setDeliverySite}
              subject={p.subject} setSubject={p.setSubject}
              rfqTerms={p.rfqTerms} setRfqTerms={p.setRfqTerms}
              sourceNote={p.prRef ? `Source: indent ${p.prRef}` : 'Source: BOQ balances'}
              vendorMasters={p.vendorMasters}
              indents={p.indents}
              rfqs={p.rfqs}
            />
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="small" onClick={p.onCloseForm}>Cancel</Button>
              <Button variant="primary" disabled={p.formBusy} onClick={p.onSaveForm}>
                {p.formBusy ? 'Saving…' : 'Save RFQ'}
              </Button>
            </div>
          </div>
        </Panel>
      ) : (
        <Panel title="RFQ register" bodyless>
          <div className="flex flex-wrap items-center gap-2 p-3">
            <Button variant="primary" onClick={p.onNew}>New RFQ</Button>
            <div style={{ flex: 1, minWidth: 260 }}>
              <select
                className={INP}
                style={{ ...INP_STYLE, marginTop: 0, width: '100%' }}
                value={p.selId}
                onChange={(e) => p.onSelect(e.target.value)}
              >
                {p.rfqs.length === 0 ? <option value="">No RFQs</option> : null}
                {p.rfqs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {String(r.ref)}{String(r.data.item ?? '').trim() !== String(r.ref) ? ` (${String(r.data.item)})` : ''}
                    {` (${fmtDay(r.data.dueDate)})`}
                  </option>
                ))}
              </select>
            </div>
            {rfq ? (
              <>
                <Button variant="small" onClick={() => p.onEdit(rfq)}>Edit items</Button>
                <Button variant="small" onClick={() => p.onCompare(rfq.id)}>Comparative statement</Button>
                <Button variant="small" onClick={p.onPrintRfq}>Print RFQ</Button>
                <Button variant="small" onClick={p.onCsvRatesheet}>Rate sheet CSV</Button>
              </>
            ) : null}
          </div>
        </Panel>
      )}

      {rfq && view && !p.rfqForm ? (
        <>
          {/* status strip */}
          <Panel bodyless>
            <div className="flex flex-wrap items-center gap-3 p-3">
              <span className="text-[12.5px]" style={{ color: 'var(--muted)' }}>Status</span>
              <select
                className="rounded px-2 py-1 text-[12.5px] outline-none"
                style={INP_STYLE}
                value={p.status}
                onChange={(e) => p.onStatus(e.target.value)}
              >
                {RFQ_STATUSES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
              <Chip tone={RFQ_STATUS_TONE[p.status] ?? 'mute'}>{p.status || '—'}</Chip>
              <span className="text-[12px]" style={{ color: 'var(--muted)' }}>
                {view.sups.length} supplier(s) · {view.lines.length} item(s)
              </span>
            </div>
          </Panel>

          {/* the quotes grid: every vendor side by side, lowest highlighted */}
          <Panel title="Enter quotation rates" bodyless>
            <div className="p-3">
              <p className="m-0 mb-2 text-[12.5px]" style={{ color: 'var(--muted)' }}>
                Type rates straight into the table (all vendors side by side), paste a column of rates for one vendor, or import the rate sheet with one column per vendor. Quotes save to the RFQ quotes register.
              </p>
              <div className="overflow-x-auto rounded" style={CELL_BORDER}>
                <table className="w-full border-collapse text-[12.5px]" style={{ minWidth: 560 + view.sups.length * 110 }}>
                  <thead style={{ background: 'var(--panel-2)' }}>
                    <tr>
                      <th className="px-2 py-1 text-left" style={TH}>Item no</th>
                      <th className="px-2 py-1 text-left" style={{ ...TH, minWidth: 180 }}>Description</th>
                      <th className="px-2 py-1 text-right" style={TH}>Qty</th>
                      <th className="px-2 py-1 text-right" style={TH}>BOQ rate</th>
                      {view.sups.map((s) => (
                        <th key={s} className="num px-2 py-1 text-right" style={TH}>{s}</th>
                      ))}
                      <th className="px-2 py-1 text-right" style={TH}>Lowest</th>
                    </tr>
                  </thead>
                  <tbody>
                    {view.lines.map((l) => {
                      const b = p.boqByRef.get(l.boqRef);
                      const lo = lowestOf(view, l.boqRef, false);
                      return (
                        <tr key={l.boqRef}>
                          <td className="num px-2 py-1" style={CELL_BORDER}>{l.boqRef}</td>
                          <td className="px-2 py-1" style={CELL_BORDER}>{b ? String(b.data.description ?? '') : l.boqRef}</td>
                          <td className="num px-2 py-1 text-right" style={CELL_BORDER}>{qtyf(l.qty)}</td>
                          <td className="num px-2 py-1 text-right" style={CELL_BORDER}>{b ? inr(lineRate(b)) : '—'}</td>
                          {view.sups.map((s) => {
                            const stored = qrate(view, s, l.boqRef);
                            const draft = p.rateDraft[s]?.[l.boqRef] ?? '';
                            const isLo = lo !== null && draft !== '' && Number(draft) === lo.rate;
                            return (
                              <td key={s} style={{ ...CELL_BORDER, background: isLo ? 'var(--panel-2)' : undefined }}>
                                <input
                                  inputMode="decimal"
                                  className="num w-[84px] bg-transparent px-1 text-right text-[12.5px] outline-none"
                                  style={{ border: 'none' }}
                                  placeholder={stored > 0 ? String(stored) : ''}
                                  value={draft}
                                  onChange={(e) => p.setRateCell(s, l.boqRef, e.target.value)}
                                />
                              </td>
                            );
                          })}
                          <td className="num px-2 py-1 text-right font-semibold" style={CELL_BORDER}>{lo ? inr(lo.rate) : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  disabled={Object.values(p.rateDraft).every((m) => Object.values(m).every((x) => x === ''))}
                  onClick={p.onSaveRates}
                >
                  Save rates to quotations
                </Button>
                <label className="flex items-center gap-2 text-[12.5px]" style={{ color: 'var(--muted)' }}>
                  Paste a column of rates for
                  <select
                    className={INP}
                    style={{ ...INP_STYLE, marginTop: 0, width: 180 }}
                    value={p.pasteSup}
                    onChange={(e) => p.setPasteSup(e.target.value)}
                  >
                    <option value="">— pick a supplier —</option>
                    {view.sups.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
                <div style={{ flex: 1, minWidth: 220 }}>
                  <input
                    className={INP}
                    style={{ ...INP_STYLE, marginTop: 0 }}
                    placeholder="Paste one rate per line, in the item order"
                    value={p.pasteText}
                    onChange={(e) => p.setPasteText(e.target.value)}
                  />
                </div>
                <Button variant="small" onClick={p.onPaste}>Apply pasted rates</Button>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <input
                  ref={p.importRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) p.onImportSheet(f);
                    e.target.value = '';
                  }}
                />
                <Button variant="small" onClick={() => p.importRef.current?.click()}>
                  Import rate sheet (one column per vendor)
                </Button>
                <span className="text-[12px]" style={{ color: 'var(--muted)' }}>
                  Fill the exported sheet — one column per vendor, terms in the labelled rows — and import it back. A vendor name not yet on the RFQ is added.
                </span>
              </div>
            </div>
          </Panel>

          {/* stored quotes for this RFQ */}
          <Panel title={`Quotations on ${String(rfq.data.item ?? rfq.ref)}`} bodyless>
            <div className="overflow-x-auto p-3">
              <DataTable
                dense
                columns={[
                  { key: 'vendor', label: 'Vendor' },
                  { key: 'boq', label: 'BOQ item' },
                  { key: 'rate', label: 'Rate (₹)', align: 'right' },
                  { key: 'total', label: 'Amount (₹)', align: 'right' },
                  { key: 'days', label: 'Delivery (d)', align: 'right' },
                  { key: 'pay', label: 'Payment terms' },
                  { key: 'status', label: 'Status', align: 'right' },
                ]}
                rows={
                  p.quotes
                    .filter((q) => String(q.data.rfqRef ?? '') === rfq.ref)
                    .map((q) => [
                      String(q.data.vendor ?? ''),
                      String(q.data.boqRef ?? ''),
                      <span key="r" className="num">₹{inr(Number(q.data.unitRate ?? 0))}</span>,
                      <span key="t" className="num">₹{inr(Number(q.data.totalAmount ?? 0))}</span>,
                      String(q.data.deliveryDays ?? '—'),
                      String(q.data.paymentTerms ?? '—'),
                      <Chip key="s" tone="info">{String(q.data.status ?? 'Received')}</Chip>,
                    ])
                }
                empty="No quotations yet. Use the grid above, the paste box or the rate-sheet import."
              />
            </div>
          </Panel>
        </>
      ) : null}

      {showList ? (
        <Panel
          title="RFQ list"
          sub={
            listRows.length === p.rfqs.length
              ? `${p.rfqs.length} RFQ${p.rfqs.length === 1 ? '' : 's'}`
              : `${listRows.length} of ${p.rfqs.length} RFQs`
          }
          bodyless
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                value={listQ}
                onChange={(e) => setListQ(e.target.value)}
                placeholder="Search RFQ no, subject, indent, status…"
                aria-label="Search RFQs"
                className="rounded px-2.5 py-[6px] text-[13px] outline-none sm:w-64"
                style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
              />
              <select
                aria-label="Filter by status"
                className="rounded px-2.5 py-[6px] text-[13px] outline-none"
                style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
                value={listStatus}
                onChange={(e) => setListStatus(e.target.value)}
              >
                <option value="">All statuses</option>
                {listStatuses.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
          }
        >
          <div className="overflow-x-auto">
            {listRows.length === 0 ? (
              <div className="px-4 py-10 text-center text-[13px]" style={{ color: 'var(--muted)' }}>
                {p.rfqs.length === 0 ? 'No RFQs yet. Create one with New RFQ.' : 'No RFQs match the search.'}
              </div>
            ) : (
              <table className="w-full border-collapse text-[12.5px]">
                <thead>
                  <tr>
                    {[
                      ['RFQ no', 'left'],
                      ['Subject', 'left'],
                      ['Due', 'left'],
                      ['Source', 'left'],
                      ['Items', 'right'],
                      ['Suppliers', 'right'],
                      ['Quotes', 'right'],
                      ['Status', 'left'],
                      ['', 'right'],
                    ].map(([label, align]) => (
                      <th
                        key={label || 'a'}
                        className="px-3 py-[8px] text-[11.5px] font-semibold whitespace-nowrap"
                        style={{
                          textAlign: align as 'left' | 'right',
                          color: 'var(--muted)',
                          borderBottom: '1px solid var(--line)',
                          background: '#fafbfa',
                        }}
                      >
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {listRows.map((r) => {
                    const st = String(r.data.status ?? '');
                    const subject = String(r.data.subject ?? '').trim();
                    const item = String(r.data.item ?? r.ref);
                    const overdue = isOverdue(r);
                    const nQuotes = quotesByRfq.get(r.ref) ?? 0;
                    return (
                      <tr
                        key={r.id}
                        className="cursor-pointer hover:bg-[#fafbfa]"
                        style={{ userSelect: 'none' }}
                        onClick={() => p.onSelect(r.id)}
                      >
                        <td className="px-3 py-[9px]" style={{ borderBottom: '1px solid var(--line-2)' }}>
                          <span className="num block text-[13px] font-semibold" style={{ color: 'var(--text)' }}>{item}</span>
                          {r.data.item && r.data.item !== r.ref ? (
                            <span className="num block text-[11px]" style={{ color: 'var(--faint)' }}>{r.ref}</span>
                          ) : null}
                        </td>
                        <td className="max-w-[260px] px-3 py-[9px]" style={{ borderBottom: '1px solid var(--line-2)' }}>
                          {subject ? (
                            <span className="block truncate" title={subject}>{subject}</span>
                          ) : (
                            <span style={{ color: 'var(--faint)' }}>—</span>
                          )}
                        </td>
                        <td className="px-3 py-[9px] whitespace-nowrap" style={{ borderBottom: '1px solid var(--line-2)' }}>
                          <span style={overdue ? { color: 'var(--danger)', fontWeight: 600 } : undefined}>
                            {fmtDay(r.data.dueDate)}
                          </span>
                          {overdue ? (
                            <span className="ml-1.5 text-[11px] font-medium" style={{ color: 'var(--danger)' }}>Overdue</span>
                          ) : null}
                        </td>
                        <td className="px-3 py-[9px] whitespace-nowrap" style={{ borderBottom: '1px solid var(--line-2)' }}>
                          {String(r.data.prRef ?? '') || (
                            <span className="rounded px-1.5 py-[1px] text-[11px]" style={{ background: 'var(--panel-2)', color: 'var(--muted)' }}>BOQ</span>
                          )}
                        </td>
                        <td className="num px-3 py-[9px] text-right" style={{ borderBottom: '1px solid var(--line-2)' }}>
                          {linesOf(r).length}
                        </td>
                        <td className="num px-3 py-[9px] text-right" style={{ borderBottom: '1px solid var(--line-2)' }}>
                          {suppliersOf(r).length}
                        </td>
                        <td className="num px-3 py-[9px] text-right" style={{ borderBottom: '1px solid var(--line-2)' }}>
                          {nQuotes > 0 ? (
                            <span className="font-semibold" style={{ color: 'var(--ok)' }}>{nQuotes}</span>
                          ) : (
                            <span style={{ color: 'var(--faint)' }}>0</span>
                          )}
                        </td>
                        <td className="px-3 py-[9px] whitespace-nowrap" style={{ borderBottom: '1px solid var(--line-2)' }}>
                          <Chip tone={RFQ_STATUS_TONE[st] ?? 'mute'}>{st || '—'}</Chip>
                        </td>
                        <td
                          className="px-3 py-[9px] text-right"
                          style={{ borderBottom: '1px solid var(--line-2)' }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Button variant="small" onClick={() => p.onSelect(r.id)}>Open</Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </Panel>
      ) : null}
    </div>
  );
}
