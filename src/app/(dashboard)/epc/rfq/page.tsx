'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { RFQ_DEFAULT_TERMS, RfqFormBody } from '@/components/RfqFormBody';
import {
  Button, Chip, DataTable, Grid, KpiGrid, Notice, PageHead, Panel,
} from '@/components/ui';
import { counts, isoDay, linesOf } from '@/components/IndentDialog';
import { lineRate } from '@/lib/boq-price';
import { records } from '@/lib/services';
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
const QUOTE_STATUSES = ['Received', 'Under evaluation', 'Accepted', 'Rejected'];
const QUOTE_STATUS_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  Received: 'info',
  'Under evaluation': 'warn',
  Accepted: 'ok',
  Rejected: 'bad',
};
const RFQ_STATUS_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  'Not yet issued': 'mute',
  'RFQ issued': 'info',
  'Awaiting offers': 'warn',
  'Offers received': 'warn',
  'Technical evaluation': 'warn',
  'Commercial evaluation': 'warn',
  'PO placed': 'ok',
  Closed: 'ok',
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
  const [tab, setTab] = useState<'create' | 'quote' | 'compare'>('create');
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

  const indented = useMemo(() => {
    const byRef = new Map<string, number>();
    for (const p of indents) {
      if (!counts(p)) continue;
      for (const l of linesOf(p)) byRef.set(l.boqRef, (byRef.get(l.boqRef) ?? 0) + l.qty);
    }
    return byRef;
  }, [indents]);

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
  const [qTotalAmount, setQTotalAmount] = useState('');
  const [qDeliveryDays, setQDeliveryDays] = useState('');
  const [qPaymentTerms, setQPaymentTerms] = useState('');
  const [qRemarks, setQRemarks] = useState('');
  const [qStatus, setQStatus] = useState('Received');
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
    setRfqBusy(true);
    setRfqErr('');
    const headRef = outLines[0].boqRef;
    const data = {
      item: rfqItem.trim(),
      prRef: rfqPrRef,
      boqRef: headRef,
      dueDate: rfqDueDate || undefined,
      vendorsInvited: Number(rfqVendorsInvited) || 0,
      remarks: rfqRemarks,
      lines: [...outLines, ...carried],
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
    setQTotalAmount('');
    setQDeliveryDays('');
    setQPaymentTerms('');
    setQRemarks('');
    setQStatus('Received');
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
            totalAmount: Number(qTotalAmount) || 0,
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
            totalAmount: Number(qTotalAmount) || 0,
            deliveryDays: Number(qDeliveryDays) || 0,
            paymentTerms: qPaymentTerms,
            remarks: qRemarks,
            status: qStatus,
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


  /* ------------------------------------------------------------------ */
  /*  Quote editor fields                                                */
  /* ------------------------------------------------------------------ */

  const QuoteFields = () => {
    if (!quoteType || !quoteForm) return null;
    const isNew = quoteForm === 'new';

    useEffect(() => {
      if (isNew) return;
      setQRfqRef(String(quoteForm.data.rfqRef ?? ''));
      setQBoqRef(String(quoteForm.data.boqRef ?? ''));
      setQBoqDesc(String(quoteForm.data.boqItemDesc ?? ''));
      setQBoqUnit(String(quoteForm.data.boqUnit ?? ''));
      setQBoqQty(String(quoteForm.data.boqQty ?? '0'));
      setQVendor(String(quoteForm.data.vendor ?? ''));
      setQQuoteDate(String(quoteForm.data.quoteDate ?? todayIso()));
      setQValidThrough(String(quoteForm.data.validThrough ?? ''));
      setQUnitRate(String(quoteForm.data.unitRate ?? ''));
      setQQtyOffered(String(quoteForm.data.quantity ?? '0'));
      setQTotalAmount(String(quoteForm.data.totalAmount ?? ''));
      setQDeliveryDays(String(quoteForm.data.deliveryDays ?? ''));
      setQPaymentTerms(String(quoteForm.data.paymentTerms ?? ''));
      setQRemarks(String(quoteForm.data.remarks ?? ''));
      setQStatus(String(quoteForm.data.status ?? ''));
      setQRank(String(quoteForm.data.rank ?? ''));
    }, [quoteForm, isNew]);

    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          RFQ reference
          <input className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qRfqRef} onChange={(e) => setQRfqRef(e.target.value)} />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          BOQ reference
          <input className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qBoqRef} onChange={(e) => setQBoqRef(e.target.value)} />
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
          <input className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qVendor} onChange={(e) => setQVendor(e.target.value)} />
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
          <input type="number" min={0} step="0.01" className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qUnitRate} onChange={(e) => {
            const v = e.target.value;
            setQUnitRate(v);
            const q = Number(qQtyOffered) || 0;
            const r = Number(v) || 0;
            if (q && r) setQTotalAmount(String(q * r));
          }} />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Qty offered
          <input type="number" min={0} className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qQtyOffered} onChange={(e) => {
            const v = e.target.value;
            setQQtyOffered(v);
            const q = Number(v) || 0;
            const r = Number(qUnitRate) || 0;
            if (q && r) setQTotalAmount(String(q * r));
          }} />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Total amount (₹)
          <input type="number" min={0} step="0.01" className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qTotalAmount} onChange={(e) => setQTotalAmount(e.target.value)} />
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
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Status
          <select className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={qStatus} onChange={(e) => setQStatus(e.target.value)}>
            {QUOTE_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
      </div>
    );
  };

  /* ------------------------------------------------------------------ */
  /*  Comparison helpers                                                 */
  /* ------------------------------------------------------------------ */

  const quoteRateOf = (q: RecordRow): number => Number(q.data.unitRate ?? 0);
  const quoteTotalOf = (q: RecordRow): number => Number(q.data.totalAmount ?? 0);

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
                sub={`${rfqs.length} raised`}
                bodyless
                actions={
                  <Button variant="primary" onClick={openNewRfq}>New RFQ</Button>
                }
              >
                <div className="p-3">
                  <DataTable
                    columns={[
                      { key: 'no', label: 'RFQ no' },
                      { key: 'lines', label: 'Lines', align: 'right' },
                      { key: 'pr', label: 'PR ref' },
                      { key: 'vendors', label: 'Vendors invited', align: 'right' },
                      { key: 'offers', label: 'Offers', align: 'right' },
                      { key: 'due', label: 'Due' },
                      { key: 'status', label: 'Status', align: 'right' },
                      { key: 'a', label: '' },
                    ]}
                    rows={
                      rfqs.length === 0
                        ? [['No RFQs yet. Create one to get started.']]
                        : rfqs.map((r) => {
                            const s = String(r.data.status ?? '');
                            const ln = linesOf(r);
                            return [
                              <span key="no" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{String(r.data.item ?? r.ref)}</span>,
                              <span key="l" className="num">{ln.length > 0 ? String(ln.length) : '—'}</span>,
                              <span key="pr">{String(r.data.prRef ?? '') || '—'}</span>,
                              <span key="v" className="num">{String(r.data.vendorsInvited ?? 0)}</span>,
                              <span key="o" className="num">{quotes.filter((q) => String(q.data.rfqRef ?? '') === r.ref).length}</span>,
                              fmtDay(r.data.dueDate),
                              <Chip key="s" tone={RFQ_STATUS_TONE[s] ?? 'mute'}>{s || '—'}</Chip>,
                              <span key="a"><Button variant="small" onClick={() => openRfq(r)}>Open</Button></span>,
                            ];
                          })
                      }
                    empty="No RFQs yet."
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
                sub={`${quotes.length} lines`}
                bodyless
                actions={
                  <Button variant="primary" onClick={openNewQuote}>Add quote</Button>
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
                      quotes.length === 0
                        ? [['No quotations yet. Use Add quote to enter a vendor response.']]
                        : quotes.map((q) => {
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
                    empty="No quotations yet."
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
                    dueDate={rfqDueDate} setDueDate={setRfqDueDate}
                    vendorsInvited={rfqVendorsInvited} setVendorsInvited={setRfqVendorsInvited}
                    remarks={rfqRemarks} setRemarks={setRfqRemarks}
                    status={rfqStatus} setStatus={setRfqStatus}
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
                    vendorMasters={vendorMasters}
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
                  <QuoteFields />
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
