'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { RFQ_DEFAULT_TERMS, RfqFormBody, checkRfqIndentQty, computeIndentQty, type RfqSupplierRow, type RfqTermRow } from '@/components/RfqFormBody';
import {
  Button, Chip, DataTable, Grid, KpiGrid, Notice, PageHead, Panel,
} from '@/components/ui';
import { counts, isoDay, linesOf } from '@/components/IndentDialog';
import { lineRate } from '@/lib/boq-price';
import { supplierContact, suppliersOf, termsOf } from '@/lib/comparative';
import { projects, records } from '@/lib/services';
import type { RecordRow, RecordType } from '@/lib/types';

/* ------------------------------------------------------------------ */
/*  Keys                                                               */
/* ------------------------------------------------------------------ */

const RFQ_KEY = 'rfq_registers';
const QUOTE_KEY = 'rfq_quotes';
const BOQ_KEY = 'boq_register';
const IND_KEY = 'boq_indents';

const RFQ_STATUSES = [
  'Not yet issued', 'RFQ issued', 'Awaiting offers', 'Offers received',
  'Technical evaluation', 'Commercial evaluation', 'PO placed', 'Closed',
];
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
  const [rfqFilter, setRfqFilter] = useState('');
  const [rfqErr, setRfqErr] = useState('');
  /* The desk's New RFQ dialog head fields: date, delivery site, subject and
     the terms printed on the RFQ. */
  const [rfqDate, setRfqDate] = useState('');
  const [rfqDeliverySite, setRfqDeliverySite] = useState('');
  const [rfqSubject, setRfqSubject] = useState('');
  const [rfqTerms, setRfqTerms] = useState(RFQ_DEFAULT_TERMS);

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

  /** The register table after all four filters: BOQ matches a row's own
   *  lines or head reference, PR/indent matches through the covered BOQ
   *  items, project and status match directly. */
  const rfFiltered = useMemo(() => {
    return rfqs.filter((r) => {
      if (rfRegStatus && String(r.data.status ?? '') !== rfRegStatus) return false;
      if (rfRegProject && String(r.projectId ?? '') !== rfRegProject) return false;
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
  }, [rfqs, rfRegStatus, rfRegProject, rfRegBoq, rfRegPr, prCoveredRefs, boqNoMap]);

  const rfAnyFilter = rfRegStatus !== '' || rfRegBoq !== '' || rfRegProject !== '' || rfRegPr !== '';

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
      const boq = Array.from(boqSet).sort((a, b) => a.localeCompare(b));
      const indSet = new Set<string>();
      for (const b of boq) for (const n of indentByBoq.get(b) ?? []) indSet.add(n);
      const prRef = String(r.data.prRef ?? '').trim();
      if (prRef) indSet.add(prRef);
      out.set(r.id, { boq, indents: Array.from(indSet).sort((a, b) => a.localeCompare(b)) });
    }
    return out;
  }, [rfqs, indents]);

  const [rfqSelCount, rfqSelValue] = useMemo(() => {
    let n = 0;
    let t = 0;
    for (const b of boq) {
      const qn = Number(rfqLines[b.ref]) || 0;
      if (qn > 0) n += 1;
      t += qn * lineRate(b);
    }
    return [n, t];
  }, [boq, rfqLines]);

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
   * one item with a quantity above zero. Lines ride on the register's
   * `lines` table; the head `boqRef` keeps the first line's ref for old
   * screens.
   */
  async function saveRfq(): Promise<void> {
    const outLines = Object.entries(rfqLines)
      .map(([boqRef, v]) => ({ boqRef, qty: Number(v) || 0 }))
      .filter((l) => l.qty > 0);
    if (outLines.length === 0) {
      setRfqErr('Enter a quantity above zero for at least one item.');
      return;
    }
    if (!String(rfqItem).trim()) {
      setRfqErr('RFQ number is required before saving.');
      return;
    }
    // Stored lines with no cell in the table carry forward untouched.
    const stored = rfqForm !== 'new' && rfqForm ? linesOf(rfqForm) : [];
    const carried = stored.filter((c) => !(c.boqRef in rfqLines));
    // Indent cap: every line saved with the RFQ — the table cells plus the
    // carried lines — may not exceed the linked indent's outstanding
    // quantity (original minus the other active RFQs). The backend repeats
    // this check on every save, so a direct API call cannot over-commit it.
    const capErr = checkRfqIndentQty({
      lines: [...outLines, ...carried],
      prRef: rfqPrRef,
      indents,
      rfqs,
      selfId: rfqForm !== 'new' && rfqForm ? rfqForm.id : undefined,
    });
    if (capErr) {
      setRfqErr(capErr);
      return;
    }
    // Invited suppliers and their quote terms — the comparative statement
    // builds its grids from these rows.
    const supOut = rfqSupList.map((s) => ({ s: s.name.trim(), contact: s.contact, phone: s.phone, email: s.email })).filter((x) => x.s);
    const termsOut = Object.entries(rfqTermRows)
      .map(([s, t]) => ({ s, pay: t.pay, days: t.days, valid: t.valid, gst: t.gst, freight: t.freight }))
      .filter((x) => x.s);
    setRfqBusy(true);
    setRfqErr('');
    const headRef = outLines[0].boqRef;
    const data = {
      item: rfqItem.trim(),
      prRef: rfqPrRef,
      boqRef: headRef,
      dueDate: rfqDueDate || undefined,
      vendorsInvited: supOut.length > 0 ? supOut.length : Number(rfqVendorsInvited) || 0,
      remarks: rfqRemarks,
      lines: [...outLines, ...carried],
      suppliers: supOut,
      supTerms: termsOut,
      rfqDate: rfqDate || undefined,
      deliverySite: rfqDeliverySite,
      subject: rfqSubject,
      rfqTerms: rfqTerms,
    };
    try {
      if (rfqForm === 'new') await records.create(RFQ_KEY, { data: { ...data, status: 'Not yet issued' } });
      else if (rfqForm) await records.update(RFQ_KEY, rfqForm.id, { data: { ...data, status: rfqStatus } });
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
    setRfqStatus('Not yet issued');
    setRfqLines({});
    setRfqFilter('');
    setRfqErr('');
    setRfqSupList([]);
    setRfqTermRows({});
    setRfqForm('new');
  }

  /** Open a saved RFQ in the shared form: its lines back into the table. */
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
    setRfqFilter('');
    setRfqErr('');
    // Invited suppliers and quote terms back into the editors.
    const ss = suppliersOf(r);
    setRfqSupList(ss.map((s) => {
      const c = supplierContact(r, s);
      return { name: s, contact: c.contact, phone: c.phone, email: c.email };
    }));
    const tt = termsOf(r);
    const initTerms: Record<string, RfqTermRow> = {};
    for (const [s, t] of tt) initTerms[s] = { pay: t.pay ?? '', days: t.days ?? '', valid: t.valid ?? '', gst: t.gst ?? '', freight: t.freight ?? '' };
    setRfqTermRows(initTerms);
    setRfqForm(r);
  }

  function closeRfqForm() {
    setRfqForm(null);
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
          BOQ reference
          <select className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qBoqRef} onChange={(e) => {
            const v = e.target.value;
            setQBoqRef(v);
            const row = boq.find((b) => b.ref === v);
            if (row) {
              setQBoqDesc(String(row.data.description ?? ''));
              setQBoqUnit(String(row.data.unit ?? ''));
              setQBoqQty(String(row.data.quantity ?? '0'));
              // A vendor normally offers the full BOQ quantity: prefill Qty
              // offered when it has not been entered yet, so the derived
              // Total amount appears straight away (rate × qty).
              setQQtyOffered((prev) => (prev === '' || prev === '0' ? String(row.data.quantity ?? '0') : prev));
            }
          }}>
            <option value="">— select BOQ line —</option>
            {(() => {
              // The lines on the chosen RFQ come first — that is what the
              // vendor is quoting against — then every other BOQ item.
              const onRfq = new Set<string>();
              const rfqRow = rfqs.find((r) => r.ref === qRfqRef);
              if (rfqRow) for (const l of linesOf(rfqRow)) onRfq.add(l.boqRef);
              const sorted = boq.slice().sort((a, b) => String(a.ref).localeCompare(String(b.ref)));
              const first = sorted.filter((b) => onRfq.has(b.ref));
              const rest = sorted.filter((b) => !onRfq.has(b.ref));
              const list = [...first, ...rest];
              const shown = list.some((b) => b.ref === qBoqRef) || !qBoqRef ? list : [{ id: `__${qBoqRef}`, ref: qBoqRef, data: {} } as RecordRow, ...list];
              return shown.map((b) => (
                <option key={b.id} value={b.ref}>
                  {b.ref}{b.data.description ? ` — ${String(b.data.description)}` : ''}{onRfq.has(b.ref) ? ' · on this RFQ' : ''}
                </option>
              ));
            })()}
          </select>
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          BOQ description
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
  const awaitingCount = rfqs.filter((r) => ['Not yet issued', 'RFQ issued', 'Awaiting offers'].includes(String(r.data.status ?? ''))).length;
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
      // The live RFQs claiming this indent's quantity, per item.
      const activeRfqs = rfqs
        .filter((r) => String(r.data.prRef ?? '').trim() === p.ref && !['Closed', 'Cancelled'].includes(String(r.data.status ?? '')))
        .map((r) => ({ label: String(r.data.item ?? r.ref), lines: linesOf(r) }));
      const items: ItemRow[] = [];
      let totalOriginal = 0;
      let totalOutstanding = 0;
      for (const [boqRef, original] of [...iq.original.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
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
            .map((x) => ({ label: x.label, qty: x.lines.find((l) => l.boqRef === boqRef)?.qty ?? 0 }))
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
                    <Button variant="primary" onClick={openNewRfq}>New RFQ</Button>
                  </div>
                }
              >
                <div className="p-3">
                  <DataTable
                    columns={[
                      { key: 'no', label: 'RFQ no' },
                      { key: 'subject', label: 'Subject' },
                      { key: 'boq', label: 'BOQ' },
                      { key: 'indents', label: 'Indents' },
                      { key: 'vendors', label: 'Vendors invited' },
                      { key: 'due', label: 'Due' },
                      { key: 'a', label: '' },
                    ]}
                    rows={
                      rfFiltered.map((r) => {
                            const invited = suppliersOf(r, quotes);
                            const subject = String(r.data.subject ?? '').trim();
                            const src = rfqSources.get(r.id);
                            const boqRefs = src?.boq ?? [];
                            const indentRefs = src?.indents ?? [];
                            return [
                              <span key="no" className="num whitespace-nowrap text-[12px]" style={{ color: 'var(--muted)' }}>{String(r.data.item ?? r.ref)}</span>,
                              <span key="subj" className="block max-w-[320px] truncate" title={subject || undefined}>
                                {subject || <span style={{ color: 'var(--muted)' }}>—</span>}
                              </span>,
                              <span key="boq" className="block max-w-[180px] truncate" title={boqRefs.join(', ') || undefined}>
                                {boqRefs.length > 0 ? boqRefs.join(', ') : <span style={{ color: 'var(--muted)' }}>—</span>}
                              </span>,
                              <span key="ind" className="block max-w-[180px] truncate" title={indentRefs.join(', ') || undefined}>
                                {indentRefs.length > 0 ? indentRefs.join(', ') : <span style={{ color: 'var(--muted)' }}>—</span>}
                              </span>,
                              <span key="v" className="block max-w-[260px] truncate" title={invited.join(', ') || undefined}>
                                {invited.length > 0 ? invited.join(', ') : <span style={{ color: 'var(--muted)' }}>—</span>}
                              </span>,
                              fmtDay(r.data.dueDate),
                              <span key="a"><Button variant="small" onClick={() => openRfq(r)}>Open</Button></span>,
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
                    lines={rfqLines} setLines={setRfqLines}
                    filter={rfqFilter} setFilter={setRfqFilter}
                    nSel={rfqSelCount} total={rfqSelValue}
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
                  />
                  {rfqErr ? (
                    <p className="mt-2 mb-0 text-[12.5px]" role="alert" style={{ color: 'var(--danger)' }}>{rfqErr}</p>
                  ) : null}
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
