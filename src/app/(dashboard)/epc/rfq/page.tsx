'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';

import { RFQ_DEFAULT_TERMS, RfqFormBody, blankRfqItem, checkRfqIndentQty, computeIndentQty, type RfqItemRow, type RfqSupplierRow, type RfqTermRow } from '@/components/RfqFormBody';
import {
  Button, Chip, DataTable, Grid, KpiGrid, Notice, PageHead, Panel,
} from '@/components/ui';
import { counts, isoDay, linesOf } from '@/components/IndentDialog';
import { ApiRequestError } from '@/lib/api';
import { linesOfRfq, rfqActive, supplierContact, suppliersOf, termsOf } from '@/lib/comparative';
import { toast } from '@/components/toast';
import { openPrintReportBatch, type ReportSpec } from '@/lib/print-report';
import { projects, records } from '@/lib/services';
import type { FileValue, RecordRow, RecordType } from '@/lib/types';

/* ------------------------------------------------------------------ */
/*  Keys                                                               */
/* ------------------------------------------------------------------ */

const RFQ_KEY = 'rfq_registers';
const QUOTE_KEY = 'rfq_quotes';
const BOQ_KEY = 'boq_register';
const IND_KEY = 'boq_indents';

/* The register's status words — the plain issuance ladder the operator drives
   with the row's own dropdown: Draft → Ready to issue → Issued, or withdraw
   with Cancelled. No approval chain behind any of them. */
const RFQ_STATUSES = ['Draft', 'Ready to issue', 'Issued', 'Cancelled'];
/** Colour per status word — the dot swatch next to the row's dropdown. */
const RFQ_STATUS_COLOR: Record<string, string> = {
  Draft: 'var(--muted)',
  'Ready to issue': 'var(--accent)',
  Issued: 'var(--success, #16a34a)',
  Cancelled: 'var(--danger)',
};
const QUOTE_STATUS_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  Received: 'info',
  'Under evaluation': 'warn',
  Accepted: 'ok',
  Rejected: 'bad',
};

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

/** Today as YYYY-MM-DD from LOCAL date pieces. toISOString() is UTC: at
 *  UTC+5:30 the first 5:30 of the morning would report yesterday. */
function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addDaysIso(base: string, days: number): string {
  // Local midnight: a UTC parse of 'yyyy-mm-dd' would shift the day for
  // UTC+ offsets (KEC runs at UTC+5:30) and toISOString() would shift it back.
  const d = new Date(Number(base.slice(0, 4)), Number(base.slice(5, 7)) - 1, Number(base.slice(8, 10)));
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The desk's date format, dd-mm-yyyy: the `rfqDate` text field stores and
 *  prints exactly what the operator typed — no ISO conversion. */
function todayDmy(): string {
  const d = new Date();
  return String(d.getDate()).padStart(2, '0') + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getFullYear());
}

function fmtDay(v: unknown): string {
  if (v === null || v === undefined || String(v).trim() === '') return '—';
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function inr(n: number): string {
  return (n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function qtyf(n: number): string {
  return (n || 0).toLocaleString('en-IN');
}

/* ------------------------------------------------------------------ */
/*  Quote comparison group                                             */
/* ------------------------------------------------------------------ */

interface QuoteGroup {
  boqRef: string;
  boqDesc: string;
  unit: string;
  boqQty: number;
  quotes: RecordRow[];
}

/* ------------------------------------------------------------------ */
/*  Page                                                                */
/* ------------------------------------------------------------------ */

export default function EpcRfqPage() {
  const router = useRouter();
  const [tab, setTab] = useState<'create' | 'quote' | 'compare' | 'coverage'>('create');
  const [rfqType, setRfqType] = useState<RecordType | null>(null);
  const [quoteType, setQuoteType] = useState<RecordType | null>(null);
  const [rfqs, setRfqs] = useState<RecordRow[]>([]);
  const [quotes, setQuotes] = useState<RecordRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  /* RFQ editor */
  const [rfqForm, setRfqForm] = useState<RecordRow | 'new' | null>(null);
  const [rfqBusy, setRfqBusy] = useState(false);
  const [rfqItem, setRfqItem] = useState('');
  const [rfqPrRef, setRfqPrRef] = useState('');
  const [rfqDueDate, setRfqDueDate] = useState('');
  const [rfqVendorsInvited, setRfqVendorsInvited] = useState('0');
  const [rfqRemarks, setRfqRemarks] = useState('');
  const [rfqStatus, setRfqStatus] = useState('Not yet issued');
  const [rfqLines, setRfqLines] = useState<Record<string, string>>({});
  const [rfqErr, setRfqErr] = useState('');
  /* The desk's New RFQ dialog head fields: date, delivery site, subject and
     the terms printed on the RFQ. */
  const [rfqDate, setRfqDate] = useState('');
  const [rfqDeliverySite, setRfqDeliverySite] = useState('');
  const [rfqSubject, setRfqSubject] = useState('');
  const [rfqTerms, setRfqTerms] = useState(RFQ_DEFAULT_TERMS);
  /* RFQ attachments (the register's `files` field) and the upload section's
     last error, cleared on the next successful batch. */
  const [rfqFiles, setRfqFiles] = useState<FileValue[]>([]);
  const [rfqFilesErr, setRfqFilesErr] = useState('');
  /* The redesigned item table: one RFQ mixing BOQ, indent and manual items.
     Reset per editor open; saved alongside the legacy `lines`. */
  const [rfqItems, setRfqItems] = useState<RfqItemRow[]>([]);
  /* The RFQ's own project scoping field (a row the operator picks). The
     register keeps the row's `projectId`; this editor only adds items. */
  const [rfqProject, setRfqProject] = useState('');
  /** The row id whose inline status dropdown save is in flight — one save at
      a time; while it runs the dropdown shows "…" and is inert. */
  const [rfqStatusBusy, setRfqStatusBusy] = useState('');

  /* BOQ + indents feed the shared form's item table and its balance column. */
  const [boq, setBoq] = useState<RecordRow[]>([]);
  const [indents, setIndents] = useState<RecordRow[]>([]);
  /* Vendor master: the New RFQ form's invite picker draws its options from
     this register, so vendors are picked, not typed. */
  const [vendorMasters, setVendorMasters] = useState<RecordRow[]>([]);

  /* Register-table filters, the desk's dynamic set: status, BOQ number,
     project and PR/indent. Options derive from the data already on this
     screen — the RFQ rows, the indent lines behind them and the BOQ
     register — so a value can be picked only while some row carries it. */
  const [rfRegStatus, setRfRegStatus] = useState('');
  const [rfRegBoq, setRfRegBoq] = useState('');
  const [rfRegProject, setRfRegProject] = useState('');
  const [rfRegPr, setRfRegPr] = useState('');
  /* The redesigned register's three extra filters: the source mix, an
     invited vendor, and a due-on-or-after date. */
  const [rfRegSource, setRfRegSource] = useState('');
  const [rfRegVendor, setRfRegVendor] = useState('');
  const [rfRegDueFrom, setRfRegDueFrom] = useState('');

  /* Quotation-table filters: BOQ, RFQ and vendor. Options derive from the
     quote lines on this screen, so a value appears only while some line
     carries it. */
  const [qRegBoq, setQRegBoq] = useState('');
  const [qRegRfq, setQRegRfq] = useState('');
  const [qRegVendor, setQRegVendor] = useState('');
  /** Names for the project select: the rows only carry ids. */
  const [rfProjectNames, setRfProjectNames] = useState<Record<string, string>>({});
  useEffect(() => {
    void projects.list()
      .then((list) => setRfProjectNames(Object.fromEntries(list.map((p) => [p.id, p.name]))))
      .catch(() => setRfProjectNames({}));
  }, []);

  /** The row's inline status dropdown: save one of the four ladder words
      and the register re-reads. No approval chain sits behind it. */
  async function setRfqRowStatus(r: RecordRow, status: string): Promise<void> {
    setRfqStatusBusy(r.id);
    try {
      await records.update(RFQ_KEY, r.id, { data: { status } });
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not update the RFQ status.', 'warn');
    } finally {
      setRfqStatusBusy('');
    }
  }

  /** BOQ item ref → the document number that groups it. */
  const boqNoMap = useMemo(
    () => new Map(boq.map((b) => [b.ref, String(b.data.boqNo ?? '').trim()])),
    [boq],
  );

  /** The register's distinct BOQ numbers: each RFQ's own lines (or its head
   *  reference on old rows) mapped to the item's document number. */
  const rfBoqNoOptions = useMemo(() => {
    const ofLines = (lines: Array<{ boqRef: string }>): string[] =>
      [...new Set(lines.map((l) => boqNoMap.get(l.boqRef) ?? ''))].filter((v) => v !== '');
    const seen = new Set<string>();
    for (const r of rfqs) {
      for (const n of ofLines(linesOf(r))) seen.add(n);
      const head = boqNoMap.get(String(r.data.boqRef ?? '').trim()) ?? '';
      if (head) seen.add(head);
    }
    return [...seen];
  }, [rfqs, boqNoMap]);

  const rfProjectIds = useMemo(
    () => [...new Set(rfqs.map((r) => (r.projectId ? String(r.projectId) : '')).filter((v) => v !== ''))],
    [rfqs],
  );

  /** The PR / indent references the register's RFQs can be narrowed by:
   *  the live indents' PR numbers (the indent ref when no PR no is set). */
  const rfPrOptions = useMemo(() => {
    const seen = new Set<string>();
    for (const p of indents) {
      if (!counts(p)) continue;
      const label = String(p.data.prNo ?? '').trim() || p.ref;
      if (label !== '') seen.add(label);
    }
    return [...seen];
  }, [indents]);

  /** The BOQ items a chosen PR / indent covers, so the filter narrows the
   *  register to the RFQs that document's lines reach. */
  const prCoveredRefs = useMemo(() => {
    if (!rfRegPr) return null;
    const target = (indents ?? []).find(
      (p) => counts(p) && (String(p.data.prNo ?? '').trim() || p.ref) === rfRegPr,
    );
    if (target) return new Set(linesOf(target).map((l) => l.boqRef));
    return null;
  }, [rfRegPr, indents]);

  /** The procurement source(s) an RFQ row carries: the redesigned rows name
   *  them on their `rfqItems` rows; a legacy row infers them from its own
   *  fields (head prRef → indent, own BOQ lines → BOQ, else manual). One
   *  RFQ mixing three sources reads `BOQ + Indent + Manual`. */
  const rfqSourceOf = useCallback((r: RecordRow): string => {
    const rawItems = Array.isArray(r.data.rfqItems) ? r.data.rfqItems : [];
    const set = new Set<string>();
    for (const it of rawItems) {
      if (it && typeof it === 'object' && !Array.isArray(it)) {
        const s = String((it as Record<string, unknown>).source ?? '').trim();
        if (s === 'boq' || s === 'indent' || s === 'manual') set.add(s);
      }
    }
    if (set.size === 0) {
      if (String(r.data.prRef ?? '').trim() !== '') set.add('indent');
      else if (linesOf(r).length > 0 || String(r.data.boqRef ?? '').trim() !== '') set.add('boq');
      else set.add('manual');
    }
    const label = (s: string) => (s === 'boq' ? 'BOQ' : s === 'indent' ? 'Indent' : 'Manual');
    return ['boq', 'indent', 'manual'].filter((s) => set.has(s)).map(label).join(' + ');
  }, []);

  /** The distinct source mixes across the register — the Source filter's options. */
  const rfSourceOptions = useMemo(() => [...new Set(rfqs.map(rfqSourceOf))], [rfqs, rfqSourceOf]);
  /** The distinct invited vendors across the register — the Vendor filter's options. */
  const rfVendorOptions = useMemo(() => {
    const seen = new Set<string>();
    for (const r of rfqs) for (const v of suppliersOf(r, quotes)) if (v !== '') seen.add(v);
    return [...seen].sort((a, b) => a.localeCompare(b));
  }, [rfqs, quotes]);

  /** The register table after all seven filters: BOQ matches a row's own
   *  lines or head reference, PR/indent matches through the covered BOQ
   *  items, project and status match directly, and the redesigned register
   *  adds source mix, invited vendor and due-on-or-after. */
  const rfFiltered = useMemo(() => {
    return rfqs.filter((r) => {
      if (rfRegStatus && String(r.data.status ?? '') !== rfRegStatus) return false;
      if (rfRegProject && String(r.projectId ?? '') !== rfRegProject) return false;
      if (rfRegSource && rfqSourceOf(r) !== rfRegSource) return false;
      if (rfRegVendor && !suppliersOf(r, quotes).includes(rfRegVendor)) return false;
      if (rfRegDueFrom) {
        const due = String(r.data.dueDate ?? '').trim();
        if (due === '' || due < rfRegDueFrom) return false; // due on or after the picked day
      }
      const ownNos = new Set(
        [...linesOf(r).map((l) => boqNoMap.get(l.boqRef) ?? ''), boqNoMap.get(String(r.data.boqRef ?? '').trim()) ?? '']
          .filter((v) => v !== ''),
      );
      if (rfRegBoq && !ownNos.has(rfRegBoq)) return false;
      if (prCoveredRefs) {
        const refs = linesOf(r).map((l) => l.boqRef);
        const head = String(r.data.boqRef ?? '').trim();
        if (head) refs.push(head);
        if (!refs.some((ref) => prCoveredRefs.has(ref))) return false;
      }
      return true;
    });
  }, [rfqs, rfRegStatus, rfRegProject, rfRegBoq, rfRegPr, rfRegSource, rfRegVendor, rfRegDueFrom, prCoveredRefs, boqNoMap, rfqSourceOf, quotes]);

  const rfAnyFilter = rfRegStatus !== '' || rfRegBoq !== '' || rfRegProject !== '' || rfRegPr !== '' || rfRegSource !== '' || rfRegVendor !== '' || rfRegDueFrom !== '';

  const qBoqOptions = useMemo(
    () => [...new Set(quotes.map((q) => String(q.data.boqRef ?? '').trim()).filter((v) => v !== ''))],
    [quotes],
  );
  const qRfqOptions = useMemo(
    () => [...new Set(quotes.map((q) => String(q.data.rfqRef ?? '').trim()).filter((v) => v !== ''))],
    [quotes],
  );
  const qVendorOptions = useMemo(
    () => [...new Set(quotes.map((q) => String(q.data.vendor ?? '').trim()).filter((v) => v !== ''))],
    [quotes],
  );

  /** The quote table after all three filters: BOQ / RFQ / vendor, each
   *  matching the quote line's own fields. */
  const qFiltered = useMemo(() => {
    return quotes.filter((q) => {
      if (qRegBoq && String(q.data.boqRef ?? '').trim() !== qRegBoq) return false;
      if (qRegRfq && String(q.data.rfqRef ?? '').trim() !== qRegRfq) return false;
      if (qRegVendor && String(q.data.vendor ?? '').trim() !== qRegVendor) return false;
      return true;
    });
  }, [quotes, qRegBoq, qRegRfq, qRegVendor]);

  const qAnyFilter = qRegBoq !== '' || qRegRfq !== '' || qRegVendor !== '';
  /* Invited suppliers and quote terms for the current RFQ dialog. The
     shared form writes the Vendors invited picker straight into these rows,
     so the dropdown and the Suppliers invited table are one list. */
  const [rfqSupList, setRfqSupList] = useState<RfqSupplierRow[]>([]);
  const [rfqTermRows, setRfqTermRows] = useState<Record<string, RfqTermRow>>({});

  const indented = useMemo(() => {
    const byRef = new Map<string, number>();
    for (const p of indents) {
      if (!counts(p)) continue;
      for (const l of linesOf(p)) byRef.set(l.boqRef, (byRef.get(l.boqRef) ?? 0) + l.qty);
    }
    return byRef;
  }, [indents]);

  /* BOQ items and the indents behind them, per RFQ, for the register table:
     the BOQ column lists the RFQ's own lines (head boqRef for old rows), the
     Indents column the live indents that carry those BOQ items plus the
     linked PR / indent reference. */
  const rfqSources = useMemo(() => {
    const indentByBoq = new Map<string, Set<string>>();
    for (const p of indents) {
      if (!counts(p)) continue;
      const label = String(p.data.prNo ?? '').trim() || p.ref;
      for (const l of linesOf(p)) {
        const set = indentByBoq.get(l.boqRef) ?? new Set<string>();
        set.add(label);
        indentByBoq.set(l.boqRef, set);
      }
    }
    const out = new Map<string, { boq: string[]; indents: string[] }>();
    for (const r of rfqs) {
      const boqSet = new Set<string>();
      for (const l of linesOf(r)) boqSet.add(l.boqRef);
      const head = String(r.data.boqRef ?? '').trim();
      if (boqSet.size === 0 && head) boqSet.add(head);
      // The redesigned per-item table: its BOQ / indent-sourced items also
      // count toward the register's BOQ and Indent columns.
      const items = Array.isArray(r.data.rfqItems) ? r.data.rfqItems : [];
      const indRefSet = new Set<string>();
      for (const it of items) {
        if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
        const row = it as Record<string, unknown>;
        const code = String(row.itemCode ?? '').trim();
        if (code !== '') boqSet.add(code);
        if (String(row.source ?? '').trim() === 'indent') {
          const sref = String(row.sourceRef ?? '').trim();
          if (sref !== '') indRefSet.add(sref);
        }
      }
      const boq = Array.from(boqSet).sort((a, b) => a.localeCompare(b));
      const indSet = new Set<string>();
      for (const b of boq) for (const n of indentByBoq.get(b) ?? []) indSet.add(n);
      for (const n of indRefSet) indSet.add(n);
      const prRef = String(r.data.prRef ?? '').trim();
      if (prRef) indSet.add(prRef);
      out.set(r.id, { boq, indents: Array.from(indSet).sort((a, b) => a.localeCompare(b)) });
    }
    return out;
  }, [rfqs, indents]);

  /* Quote editor */
  const [quoteForm, setQuoteForm] = useState<RecordRow | 'new' | null>(null);
  const [quoteBusy, setQuoteBusy] = useState(false);
  const [qRfqRef, setQRfqRef] = useState('');
  const [qBoqRef, setQBoqRef] = useState('');
  const [qBoqDesc, setQBoqDesc] = useState('');
  const [qBoqUnit, setQBoqUnit] = useState('');
  const [qBoqQty, setQBoqQty] = useState('0');
  const [qVendor, setQVendor] = useState('');
  const [qQuoteDate, setQQuoteDate] = useState(todayIso());
  const [qValidThrough, setQValidThrough] = useState('');
  const [qUnitRate, setQUnitRate] = useState('');
  const [qQtyOffered, setQQtyOffered] = useState('0');
  /* Total is derived, never typed: unit rate × qty offered. Blank until both
     numbers are entered, so the field never shows a misleading zero. */
  const qTotal = useMemo(() => {
    const hasRate = String(qUnitRate).trim() !== '';
    const hasQty = String(qQtyOffered).trim() !== '';
    if (!hasRate || !hasQty) return '';
    return String((Number(qUnitRate) || 0) * (Number(qQtyOffered) || 0));
  }, [qUnitRate, qQtyOffered]);
  const [qDeliveryDays, setQDeliveryDays] = useState('');
  const [qPaymentTerms, setQPaymentTerms] = useState('');
  const [qRemarks, setQRemarks] = useState('');
  const [qRank, setQRank] = useState('');

  /* ------------------------------------------------------------------ */
  /*  Load                                                               */
  /* ------------------------------------------------------------------ */

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const failed: string[] = [];
    try {
      const [rt, rPage] = await Promise.all([
        records.type(RFQ_KEY),
        records.list(RFQ_KEY, { limit: 500 }),
      ]);
      setRfqType(rt);
      setRfqs(rPage.items);
    } catch (err) {
      failed.push(`RFQ list: ${err instanceof Error ? err.message : 'could not load'}`);
    }
    try {
      const [qt, qPage] = await Promise.all([
        records.type(QUOTE_KEY),
        records.list(QUOTE_KEY, { limit: 500 }),
      ]);
      setQuoteType(qt);
      setQuotes(qPage.items);
    } catch (err) {
      failed.push(`Quotes list: ${err instanceof Error ? err.message : 'could not load'}`);
    }
    // A failed BOQ/indent read must not blank the RFQ list: the form's item
    // table degrades to "Add BOQ items first.", the registers still work.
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
    // Vendor master feeds the RFQ form's invite picker. A failed read must
    // not blank the RFQ list: the picker degrades to its number input.
    try {
      const vPage = await records.list('vendor_master', { limit: 500 });
      setVendorMasters(vPage.items);
    } catch {
      setVendorMasters([]);
    }
    if (failed.length > 0) setError(failed.join(' · '));
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  /* ------------------------------------------------------------------ */
  /*  Quote groups by BOQ ref (for comparison tab)                       */
  /* ------------------------------------------------------------------ */

  const quoteGroups: QuoteGroup[] = useMemo(() => {
    const byRef = new Map<string, QuoteGroup>();
    for (const q of quotes) {
      const ref = String(q.data.boqRef ?? '').trim();
      if (!ref) continue;
      const g = byRef.get(ref) ?? {
        boqRef: ref,
        boqDesc: String(q.data.boqItemDesc ?? q.data.boqRef ?? ''),
        unit: String(q.data.boqUnit ?? ''),
        boqQty: Number(q.data.boqQty ?? 0),
        quotes: [],
      };
      g.quotes.push(q);
      byRef.set(ref, g);
    }
    return Array.from(byRef.values()).sort((a, b) => a.boqRef.localeCompare(b.boqRef));
  }, [quotes]);

  /* ------------------------------------------------------------------ */
  /*  RFQ save                                                           */
  /* ------------------------------------------------------------------ */

  /**
   * Save the shared RFQ form (client spec 4.1): an RFQ number and at least
   * one item with a quantity above zero — the dynamic `rfqItems` table, the
   * legacy `lines` table, or both. The head `boqRef` keeps the first line's
   * ref for old screens. A new row starts as `Draft` and walks the
   * issuance ladder; edits never clobber a status the ladder already set.
   */
  async function saveRfq(): Promise<void> {
    const outLines = Object.entries(rfqLines)
      .map(([boqRef, v]) => ({ boqRef, qty: Number(v) || 0 }))
      .filter((l) => l.qty > 0);
    // The redesigned rows: a line counts when it asks a quantity above
    // zero, or is a manual entry with a description to carry.
    const itemsOut = rfqItems
      .filter((it) => Number(it.qty) > 0 || it.description.trim() !== '')
      .map((it) => ({
        source: it.source,
        sourceRef: it.sourceRef,
        itemCode: it.itemCode,
        description: it.description,
        specs: it.specs,
        uom: it.uom,
        qty: it.qty,
        availableBalance: it.availableBalance,
        deliveryDate: it.deliveryDate,
        remarks: it.remarks,
      }));
    if (outLines.length === 0 && itemsOut.length === 0) {
      setRfqErr('Add at least one item — a BOQ line, an indent line, or a direct / manual requirement.');
      return;
    }
    if (!String(rfqItem).trim()) {
      setRfqErr('RFQ number is required before saving.');
      return;
    }
    // Stored lines with no cell in the table carry forward untouched.
    const stored = rfqForm !== 'new' && rfqForm ? linesOf(rfqForm) : [];
    const carried = stored.filter((c) => !(c.boqRef in rfqLines));
    const selfId = rfqForm !== 'new' && rfqForm ? rfqForm.id : undefined;
    // Indent cap, legacy shape: every line saved with the RFQ — the table
    // cells plus the carried lines — may not exceed the linked indent's
    // outstanding quantity (original minus the other active RFQs). The
    // backend repeats this on every save, so a direct API call cannot
    // over-commit it.
    const capErr = checkRfqIndentQty({
      lines: [...outLines, ...carried],
      prRef: rfqPrRef,
      indents,
      rfqs,
      selfId,
    });
    if (capErr) {
      setRfqErr(capErr);
      return;
    }
    // Indent cap, redesigned shape: each indent-sourced item row is capped
    // to its own indent's outstanding for the item it covers — the same
    // outstanding math, per row.
    for (const it of itemsOut) {
      if (it.source !== 'indent' || it.sourceRef === '') continue;
      const iq = computeIndentQty({ indents, rfqs, prRef: it.sourceRef, selfId });
      if (!iq) continue;
      const cap = iq.outstanding.get(it.itemCode);
      if (cap === undefined) continue; // item not on this indent: uncapped
      const q = Number(it.qty) || 0;
      if (q > cap + 1e-9) {
        setRfqErr(`Item ${it.itemCode || it.description}: RFQ qty ${q} exceeds the outstanding indent qty of ${cap} (indent ${it.sourceRef}).`);
        return;
      }
    }
    // Invited suppliers and their quote terms — the comparative statement
    // builds its grids from these rows.
    const supOut = rfqSupList.map((s) => ({ s: s.name.trim(), contact: s.contact, phone: s.phone, email: s.email, gst: s.gst })).filter((x) => x.s);
    const termsOut = Object.entries(rfqTermRows)
      .map(([s, t]) => ({ s, pay: t.pay, days: t.days, valid: t.valid, gst: t.gst, freight: t.freight }))
      .filter((x) => x.s);
    setRfqBusy(true);
    setRfqErr('');
    const headRef = outLines[0]?.boqRef ?? itemsOut.find((i) => i.itemCode !== '')?.itemCode ?? '';
    const data = {
      item: rfqItem.trim(),
      prRef: rfqPrRef,
      boqRef: headRef,
      dueDate: rfqDueDate || undefined,
      vendorsInvited: supOut.length > 0 ? supOut.length : Number(rfqVendorsInvited) || 0,
      remarks: rfqRemarks,
      lines: [...outLines, ...carried],
      rfqItems: itemsOut,
      suppliers: supOut,
      supTerms: termsOut,
      rfqDate: rfqDate || undefined,
      deliverySite: rfqDeliverySite,
      subject: rfqSubject,
      rfqTerms: rfqTerms,
      files: rfqFiles,
    };
    try {
      if (rfqForm === 'new') {
        await records.create(RFQ_KEY, { data: { ...data, status: 'Draft' }, projectId: rfqProject || undefined });
      } else if (rfqForm) {
        // Edits keep the ladder's word: a Draft stays Draft, an Approved row
        // stays Approved (the issuance actions own its next words). An empty
        // project picker drops the scope (normaliseId('') → null).
        await records.update(RFQ_KEY, rfqForm.id, { data: { ...data, status: rfqStatus }, projectId: rfqProject || undefined });
      }
      setRfqForm(null);
      await load();
    } catch (e) {
      setRfqErr(e instanceof Error ? e.message : 'Could not save the RFQ');
      return;
    } finally {
      setRfqBusy(false);
    }
  }

  /** Blank RFQ: the shared form with the desk's head defaults (client spec 4.1). */
  function openNewRfq() {
    setRfqItem('');
    setRfqPrRef('');
    setRfqDueDate(addDaysIso(todayIso(), 7));
    setRfqDate(todayDmy());
    setRfqDeliverySite('');
    setRfqSubject('');
    setRfqTerms(RFQ_DEFAULT_TERMS);
    setRfqVendorsInvited('0');
    setRfqRemarks('');
    setRfqStatus('Draft');
    setRfqLines({});
    setRfqItems([]);
    setRfqProject('');
    setRfqErr('');
    setRfqSupList([]);
    setRfqTermRows({});
    setRfqFiles([]);
    setRfqFilesErr('');
    setRfqForm('new');
  }

  /** Open a saved RFQ in the shared form: its lines and items back into the tables. */
  function openRfq(r: RecordRow) {
    setRfqItem(String(r.data.item ?? ''));
    setRfqPrRef(String(r.data.prRef ?? ''));
    setRfqDueDate(isoDay(r.data.dueDate));
    setRfqVendorsInvited(String(r.data.vendorsInvited ?? '0'));
    setRfqRemarks(String(r.data.remarks ?? ''));
    setRfqStatus(String(r.data.status ?? ''));
    setRfqDate(String(r.data.rfqDate ?? ''));
    setRfqDeliverySite(String(r.data.deliverySite ?? ''));
    setRfqSubject(String(r.data.subject ?? ''));
    setRfqTerms(String(r.data.rfqTerms ?? RFQ_DEFAULT_TERMS));
    const init: Record<string, string> = {};
    for (const l of linesOf(r)) init[l.boqRef] = String(l.qty);
    setRfqLines(init);
    // The redesigned item table back into the editor. A row never saved
    // through the redesigned form falls back to its legacy lines as boq
    // items, so old RFQs open whole.
    const rawItems = Array.isArray(r.data.rfqItems) ? r.data.rfqItems : [];
    setRfqItems(
      rawItems.length > 0
        ? rawItems
            .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x))
            .map((x) => ({
              source: String(x.source ?? 'boq'),
              sourceRef: String(x.sourceRef ?? ''),
              itemCode: String(x.itemCode ?? ''),
              description: String(x.description ?? ''),
              specs: String(x.specs ?? ''),
              uom: String(x.uom ?? ''),
              qty: String(x.qty ?? ''),
              availableBalance: String(x.availableBalance ?? ''),
              deliveryDate: String(x.deliveryDate ?? ''),
              remarks: String(x.remarks ?? ''),
            }))
        : linesOf(r).map((l) => ({ ...blankRfqItem(), source: 'boq', itemCode: l.boqRef, description: l.item ?? '', uom: l.uom ?? '', qty: String(l.qty), availableBalance: '' })),
    );
    setRfqProject(r.projectId ? String(r.projectId) : '');
    setRfqErr('');
    // Invited suppliers and quote terms back into the editors.
    const ss = suppliersOf(r);
    setRfqSupList(ss.map((s) => {
      const c = supplierContact(r, s);
      return { name: s, contact: c.contact, phone: c.phone, email: c.email, gst: c.gst };
    }));
    const tt = termsOf(r);
    const initTerms: Record<string, RfqTermRow> = {};
    for (const [s, t] of tt) initTerms[s] = { pay: t.pay ?? '', days: t.days ?? '', valid: t.valid ?? '', gst: t.gst ?? '', freight: t.freight ?? '' };
    setRfqTermRows(initTerms);
    // Attachments back into the upload section; legacy rows have no key,
    // so read the array defensively.
    const fl = Array.isArray(r.data.files) ? r.data.files : [];
    setRfqFiles(fl.filter((x): x is FileValue => !!x && typeof x === 'object' && 'url' in x && 'name' in x));
    setRfqFilesErr('');
    setRfqForm(r);
  }

  function closeRfqForm() {
    setRfqForm(null);
  }

  /* Print: the RFQ register's row-level print — one KEC-lettered sheet per
     invited vendor, all in a SINGLE paged window (4 vendors → 4 "Save as
     PDF" saves, one per vendor, each filed under its own vendor name).
     A burst of N auto-opened windows is what the popup blocker kills, so
     the batch lives in one tab: a "Next vendor" bar flips through the
     sheets, each under its own <title> so each save is a distinct file. */
  function printRfq(r: RecordRow): void {
    const rLines = linesOfRfq(r);
    const boqMap = new Map(boq.map((b) => [b.ref, b]));
    const sups = suppliersOf(r, quotes);
    if (sups.length === 0) return;
    const rfqNo = String(r.data.item ?? r.ref);
    const specs: ReportSpec[] = sups.map((s, i) => {
      const c = supplierContact(r, s);
      const t = termsOf(r).get(s) ?? {};
      return {
        title: 'Request for Quotation' as const,
        // The <title> is the "Save as PDF" default filename: one distinct
        // name per vendor so each save is its own file, not one name ×N.
        fileTitle: `RFQ ${rfqNo} · ${s}`,
        sub: `RFQ ${rfqNo} · addressed to ${s}`,
          meta: [
            `RFQ no: ${String(r.data.item ?? r.ref)}`,
            r.data.rfqDate ? `Date: ${String(r.data.rfqDate)}` : '',
            `Due: ${fmtDay(r.data.dueDate)}`,
            r.data.deliverySite ? `Delivery site: ${String(r.data.deliverySite)}` : '',
            r.data.subject ? `Subject: ${String(r.data.subject)}` : '',
            `Vendor (${i + 1}/${sups.length}): ${s}`,
            c.contact ? `Contact: ${c.contact}` : '',
            c.phone ? `Phone: ${c.phone}` : '',
            c.email ? `Email: ${c.email}` : '',
          ].filter((m) => m !== ''),
          tables: [
            {
              title: 'Items',
              head: ['Item no', 'Description', 'Unit', 'Qty asked'],
              aligns: ['left', 'left', 'left', 'right'],
              rows: rLines.map((l) => {
                const b = boqMap.get(l.boqRef);
                return [
                  l.boqRef,
                  String(b?.data.description ?? ''),
                  String(b?.data.unit ?? ''),
                  qtyf(l.qty),
                ];
              }),
            },
            {
              title: 'Quotation terms',
              head: ['Payment terms', 'Delivery (days)', 'Validity (days)', 'GST (%)', 'Freight & other (₹)'],
              aligns: ['left', 'right', 'right', 'right', 'right'],
              rows: [[
                t.pay || '—',
                t.days || '—',
                t.valid || '—',
                t.gst || '—',
                t.freight ? inr(Number(t.freight) || 0) : '—',
              ]],
            },
            ...(Array.isArray(r.data.files) && r.data.files.length > 0
              ? [{
                  title: 'Attachments',
                  head: ['File'],
                  rows: (r.data.files as { name?: string }[]).map((f) => [String(f?.name ?? '')]),
                }]
              : []),
          ],
          notes: [
            String(r.data.rfqTerms ?? RFQ_DEFAULT_TERMS),
            r.data.remarks ? `Remarks: ${String(r.data.remarks)}` : '',
            'Quotation to be returned against this RFQ within the due date.',
          ].filter((n) => n !== '').join('\n'),
          signatures: ['Prepared by (Procurement)', 'Approved by (Commercial)', `For ${s} (Vendor)`],
      };
    });
    // One window, paged vendor-by-vendor: the browser's "Save as PDF" is the
    // download for each sheet, one distinct file per vendor. If the popup
    // blocker refused even that single tab, say so instead of a silent no-op.
    const win = openPrintReportBatch(specs);
    if (!win) {
      toast('Could not open the vendor sheets — allow pop-ups for this site and click Print again.', 'warn');
    }
  }

  /** The comparison buttons deep-link into the Comparative statement module
   *  (?rfq= + ?view=) on the selected RFQ's technical or commercial view.
   *  The value follows this panel's RFQ filter (the quote lines' rfqRef —
   *  the register's ref); with "All" selected and one RFQ in view that one
   *  is used; otherwise the module's own RFQ picker takes over. The per-quote
   *  row buttons pass the quote's own rfqRef instead. */
  function openComparison(view: 'tech' | 'comm', refOverride?: string) {
    const ref = refOverride !== undefined
      ? refOverride
      : qRegRfq || (qRfqOptions.length === 1 ? qRfqOptions[0] : '');
    router.push(ref ? `/epc/comparative?rfq=${encodeURIComponent(ref)}&view=${view}` : '/epc/comparative');
  }

  function openNewQuote() {
    setQRfqRef('');
    setQBoqRef('');
    setQBoqDesc('');
    setQBoqUnit('');
    setQBoqQty('0');
    setQVendor('');
    setQQuoteDate(todayIso());
    setQValidThrough('');
    setQUnitRate('');
    setQQtyOffered('0');
    setQDeliveryDays('');
    setQPaymentTerms('');
    setQRemarks('');
    setQRank('');
    setQuoteForm('new');
  }

  function closeQuoteForm() {
    setQuoteForm(null);
  }

  /* ------------------------------------------------------------------ */
  /*  Quote save                                                         */
  /* ------------------------------------------------------------------ */

  async function saveQuote(): Promise<void> {
    setQuoteBusy(true);
    try {
      if (quoteForm === 'new') {
        await records.create(QUOTE_KEY, {
          data: {
            rfqRef: qRfqRef,
            boqRef: qBoqRef,
            boqItemDesc: qBoqDesc,
            boqUnit: qBoqUnit,
            boqQty: Number(qBoqQty) || 0,
            vendor: qVendor,
            quoteDate: qQuoteDate || undefined,
            validThrough: qValidThrough || undefined,
            unitRate: Number(qUnitRate) || 0,
            quantity: Number(qQtyOffered) || 0,
            totalAmount: Number(qTotal) || 0,
            deliveryDays: Number(qDeliveryDays) || 0,
            paymentTerms: qPaymentTerms,
            remarks: qRemarks,
            status: 'Received',
            rank: Number(qRank) || 0,
          },
        });
      } else {
        await records.update(QUOTE_KEY, quoteForm!.id, {
          data: {
            rfqRef: qRfqRef,
            boqRef: qBoqRef,
            boqItemDesc: qBoqDesc,
            boqUnit: qBoqUnit,
            boqQty: Number(qBoqQty) || 0,
            vendor: qVendor,
            quoteDate: qQuoteDate || undefined,
            validThrough: qValidThrough || undefined,
            unitRate: Number(qUnitRate) || 0,
            quantity: Number(qQtyOffered) || 0,
            totalAmount: Number(qTotal) || 0,
            deliveryDays: Number(qDeliveryDays) || 0,
            paymentTerms: qPaymentTerms,
            remarks: qRemarks,
            // Status is not edited on this form: an edit keeps the stored
            // status (award/accept flows own it).
            status: String(quoteForm!.data.status ?? 'Received'),
            rank: Number(qRank) || 0,
          },
        });
      }
      setQuoteForm(null);
      await load();
    } catch (e) {
      // The 422's details are the failing fields by key (the validator's
      // `problems` map) — naming them beats the generic "Record failed
      // validation", which is what made a required Vendor read as a mystery.
      if (e instanceof ApiRequestError && e.code === 'VALIDATION_FAILED' && e.details) {
        const entries = Object.entries(e.details as Record<string, unknown>);
        const msg = entries.length
          ? `Save failed — ${entries.map(([k, v]) => `${String(v)} (${k})`).join('; ')}`
          : 'Save failed — check the quotation fields.';
        toast(msg, 'warn');
      } else if (e instanceof ApiRequestError && e.code === 'ALREADY_EXISTS') {
        toast('A quotation already exists for this RFQ and vendor.', 'warn');
      } else {
        toast(e instanceof Error && e.message !== 'Record failed validation' ? e.message : 'Save failed — check the quotation fields.', 'warn');
      }
    } finally {
      setQuoteBusy(false);
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Award a quote: flip it to Accepted, others to Rejected             */
  /* ------------------------------------------------------------------ */

  async function awardQuote(q: RecordRow): Promise<void> {
    const boqRef = String(q.data.boqRef ?? '');
    const group = quoteGroups.find((g) => g.boqRef === boqRef);
    if (!group) return;
    if (!window.confirm(`Award ${q.data.vendor ?? 'this vendor'} for ${boqRef}? Other quotes for this item will be rejected.`)) return;
    try {
      await Promise.all(
        group.quotes.map((r) =>
          records.update(QUOTE_KEY, r.id, {
            data: { status: r.id === q.id ? 'Accepted' : 'Rejected' },
          }),
        ),
      );
      await load();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Award failed');
    }
  }


  /* Load an existing quote into the editor fields whenever the dialog opens
     on a stored row. Kept on the page (not inside a nested render component)
     so the effect runs once per quote, not on every keystroke. */
  useEffect(() => {
    if (!quoteForm || quoteForm === 'new') return;
    const d = quoteForm.data;
    setQRfqRef(String(d.rfqRef ?? ''));
    setQBoqRef(String(d.boqRef ?? ''));
    setQBoqDesc(String(d.boqItemDesc ?? ''));
    setQBoqUnit(String(d.boqUnit ?? ''));
    setQBoqQty(String(d.boqQty ?? '0'));
    setQVendor(String(d.vendor ?? ''));
    setQQuoteDate(String(d.quoteDate ?? todayIso()));
    setQValidThrough(String(d.validThrough ?? ''));
    setQUnitRate(String(d.unitRate ?? ''));
    setQQtyOffered(String(d.quantity ?? '0'));
    setQDeliveryDays(String(d.deliveryDays ?? ''));
    setQPaymentTerms(String(d.paymentTerms ?? ''));
    setQRemarks(String(d.remarks ?? ''));
    setQRank(String(d.rank ?? ''));
  }, [quoteForm]);

  /* ------------------------------------------------------------------ */
  /*  Quote editor fields                                                */
  /* ------------------------------------------------------------------ */

  /* A plain render function, NOT a nested component: the inputs then keep
     their identity (and keyboard focus) across page re-renders, so multi-digit
     values can be typed. */
  function quoteFields() {
    if (!quoteType || !quoteForm) return null;

    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          RFQ reference
          <select className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qRfqRef} onChange={(e) => setQRfqRef(e.target.value)}>
            <option value="">— select RFQ —</option>
            {(() => {
              const list = rfqs.slice().sort((a, b) => String(a.ref).localeCompare(String(b.ref)));
              const shown = list.some((r) => r.ref === qRfqRef) || !qRfqRef ? list : [{ id: `__${qRfqRef}`, ref: qRfqRef, data: {} } as RecordRow, ...list];
              return shown.map((r) => (
                <option key={r.id} value={r.ref}>
                  {r.ref}{r.data.item ? ` — ${String(r.data.item)}` : ''}{r.data.status ? ` (${String(r.data.status)})` : ''}
                </option>
              ));
            })()}
          </select>
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Quotation description
          <input className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qBoqDesc} onChange={(e) => setQBoqDesc(e.target.value)} />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Unit
          <input className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qBoqUnit} onChange={(e) => setQBoqUnit(e.target.value)} />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          BOQ quantity
          <input type="number" min={0} className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qBoqQty} onChange={(e) => setQBoqQty(e.target.value)} />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Vendor
          {(() => {
            // Vendors invited on the chosen RFQ first (that is who the vendor
            // is quoting as), then the rest of the Vendor master, then any
            // value already typed on the quote being edited.
            const names = new Set<string>();
            const invited: string[] = [];
            const rfqRow = rfqs.find((r) => r.ref === qRfqRef);
            if (rfqRow) {
              for (const s of suppliersOf(rfqRow, quotes)) {
                const n = s.trim();
                if (n && !names.has(n)) { names.add(n); invited.push(n); }
              }
            }
            const master: string[] = [];
            for (const v of vendorMasters) {
              const n = String(v.data?.vendor ?? v.data?.name ?? '').trim();
              if (n && !names.has(n)) { names.add(n); master.push(n); }
            }
            master.sort((a, b) => a.localeCompare(b));
            const cur = qVendor.trim();
            if (cur && !names.has(cur)) names.add(cur);
            const list = [...invited, ...master];
            if (cur && !list.includes(cur)) list.push(cur);
            if (list.length === 0) {
              // No vendor data loaded yet — keep the free-text field so the
              // dialog never dead-ends.
              return (
                <input className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qVendor} onChange={(e) => setQVendor(e.target.value)} />
              );
            }
            return (
              <select className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qVendor} onChange={(e) => setQVendor(e.target.value)}>
                <option value="">— select vendor —</option>
                {invited.length > 0 ? (
                  <optgroup label="Invited on this RFQ">
                    {invited.map((n) => <option key={`i-${n}`} value={n}>{n}</option>)}
                  </optgroup>
                ) : null}
                {master.length > 0 ? (
                  <optgroup label="Vendor master">
                    {master.map((n) => <option key={`m-${n}`} value={n}>{n}</option>)}
                  </optgroup>
                ) : null}
                {cur && !invited.includes(cur) && !master.includes(cur) ? (
                  <option value={cur}>{cur}</option>
                ) : null}
              </select>
            );
          })()}
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Quote date
          <input type="date" className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qQuoteDate} onChange={(e) => setQQuoteDate(e.target.value)} />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Valid through
          <input type="date" className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qValidThrough} onChange={(e) => setQValidThrough(e.target.value)} />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Unit rate (₹)
          <input type="number" min={0} step="0.01" className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qUnitRate} onChange={(e) => setQUnitRate(e.target.value)} />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Qty offered
          <input type="number" min={0} className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qQtyOffered} onChange={(e) => setQQtyOffered(e.target.value)} />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Total amount (₹)
          <input type="number" readOnly className="mt-1 w-full cursor-default rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--muted)' }} value={qTotal} placeholder="Unit rate × Qty offered" title="Auto-calculated: unit rate × qty offered" />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Delivery (days)
          <input type="number" min={0} className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qDeliveryDays} onChange={(e) => setQDeliveryDays(e.target.value)} />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Payment terms
          <input className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qPaymentTerms} onChange={(e) => setQPaymentTerms(e.target.value)} />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Rank
          <input type="number" min={1} className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qRank} onChange={(e) => setQRank(e.target.value)} />
        </label>
        <label className="text-[12px] sm:col-span-2" style={{ color: 'var(--muted)' }}>
          Remarks
          <textarea className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} rows={2} value={qRemarks} onChange={(e) => setQRemarks(e.target.value)} />
        </label>
      </div>
    );
  }

  /* ------------------------------------------------------------------ */
  /*  Comparison helpers                                                 */
  /* ------------------------------------------------------------------ */

  const quoteRateOf = (q: RecordRow): number => Number(q.data.unitRate ?? 0);
  const quoteTotalOf = (q: RecordRow): number => {
    const stored = Number(q.data.totalAmount ?? 0);
    if (stored) return stored;
    // Older rows saved before the total was derived: rate × qty offered.
    return (Number(q.data.unitRate ?? 0) || 0) * (Number(q.data.quantity ?? 0) || 0);
  };

  const { lowestRateByBoq, lowestTotalByBoq } = useMemo(() => {
    const rateMap = new Map<string, number>();
    const totalMap = new Map<string, number>();
    for (const g of quoteGroups) {
      let loRate = Infinity;
      let loTotal = Infinity;
      for (const q of g.quotes) {
        const r = quoteRateOf(q);
        const t = quoteTotalOf(q);
        if (r > 0 && r < loRate) loRate = r;
        if (t > 0 && t < loTotal) loTotal = t;
      }
      if (loRate < Infinity) rateMap.set(g.boqRef, loRate);
      if (loTotal < Infinity) totalMap.set(g.boqRef, loTotal);
    }
    return { lowestRateByBoq: rateMap, lowestTotalByBoq: totalMap };
  }, [quoteGroups]);

  /* RFQ KPIs */
  const rfqCount = rfqs.length;
  /* "Awaiting offers" = an RFQ that has not been withdrawn and whose status
     still says it can take quotes: the register's ladder words (Draft /
     Ready to issue / Issued) plus the legacy words old rows carry.
     Mirrors the MIS register's own count, so both read the same. */
  const awaitingCount = rfqs.filter((r) =>
    ['Draft', 'Ready to issue', 'Issued', 'Not yet issued', 'RFQ issued', 'Awaiting offers', 'Partially issued'].includes(String(r.data.status ?? ''))).length;
  const offersCount = useMemo(() => {
    const refs = new Set(
      quotes.filter((q) => ['Received', 'Under evaluation', 'Accepted'].includes(String(q.data.status ?? ''))).map((q) => String(q.data.rfqRef ?? '')),
    );
    return refs.size;
  }, [quotes]);

  /* Indent coverage: one panel per live indent — its items, the original
     quantity, what the active RFQs against it already ask for, and the
     outstanding left. The same math as the save guard (computeIndentQty),
     so the tab never disagrees with the cap. Closed / cancelled RFQs
     release their quantity, so cancelling one frees it here without any
     stored number. */
  const indentCoverage = useMemo(() => {
    interface ItemRow {
      boqRef: string;
      desc: string;
      original: number;
      covered: number;
      outstanding: number;
      activeRfqs: Array<{ label: string; qty: number }>;
    }
    interface Group {
      indentRef: string;
      prNo: string;
      totalOriginal: number;
      totalOutstanding: number;
      items: ItemRow[];
    }
    const descOf = new Map(boq.map((b) => [b.ref, String(b.data.description ?? '')]));
    const out: Group[] = [];
    for (const p of indents) {
      if (!counts(p)) continue; // rejected indents are withdrawn, like the balance map
      const iq = computeIndentQty({ indents, rfqs, prRef: p.ref });
      if (!iq) continue; // the indent carries no items
      // What a row claims of this indent, both shapes the backend's cap
      // honours: the legacy head `prRef` + lines (the reference may be the
      // indent's register ref OR its PR no) and the redesigned per-item
      // `rfqItems` rows that name the indent themselves.
      const ident = new Set([p.ref, String(p.data.prNo ?? '').trim()].filter((v) => v !== ''));
      const rfqClaims = (r: RecordRow): Array<{ boqRef: string; qty: number }> => {
        const out: Array<{ boqRef: string; qty: number }> = [];
        const headRef = String(r.data.prRef ?? '').trim();
        if (headRef !== '' && ident.has(headRef)) out.push(...linesOf(r));
        const rawItems = Array.isArray(r.data.rfqItems) ? r.data.rfqItems : [];
        for (const it of rawItems) {
          if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
          const row = it as Record<string, unknown>;
          if (String(row.source ?? '').trim() !== 'indent') continue;
          if (!ident.has(String(row.sourceRef ?? '').trim())) continue;
          const code = String(row.itemCode ?? '').trim();
          if (code !== '') out.push({ boqRef: code, qty: Number(row.qty) || 0 });
        }
        return out;
      };
      // The live RFQs claiming this indent's quantity, per item.
      const activeRfqs = rfqs
        .filter((r) => rfqActive(r.data.status) && rfqClaims(r).length > 0)
        .map((r) => ({ label: String(r.data.item ?? r.ref), claims: rfqClaims(r) }));
      const items: ItemRow[] = [];
      let totalOriginal = 0;
      let totalOutstanding = 0;
      for (const [boqRef, original] of [...iq.original.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        // covered / outstanding come straight from the cap math (which now
        // counts both shapes), so the tab never disagrees with the save guard.
        const covered = iq.covered.get(boqRef) ?? 0;
        const outstanding = iq.outstanding.get(boqRef) ?? 0;
        totalOriginal += original;
        totalOutstanding += outstanding;
        items.push({
          boqRef,
          desc: descOf.get(boqRef) ?? '',
          original,
          covered,
          outstanding,
          activeRfqs: activeRfqs
            .map((x) => ({ label: x.label, qty: x.claims.find((l) => l.boqRef === boqRef)?.qty ?? 0 }))
            .filter((x) => x.qty > 0),
        });
      }
      out.push({ indentRef: p.ref, prNo: iq.prNo, totalOriginal, totalOutstanding, items });
    }
    return out;
  }, [boq, indents, rfqs]);

  /* ------------------------------------------------------------------ */
  /*  Render                                                             */
  /* ------------------------------------------------------------------ */

  return (
    <>
      <PageHead
        title="RFQ Module"
        description="Create RFQs, enter vendor quotations, compare and award."
      />

      {error ? <Notice>{error}</Notice> : null}
      {loading ? (
        <div className="py-10 text-center text-[13px]" style={{ color: 'var(--muted)' }}>Loading…</div>
      ) : (
        <>
          <KpiGrid
            cols={4}
            items={[
              { label: 'RFQs', value: String(rfqCount) },
              { label: 'Awaiting offers', value: String(awaitingCount), tone: awaitingCount > 0 ? 'warn' : 'good' },
              { label: 'Offers received', value: String(offersCount) },
              { label: 'Quote lines', value: String(quotes.length) },
            ]}
          />

          {/* Tab bar */}
          <div className="mt-4 flex gap-1 overflow-x-auto" style={{ borderBottom: '1px solid var(--line)' }} role="tablist">
            {(
              [
                ['create', 'Create RFQ'],
                ['quote', 'Enter Quotations'],
                ['compare', 'Compare and Award'],
                ['coverage', 'Indent Coverage'],
              ] as const
            ).map(([k, label]) => (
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

          {/* Create RFQ tab */}
          {tab === 'create' ? (
            <div className="mt-4">
              <Panel
                title="RFQ register"
                sub={rfAnyFilter ? `${rfFiltered.length} of ${rfqs.length} raised` : `${rfqs.length} raised`}
                bodyless
                actions={
                  <div className="flex flex-wrap items-center gap-2">
                    {/* Dynamic filters: options derive from the register rows
                        and the indents / BOQ behind them, so a value appears
                        only while some row carries it. */}
                    <select
                      value={rfRegStatus}
                      onChange={(e) => setRfRegStatus(e.target.value)}
                      aria-label="Filter RFQs by status"
                      className="h-9 rounded-md border px-3 text-[13px] outline-none"
                      style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
                    >
                      <option value="">Status: All</option>
                      {RFQ_STATUSES.map((s) => (
                        <option key={s} value={s}>Status: {s}</option>
                      ))}
                    </select>
                    <select
                      value={rfRegBoq}
                      onChange={(e) => setRfRegBoq(e.target.value)}
                      aria-label="Filter RFQs by BOQ number"
                      className="h-9 rounded-md border px-3 text-[13px] outline-none"
                      style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
                    >
                      <option value="">BOQ: All</option>
                      {rfBoqNoOptions.map((no) => (
                        <option key={no} value={no}>BOQ: {no}</option>
                      ))}
                    </select>
                    <select
                      value={rfRegProject}
                      onChange={(e) => setRfRegProject(e.target.value)}
                      aria-label="Filter RFQs by project"
                      className="h-9 rounded-md border px-3 text-[13px] outline-none"
                      style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
                    >
                      <option value="">Project: All</option>
                      {rfProjectIds.map((id) => (
                        <option key={id} value={id}>Project: {rfProjectNames[id] ?? id.slice(0, 6)}</option>
                      ))}
                    </select>
                    <select
                      value={rfRegPr}
                      onChange={(e) => setRfRegPr(e.target.value)}
                      aria-label="Filter RFQs by PR / indent"
                      className="h-9 rounded-md border px-3 text-[13px] outline-none"
                      style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
                    >
                      <option value="">PR / Indents: All</option>
                      {rfPrOptions.map((no) => (
                        <option key={no} value={no}>PR: {no}</option>
                      ))}
                    </select>
                    <select
                      value={rfRegSource}
                      onChange={(e) => setRfRegSource(e.target.value)}
                      aria-label="Filter RFQs by source"
                      className="h-9 rounded-md border px-3 text-[13px] outline-none"
                      style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
                    >
                      <option value="">Source: All</option>
                      {rfSourceOptions.map((s) => (
                        <option key={s} value={s}>Source: {s}</option>
                      ))}
                    </select>
                    <select
                      value={rfRegVendor}
                      onChange={(e) => setRfRegVendor(e.target.value)}
                      aria-label="Filter RFQs by invited vendor"
                      className="h-9 rounded-md border px-3 text-[13px] outline-none"
                      style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
                    >
                      <option value="">Vendor: All</option>
                      {rfVendorOptions.map((v) => (
                        <option key={v} value={v}>Vendor: {v}</option>
                      ))}
                    </select>
                    <input
                      type="date"
                      value={rfRegDueFrom}
                      onChange={(e) => setRfRegDueFrom(e.target.value)}
                      aria-label="Filter RFQs due on or after this date"
                      className="h-9 rounded-md border px-3 text-[13px] outline-none"
                      style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
                    />
                    <Button variant="primary" onClick={openNewRfq}>New RFQ</Button>
                  </div>
                }
              >
                <div className="p-3">
                  <DataTable
                    dense
                    columns={[
                      { key: 'no', label: 'RFQ no' },
                      { key: 'subject', label: 'Subject' },
                      { key: 'boq', label: 'BOQ' },
                      { key: 'source', label: 'Source' },
                      { key: 'indents', label: 'Indents' },
                      { key: 'vendors', label: 'Vendors invited' },
                      { key: 'due', label: 'Due' },
                      { key: 'status', label: 'Status' },
                      { key: 'a', label: '' },
                    ]}
                    rows={
                      rfFiltered.map((r) => {
                            const invited = suppliersOf(r, quotes);
                            const subject = String(r.data.subject ?? '').trim();
                            const src = rfqSources.get(r.id);
                            const boqRefs = src?.boq ?? [];
                            const indentRefs = src?.indents ?? [];
                            const status = String(r.data.status ?? '');
                            const source = rfqSourceOf(r);
                            return [
                              <span key="no" className="num whitespace-nowrap text-[12px]" style={{ color: 'var(--muted)' }}>{String(r.data.item ?? r.ref)}</span>,
                              <span key="subj" className="block max-w-[320px] truncate" title={subject || undefined}>
                                {subject || <span style={{ color: 'var(--muted)' }}>—</span>}
                              </span>,
                              <span key="boq" className="block max-w-[180px] truncate" title={boqRefs.join(', ') || undefined}>
                                {boqRefs.length > 0 ? boqRefs.join(', ') : <span style={{ color: 'var(--muted)' }}>—</span>}
                              </span>,
                              <span key="src" className="whitespace-nowrap">
                                <Chip tone={source === 'Manual' ? 'mute' : 'info'}>{source}</Chip>
                              </span>,
                              <span key="ind" className="block max-w-[180px] truncate" title={indentRefs.join(', ') || undefined}>
                                {indentRefs.length > 0 ? indentRefs.join(', ') : <span style={{ color: 'var(--muted)' }}>—</span>}
                              </span>,
                              <span key="v" className="block max-w-[260px] truncate" title={invited.join(', ') || undefined}>
                                {invited.length > 0 ? invited.join(', ') : <span style={{ color: 'var(--muted)' }}>—</span>}
                              </span>,
                              <span key="due" className="whitespace-nowrap">{fmtDay(r.data.dueDate)}</span>,
                              // The row's own status: a colour-coded dropdown
                              // the operator drives (Draft → Ready to issue →
                              // Issued, or Cancelled). No approval chain behind
                              // it — a change saves the word straight to the row.
                              <span key="st" className="inline-flex items-center gap-1.5 whitespace-nowrap">
                                <span
                                  className="h-[8px] w-[8px] rounded-full"
                                  style={{ background: RFQ_STATUS_COLOR[status] ?? 'var(--muted)' }}
                                  aria-hidden="true"
                                />
                                <select
                                  aria-label={`Set status of RFQ ${String(r.data.item ?? r.ref)}`}
                                  className="h-7 rounded-md px-2 text-[12.5px] font-medium outline-none"
                                  style={{
                                    border: `1px solid ${RFQ_STATUS_COLOR[status] ?? 'var(--line)'}`,
                                    color: RFQ_STATUS_COLOR[status] ?? 'var(--text)',
                                    background: 'var(--panel)',
                                  }}
                                  value={status}
                                  disabled={rfqStatusBusy === r.id}
                                  onChange={(e) => void setRfqRowStatus(r, e.target.value)}
                                >
                                  {/* The live word (even a legacy one an old row
                                      still carries) is shown and selectable, so a
                                      value that is not one of the four ladder words
                                      is never silently dropped. */}
                                  {!RFQ_STATUSES.includes(status) ? <option value={status}>{status || '—'}</option> : null}
                                  {RFQ_STATUSES.map((s) => (
                                    <option key={s} value={s}>{s}</option>
                                  ))}
                                </select>
                              </span>,
                              <span key="a" className="flex items-center justify-end gap-1.5 whitespace-nowrap">
                                <Button variant="small" onClick={() => openRfq(r)}>Open</Button>
                                {/* One print per invited vendor: the label
                                    carries the count so a 3-vendor RFQ says so.
                                    Issue its sheets the moment the row is marked
                                    Issued (the dropdown above stamps the word). */}
                                <Button variant="small" onClick={() => printRfq(r)} disabled={invited.length === 0}>
                                  Print {invited.length > 0 ? `(${invited.length} vendor${invited.length === 1 ? '' : 's'})` : ''}
                                </Button>
                              </span>,
                            ];
                          })
                      }
                    empty={
                      rfFiltered.length === 0
                        ? rfqs.length > 0
                          ? 'No RFQs match the filters.'
                          : 'No RFQs yet. Create one to get started.'
                        : undefined
                    }
                  />
                </div>
              </Panel>
            </div>
          ) : null}

          {/* Enter Quotations tab */}
          {tab === 'quote' ? (
            <div className="mt-4">
              <Panel
                title="Vendor quotations"
                sub={qAnyFilter ? `${qFiltered.length} of ${quotes.length} lines` : `${quotes.length} lines`}
                bodyless
                actions={
                  <div className="flex flex-wrap items-center gap-2">
                    {/* Dynamic filters: options come from the quote lines
                        themselves, so a value appears only while some line
                        carries it. */}
                    <select
                      value={qRegBoq}
                      onChange={(e) => setQRegBoq(e.target.value)}
                      aria-label="Filter quotes by BOQ"
                      className="h-9 rounded-md border px-3 text-[13px] outline-none"
                      style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
                    >
                      <option value="">BOQ: All</option>
                      {qBoqOptions.map((v) => (
                        <option key={v} value={v}>BOQ: {v}</option>
                      ))}
                    </select>
                    <select
                      value={qRegRfq}
                      onChange={(e) => setQRegRfq(e.target.value)}
                      aria-label="Filter quotes by RFQ"
                      className="h-9 rounded-md border px-3 text-[13px] outline-none"
                      style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
                    >
                      <option value="">RFQ: All</option>
                      {qRfqOptions.map((v) => (
                        <option key={v} value={v}>RFQ: {v}</option>
                      ))}
                    </select>
                    <select
                      value={qRegVendor}
                      onChange={(e) => setQRegVendor(e.target.value)}
                      aria-label="Filter quotes by vendor"
                      className="h-9 rounded-md border px-3 text-[13px] outline-none"
                      style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
                    >
                      <option value="">Vendor: All</option>
                      {qVendorOptions.map((v) => (
                        <option key={v} value={v}>Vendor: {v}</option>
                      ))}
                    </select>
                    <Button variant="small" onClick={() => openComparison('tech')}>Technical comparison</Button>
                    <Button variant="small" onClick={() => openComparison('comm')}>Commercial comparison</Button>
                    <Button variant="primary" onClick={openNewQuote}>Add quote</Button>
                  </div>
                }
              >
                <div className="p-3">
                  <DataTable
                    columns={[
                      { key: 'rfq', label: 'RFQ' },
                      { key: 'boq', label: 'BOQ' },
                      { key: 'vendor', label: 'Vendor' },
                      { key: 'qdate', label: 'Quote date' },
                      { key: 'valid', label: 'Valid through' },
                      { key: 'rate', label: 'Unit rate (₹)', align: 'right' },
                      { key: 'qty', label: 'Qty', align: 'right' },
                      { key: 'total', label: 'Total (₹)', align: 'right' },
                      { key: 'deliv', label: 'Delivery (d)', align: 'right' },
                      { key: 'pay', label: 'Payment terms' },
                      { key: 'status', label: 'Status', align: 'right' },
                      { key: 'compare', label: 'Compare', align: 'right' },
                    ]}
                    rows={
                      qFiltered.map((q) => {
                            const s = String(q.data.status ?? '');
                            return [
                              <span key="rfq" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{String(q.data.rfqRef ?? '')}</span>,
                              <span key="boq" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{String(q.data.boqRef ?? '')}</span>,
                              String(q.data.vendor ?? ''),
                              fmtDay(q.data.quoteDate),
                              fmtDay(q.data.validThrough),
                              <span key="rate" className="num">₹{inr(Number(q.data.unitRate ?? 0))}</span>,
                              <span key="qty" className="num">{qtyf(Number(q.data.quantity ?? 0))}</span>,
                              <span key="total" className="num">₹{inr(Number(q.data.totalAmount ?? 0))}</span>,
                              <span key="deliv" className="num">{String(q.data.deliveryDays ?? '—')}</span>,
                              String(q.data.paymentTerms ?? ''),
                              <Chip key="s" tone={QUOTE_STATUS_TONE[s] ?? 'mute'}>{s || '—'}</Chip>,
                              <span key="compare" className="flex justify-end gap-1">
                                <button
                                  type="button"
                                  className="text-[11px] underline"
                                  style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer' }}
                                  onClick={() => openComparison('tech', String(q.data.rfqRef ?? ''))}
                                >
                                  Technical
                                </button>
                                <button
                                  type="button"
                                  className="text-[11px] underline"
                                  style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer' }}
                                  onClick={() => openComparison('comm', String(q.data.rfqRef ?? ''))}
                                >
                                  Commercial
                                </button>
                              </span>,
                            ];
                          })
                      }
                    empty={
                      qFiltered.length === 0
                        ? quotes.length > 0
                          ? 'No quotations match the filters.'
                          : 'No quotations yet. Use Add quote to enter a vendor response.'
                        : undefined
                    }
                  />
                </div>
              </Panel>
            </div>
          ) : null}

          {/* Compare and Award tab */}
          {tab === 'compare' ? (
            <div className="mt-4 space-y-4">
              {quoteGroups.length === 0 ? (
                <Panel title="Quote comparison">
                  <p className="m-0 text-[13px]" style={{ color: 'var(--muted)' }}>
                    No quote lines yet. Add quotations on the Enter Quotations tab and they
                    will appear here grouped by BOQ item.
                  </p>
                </Panel>
              ) : (
                quoteGroups.map((g) => {
                  const loRate = lowestRateByBoq.get(g.boqRef);
                  const loTotal = lowestTotalByBoq.get(g.boqRef);
                  return (
                    <Panel key={g.boqRef} title={`${g.boqRef} — ${g.boqDesc} ${g.unit ? `(${g.unit})` : ''}`} sub={`${g.boqQty} ${g.unit ?? ''} in BOQ · ${g.quotes.length} quote(s)`}>
                      <div className="overflow-x-auto">
                        <DataTable
                          columns={[
                            { key: 'vendor', label: 'Vendor' },
                            { key: 'contact', label: 'Contact' },
                            { key: 'qdate', label: 'Quote date' },
                            { key: 'valid', label: 'Valid through' },
                            { key: 'rate', label: 'Unit rate (₹)', align: 'right' },
                            { key: 'qty', label: 'Qty', align: 'right' },
                            { key: 'total', label: 'Total (₹)', align: 'right' },
                            { key: 'deliv', label: 'Delivery (d)', align: 'right' },
                            { key: 'pay', label: 'Payment terms' },
                            { key: 'status', label: 'Status', align: 'right' },
                            { key: 'award', label: '' },
                          ]}
                          rows={
                            g.quotes.length === 0
                              ? [['No quotes yet.']]
                              : g.quotes.map((q) => {
                                  const r = quoteRateOf(q);
                                  const t = quoteTotalOf(q);
                                  const s = String(q.data.status ?? '');
                                  const isLoRate = loRate !== undefined && r > 0 && r === loRate;
                                  const isLoTotal = loTotal !== undefined && t > 0 && t === loTotal;
                                  return [
                                    <span key="v" className="font-medium">{String(q.data.vendor ?? '')}</span>,
                                    String(q.data.contact ?? '—'),
                                    fmtDay(q.data.quoteDate),
                                    fmtDay(q.data.validThrough),
                                    <span key="rate" className="num" style={isLoRate ? { color: 'var(--success, #16a34a)', fontWeight: 700 } : undefined}>₹{inr(r)}</span>,
                                    <span key="qty" className="num">{qtyf(Number(q.data.quantity ?? 0))}</span>,
                                    <span key="total" className="num" style={isLoTotal ? { color: 'var(--success, #16a34a)', fontWeight: 700 } : undefined}>₹{inr(t)}</span>,
                                    <span key="deliv" className="num">{String(q.data.deliveryDays ?? '—')}</span>,
                                    String(q.data.paymentTerms ?? '—'),
                                    <Chip key="s" tone={QUOTE_STATUS_TONE[s] ?? 'mute'}>{s || '—'}</Chip>,
                                    <span key="a" className="flex items-center justify-end">
                                      {s !== 'Accepted' && s !== 'Rejected' ? (
                                        <Button variant="small" onClick={() => awardQuote(q)}>Award</Button>
                                      ) : null}
                                    </span>,
                                  ];
                                })
                          }
                          empty="No quotes yet."
                        />
                      </div>
                    </Panel>
                  );
                })
              )}
            </div>
          ) : null}

          {/* Indent Coverage tab */}
          {tab === 'coverage' ? (
            <div className="mt-4 space-y-4">
              {indentCoverage.length === 0 ? (
                <Panel title="Indent coverage">
                  <p className="m-0 text-[13px]" style={{ color: 'var(--muted)' }}>
                    No indents with items yet. Raise an indent on the BOQ Indent Desk and its
                    quantity-versus-RFQ tracking will appear here.
                  </p>
                </Panel>
              ) : (
                indentCoverage.map((g) => (
                  <Panel
                    key={g.indentRef}
                    title={`${g.prNo} — Indent ${g.indentRef}`}
                    sub={`original ${qtyf(g.totalOriginal)} · outstanding ${qtyf(g.totalOutstanding)}`}
                    bodyless
                  >
                    <div className="overflow-x-auto p-3">
                      <DataTable
                        columns={[
                          { key: 'boq', label: 'Item' },
                          { key: 'desc', label: 'Description' },
                          { key: 'orig', label: 'Indent qty', align: 'right' },
                          { key: 'cov', label: 'In active RFQs', align: 'right' },
                          { key: 'out', label: 'Outstanding', align: 'right' },
                          { key: 'rfqs', label: 'Covering RFQs' },
                        ]}
                        rows={g.items.map((it) => [
                          <span key="boq" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{it.boqRef}</span>,
                          <span key="desc" className="block max-w-[260px] truncate" title={it.desc || undefined}>
                            {it.desc || '—'}
                          </span>,
                          <span key="orig" className="num">{qtyf(it.original)}</span>,
                          <span key="cov" className="num">{qtyf(it.covered)}</span>,
                          <span key="out" className="num font-medium" style={{ color: it.outstanding === 0 ? 'var(--danger)' : 'var(--text)' }}>
                            {qtyf(it.outstanding)}
                          </span>,
                          <span key="rfqs" className="block max-w-[220px] truncate text-[12px]" style={{ color: 'var(--muted)' }} title={it.activeRfqs.map((x) => `${x.label} (${qtyf(x.qty)})`).join(', ') || undefined}>
                            {it.activeRfqs.length > 0
                              ? it.activeRfqs.map((x) => `${x.label} · ${qtyf(x.qty)}`).join(', ')
                              : '—'}
                          </span>,
                        ])}
                        empty="No items on this indent."
                      />
                    </div>
                  </Panel>
                ))
              )}
            </div>
          ) : null}

          {/* RFQ editor modal */}
          {rfqForm && rfqType ? (
            <div className="fixed inset-0 z-50 grid place-items-center p-4" style={{ background: 'rgba(15, 23, 41, 0.45)' }} role="dialog" aria-modal="true">
              <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-lg" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
                <header className="flex items-center justify-between px-4 py-3" style={{ borderBottom: '1px solid var(--line-2)' }}>
                  <h3 className="m-0 text-[14px] font-semibold">{rfqForm === 'new' ? 'New RFQ' : `Edit ${rfqForm.ref}`}</h3>
                  <button type="button" className="text-[18px] leading-none" style={{ color: 'var(--muted)', background: 'none', border: 'none', cursor: 'pointer' }} onClick={closeRfqForm} aria-label="Close">×</button>
                </header>
                <div className="p-4">
                  <RfqFormBody
                    existing={rfqForm}
                    boq={boq}
                    indented={indented}
                    item={rfqItem} setItem={setRfqItem}
                    prRef={rfqPrRef} setPrRef={setRfqPrRef}
                    remarks={rfqRemarks} setRemarks={setRfqRemarks}
                    err={rfqErr}
                    rfqDate={rfqDate} setRfqDate={setRfqDate}
                    deliverySite={rfqDeliverySite} setDeliverySite={setRfqDeliverySite}
                    subject={rfqSubject} setSubject={setRfqSubject}
                    rfqTerms={rfqTerms} setRfqTerms={setRfqTerms}
                    sourceNote={rfqPrRef ? `Source: indent ${rfqPrRef}` : 'Source: BOQ balances'}
                    indents={indents}
                    rfqs={rfqs}
                    vendorMasters={vendorMasters}
                    suppliers={rfqSupList} setSuppliers={setRfqSupList}
                    terms={rfqTermRows} setTerms={setRfqTermRows}
                    files={rfqFiles} setFiles={setRfqFiles}
                    filesUploadError={rfqFilesErr} setFilesUploadError={setRfqFilesErr}
                    items={rfqItems} setItems={setRfqItems}
                    project={rfqProject} setProject={setRfqProject}
                    projectOptions={rfProjectNames}
                  />
                  <div className="mt-4 flex justify-end gap-2">
                    <Button variant="small" onClick={closeRfqForm}>Cancel</Button>
                    <Button variant="primary" onClick={() => void saveRfq()} disabled={rfqBusy}>{rfqBusy ? 'Saving…' : 'Save RFQ'}</Button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {/* Quote editor modal */}
          {quoteForm && quoteType ? (
            <div className="fixed inset-0 z-50 grid place-items-center p-4" style={{ background: 'rgba(15, 23, 41, 0.45)' }} role="dialog" aria-modal="true">
              <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-lg" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
                <header className="flex items-center justify-between px-4 py-3" style={{ borderBottom: '1px solid var(--line-2)' }}>
                  <h3 className="m-0 text-[14px] font-semibold">{quoteForm === 'new' ? 'New quotation' : `Edit ${quoteForm.ref}`}</h3>
                  <button type="button" className="text-[18px] leading-none" style={{ color: 'var(--muted)', background: 'none', border: 'none', cursor: 'pointer' }} onClick={closeQuoteForm} aria-label="Close">×</button>
                </header>
                <div className="p-4">
                  {quoteFields()}
                  <div className="mt-4 flex justify-end gap-2">
                    <Button variant="small" onClick={closeQuoteForm}>Cancel</Button>
                    <Button variant="primary" onClick={() => void saveQuote()} disabled={quoteBusy}>{quoteBusy ? 'Saving…' : 'Save'}</Button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}
