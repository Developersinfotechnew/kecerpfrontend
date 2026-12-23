'use client';

import { useCallback, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';

import { RecordForm } from '@/components/RecordForm';
import { ImportExcelModal } from '@/components/ImportExcelModal';
import {
  BOQ_KEY,
  IND_KEY,
  IndentDialog,
  MoneyCtx,
  counts,
  fmtDay,
  inr,
  isoDay,
  linesOf,
  qtyf,
  useMoney,
} from '@/components/IndentDialog';
import { RFQ_DEFAULT_TERMS, RfqFormBody, type RfqSupplierRow, type RfqTermRow } from '@/components/RfqFormBody';
import { CmpTab } from '@/components/CmpStatement';
import { TermsEditor } from '@/components/TermsEditor';
import { clausesFromTerms, standardPoTermsText } from '@/lib/po-terms';
import { AWD_KEY, commStats, eligible, isCleared, l1Of, supplierContact, suppliersOf, termsOf, viewOf } from '@/lib/comparative';
import { Button, Chip, DataTable, Grid, KpiGrid, Notice, PageHead, Panel } from '@/components/ui';
import type { ChipTone } from '@/components/ui';
import { toast } from '@/components/toast';
import { deriveBoqLine, isLumpSum, lineAmount, lineRate, lineUnits, round2 } from '@/lib/boq-price';
import { rupeesInWords } from '@/lib/amount-words';
import { buildL1PoDraft, poDraftData, type L1PoDraft } from '@/lib/po-draft';
import { openPrintReport } from '@/lib/print-report';
import { projects, records } from '@/lib/services';
import { useSession } from '@/app/session';
import type { RecordRow, RecordType } from '@/lib/types';

/**
 * BOQ Indent Desk — the client's "BOQ Indent Desk".
 *
 * Two live registers behind one screen:
 *   boq_register — the approved Bill of Quantities (the reference).
 *   boq_indents  — one row per indent / PR; its item lines live on a
 *                  CR-11 table field and point back at BOQ refs.
 *
 * Every number on this screen is derived: indented qty and balance are the
 * arithmetic of the indent lines against the BOQ quantity, so they move the
 * moment a line moves. Nothing here is stored as a snapshot.
 */

const PRIORITY_TONE: Record<string, ChipTone> = { Urgent: 'bad', Normal: 'info', Low: 'mute' };

/** Today as YYYY-MM-DD from LOCAL date pieces. toISOString() is UTC: at
 *  UTC+5:30 the first 5:30 of the morning would report yesterday. */
function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addDaysIso(base: string, days: number): string {
  // Both ends built from local date pieces: a UTC parse or toISOString output
  // would shift the day at UTC+5:30.
  const d = new Date(Number(base.slice(0, 4)), Number(base.slice(5, 7)) - 1, Number(base.slice(8, 10)));
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The desk's date format, dd-mm-yyyy: stored on the `rfqDate` text field
 *  and printed exactly as the operator sees it — no ISO conversion. */
function todayDmy(): string {
  const d = new Date();
  return String(d.getDate()).padStart(2, '0') + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getFullYear());
}

/** The desk's sample BOQ: [description, unit, qty, rate per unit]. Unit is
 *  the desk's short form; `UNIT_MAP` lands it on a registered option. */
const SAMPLE_BOQ: [string, string, number, number][] = [
  ['Site clearing and grubbing', 'sqm', 2400, 38],
  ['Excavation in ordinary soil', 'cum', 950, 185],
  ['Backfilling with selected earth', 'cum', 420, 142],
  ['PCC 1:4:8 below foundation', 'cum', 64, 5650],
  ['RCC M25 in footings and columns', 'cum', 180, 7850],
  ['RCC M25 in slabs and beams', 'cum', 310, 8120],
  ['Reinforcement steel Fe500D', 'kg', 42000, 68],
  ['Shuttering for columns and beams', 'sqm', 1650, 540],
  ['Brick masonry 230 mm in CM 1:6', 'cum', 210, 6900],
  ['AAC block masonry 150 mm', 'cum', 140, 5400],
  ['Cement plaster 12 mm internal', 'sqm', 3800, 285],
  ['Cement plaster 20 mm external', 'sqm', 2100, 340],
  ['Vitrified tile flooring 600x600', 'sqm', 1450, 980],
  ['Granite counter slab 20 mm', 'sqm', 85, 4200],
  ['Waterproofing, brick bat coba', 'sqm', 640, 420],
  ['Anti-termite treatment', 'sqm', 1200, 46],
  ['Internal emulsion paint, two coat', 'sqm', 6200, 92],
  ['External acrylic paint', 'sqm', 2300, 128],
  ['UPVC pipe 110 mm, supply and fix', 'rmt', 380, 620],
  ['CPVC pipe 25 mm, supply and fix', 'rmt', 720, 235],
  ['FRLS copper wire 2.5 sqmm', 'rmt', 5400, 58],
  ['Modular switch and socket points', 'nos', 460, 640],
  ['Aluminium sliding window', 'sqm', 190, 6200],
  ['Flush door with frame, teak finish', 'nos', 72, 9400],
];
/** Desk short units → the boq_register select options. */
const UNIT_MAP: Record<string, string> = { sqm: 'Sq m', cum: 'Cum', kg: 'Kg', rmt: 'Rmt', nos: 'No' };
const SAMPLE_RAISED_BY = ['Ramesh Patil', 'Sunita Rao', 'Imran Sheikh', 'Anita Desai', 'Vikram Joshi'];
const SAMPLE_SITES = ['Block A', 'Block B', 'Podium level', 'Basement raft', 'Site store'];
const STATUS_TONE: Record<string, ChipTone> = { Draft: 'mute', Submitted: 'warn', Approved: 'ok', Ordered: 'ok', Rejected: 'bad' };
const STATUS_WORDS = ['Draft', 'Submitted', 'Approved', 'Ordered', 'Rejected'];

/** The desk's tab keys. ?tab= on the URL is one of these: a sidebar row can
 *  open the desk directly on a tab (the Execution "Indents / PR" row lands
 *  on ?lens=execution&tab=pr), so the first paint and LensSync both read it. */
const DESK_TABS = new Set(['ov', 'boq', 'pr', 'rfq', 'po', 'cmp', 'pt']);
function tabFromUrl(): 'ov' | 'boq' | 'pr' | 'rfq' | 'po' | 'cmp' | 'pt' {
  if (typeof window === 'undefined') return 'ov';
  const t = new URLSearchParams(window.location.search).get('tab');
  return t && DESK_TABS.has(t) ? (t as 'ov' | 'boq' | 'pr' | 'rfq' | 'po' | 'cmp' | 'pt') : 'ov';
}

export default function EpcBoqIndentPage() {
  const { can } = useSession();
  const mayCreate = can('boq:create');
  const mayDelete = can('boq:delete');
  const mayProcCreate = can('procurement:create');
  const mayProcDelete = can('procurement:delete');

  const [tab, setTab] = useState<'ov' | 'boq' | 'pr' | 'rfq' | 'po' | 'cmp' | 'pt'>(() => tabFromUrl());
  /** Execution / Commercial lens: the Execution lens never surfaces money
   *  (rates, amounts, values); Commercial shows the full desk. The URL is
   *  the source of truth — the sidebar carries two rows onto one screen
   *  (Execution group: ?lens=execution, Commercial group: plain path) — so
   *  LensSync below follows ?lens= and this switcher writes back to it. */
  // First paint straight from the URL so the Commercial row (plain path)
  // never flashes the masked view; LensSync then tracks sidebar navigations.
  const [mode, setMode] = useState<'execution' | 'commercial'>(() =>
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('lens') === 'execution'
      ? 'execution'
      : 'commercial',
  );
  const money = mode === 'commercial';
  const router = useRouter();

  /** The two sidebar rows share this one route. The switcher writes the
   *  lens back to the URL so the sidebar highlight, the link and a refresh
   *  all agree; LensSync reads it back when a sidebar row is clicked. */
  function switchMode(k: 'execution' | 'commercial'): void {
    setMode(k);
    // Keep the operator on their current tab: the URL carries ?tab= too, so
    // a lens switch is a lens switch, not a jump back to the Overview.
    const qs = new URLSearchParams(window.location.search);
    const tabQs = qs.get('tab') ? `&tab=${qs.get('tab')}` : '';
    router.replace(k === 'execution' ? `/epc/boq-indent?lens=execution${tabQs}` : `/epc/boq-indent${tabQs}`, { scroll: false });
  }

  const [boqType, setBoqType] = useState<RecordType | null>(null);
  const [boq, setBoq] = useState<RecordRow[]>([]);
  const [indents, setIndents] = useState<RecordRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // The two print-tab selections live on the page so a row-level Print button
  // can hand them across when it jumps to the tab.
  const [ptDoc, setPtDoc] = useState<'boq' | 'pr'>('boq');
  const [ptPr, setPtPr] = useState('');

  // BOQ line editor + Excel import.
  const [boqForm, setBoqForm] = useState<RecordRow | 'new' | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  // The indent / PR dialog.
  const [dlg, setDlg] = useState<RecordRow | 'new' | null>(null);

  // RFQ tab state.
  const [rfqs, setRfqs] = useState<RecordRow[]>([]);
  const [quotes, setQuotes] = useState<RecordRow[]>([]);
  const [rfqLoading, setRfqLoading] = useState(true);
  const [rfqError, setRfqError] = useState<string | null>(null);
  const [vendorMasters, setVendorMasters] = useState<RecordRow[]>([]);

  /* lifted RFQ form state — shared so the three start paths (New RFQ on the
     RFQ tab, RFQ from a BOQ line, RFQ from an indent) open the SAME form,
     pre-filled differently. Each item's quantity sits in rfqLines keyed by
     BOQ ref; a line only lands on the saved RFQ when its quantity is above
     zero, and save always needs the RFQ number (client spec 4.1). */
  const [rfqForm, setRfqForm] = useState<RecordRow | 'new' | null>(null);
  const [rfqItem, setRfqItem] = useState('');
  const [rfqPrRef, setRfqPrRef] = useState('');
  const [rfqBoqRef, setRfqBoqRef] = useState('');
  const [rfqDueDate, setRfqDueDate] = useState('');
  const [rfqVendorsInvited, setRfqVendorsInvited] = useState('0');
  const [rfqRemarks, setRfqRemarks] = useState('');
  const [rfqStatus, setRfqStatus] = useState('Not yet issued');
  const [rfqLines, setRfqLines] = useState<Record<string, string>>({});
  const [rfqErr, setRfqErr] = useState('');
  const [rfqBusy, setRfqBusy] = useState(false);
  /* The desk's New RFQ dialog head fields: date, delivery site, subject and
     the terms printed on the RFQ. */
  const [rfqDate, setRfqDate] = useState('');
  const [rfqDeliverySite, setRfqDeliverySite] = useState('');
  const [rfqSubject, setRfqSubject] = useState('');
  const [rfqTerms, setRfqTerms] = useState('');
  /* The RFQ's invited suppliers and their quote terms — the columns the
     Comparative statement tab builds its grids from. */
  const [rfqSupList, setRfqSupList] = useState<RfqSupplierRow[]>([]);
  const [rfqTermRows, setRfqTermRows] = useState<Record<string, RfqTermRow>>({});

  /* lifted Quote form state */
  const [quoteForm, setQuoteForm] = useState<RecordRow | 'new' | null>(null);
  const [qRfqRef, setQRfqRef] = useState('');
  const [qBoqRef, setQBoqRef] = useState('');
  const [qBoqDesc, setQBoqDesc] = useState('');
  const [qBoqUnit, setQBoqUnit] = useState('');
  const [qBoqQty, setQBoqQty] = useState('0');
  const [qVendor, setQVendor] = useState('');
  const [qQuoteDate, setQQuoteDate] = useState('');
  const [qValidThrough, setQValidThrough] = useState('');
  const [qUnitRate, setQUnitRate] = useState('');
  const [qQtyOffered, setQQtyOffered] = useState('0');
  const [qTotalAmount, setQTotalAmount] = useState('');
  const [qDeliveryDays, setQDeliveryDays] = useState('');
  const [qPaymentTerms, setQPaymentTerms] = useState('');
  const [qRemarks, setQRemarks] = useState('');
  const [qStatus, setQStatus] = useState('Received');
  const [qRank, setQRank] = useState('');
  const [quoteBusy, setQuoteBusy] = useState(false);

  /* PO tab state */
  const [pos, setPos] = useState<RecordRow[]>([]);
  const [poLoading, setPoLoading] = useState(true);
  const [poError, setPoError] = useState<string | null>(null);

  /* 3.1/4: the "Create PO to L1" draft on the Purchase order tab — pick an
     RFQ, and the PO draft opens pre-filled from it and its L1 quotation. */
  const [poType, setPoType] = useState<RecordType | null>(null);
  const [l1RfqSel, setL1RfqSel] = useState('');
  const [l1Busy, setL1Busy] = useState(false);
  const [poDraft, setPoDraft] = useState<L1PoDraft | null>(null);
  /* 4.1: the company GSTIN, entered under Company and project in the Print
     and export tab and printed on every PO. */
  const [companyGstin, setCompanyGstin] = useState('');
  const [companyGstinBusy, setCompanyGstinBusy] = useState(false);
  /* 5.2/5.3(e): the saved default terms (company_profile.defaultTerms) —
     every new PO draft starts from them; the nine standard terms otherwise. */
  const [defaultTerms, setDefaultTerms] = useState('');
  const [defaultTermsBusy, setDefaultTermsBusy] = useState(false);
  /* 3.2 delivery-site fallback (project names) + the vendor master the draft
     lifts its GSTIN and registered address from. */
  const [projectSites, setProjectSites] = useState<string[]>([]);
  const [vendors, setVendors] = useState<RecordRow[]>([]);

  /**
   * Reloads both registers and reports whether the indent list itself read.
   *
   * The two registers load independently: a failure on the BOQ list must not
   * blank the indents (and vice versa), because a single broken read used to
   * make the whole desk read "0 raised" with an empty table — the exact screen
   * behind Objection 5. `ok` now means "the indents list was read": `false`
   * is a read failure, not an empty list, and the caller must not confuse the
   * two when judging a save.
   */
  const load = useCallback(async (): Promise<{ items: RecordRow[]; ok: boolean }> => {
    setLoading(true);
    setError(null);
    const failed: string[] = [];
    try {
      const [t, b] = await Promise.all([
        records.type(BOQ_KEY),
        records.list(BOQ_KEY, { limit: 500 }),
      ]);
      setBoqType(t);
      setBoq(b.items);
    } catch (err) {
      failed.push(`BOQ list: ${err instanceof Error ? err.message : 'could not load'}`);
    }
    let pItems: RecordRow[] = [];
    let indOk = false;
    try {
      const p = await records.list(IND_KEY, { limit: 500 });
      pItems = p.items;
      setIndents(pItems);
      indOk = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'could not load';
      // A 404 names the missing register: a backend that has not run the
      // catalogue sync since boq_indents was added cannot list or create it.
      failed.push(
        `Indents list: ${msg} (if the register is missing, restart the backend so the catalogue sync seeds it)`,
      );
    }
    if (failed.length > 0) setError(failed.join(' · '));
    setLoading(false);
    return { items: indOk ? pItems : [], ok: indOk };
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /* RFQ register + quotes, reloadable after a save so the working view
     shows the row the form just wrote. */
  const reloadRfqs = useCallback(async (): Promise<void> => {
    setRfqLoading(true);
    setRfqError(null);
    const failed: string[] = [];
    try {
      const r = await records.list('rfq_registers', { limit: 500 });
      setRfqs(r.items);
    } catch (err) {
      failed.push(`RFQ: ${err instanceof Error ? err.message : 'could not load'}`);
    }
    try {
      const q = await records.list('rfq_quotes', { limit: 500 });
      setQuotes(q.items);
    } catch (err) {
      failed.push(`Quotes: ${err instanceof Error ? err.message : 'could not load'}`);
    }
    // Load vendor master records so the vendor dropdown is fully dynamic.
    try {
      const allTypes = await records.types();
      const vendorKey = allTypes.find((t) => /vendor/i.test(t.key || t.label || t.description || ''));
      if (vendorKey) {
        const v = await records.list(vendorKey.key, { limit: 500 });
        setVendorMasters(v.items);
        // Debug: log what the vendor register looks like.
        if (typeof console !== 'undefined') {
          console.log('[vendors] register key:', vendorKey.key, 'label:', vendorKey.label, 'fields:', vendorKey.fields?.map((f: any) => f.key).join(', '));
          console.log('[vendors] sample row:', JSON.stringify(v.items[0]?.data).slice(0, 500));
        }
      }
    } catch { /* vendor master is optional — leave dropdown empty */ }
    if (failed.length > 0) setRfqError(failed.join(' · '));
    setRfqLoading(false);
  }, []);

  /* RFQ + comparative tabs load independently so a missing register does not
     blank the desk; the comparative statement is built from the RFQ and quote
     registers. The po tab joins in 3.1: "Create PO to L1" picks an RFQ, so
     the RFQ and quote registers are read there too. */
  useEffect(() => {
    if (tab === 'rfq' || tab === 'cmp' || tab === 'po') void reloadRfqs();
  }, [tab, reloadRfqs]);

  /* PO tab loads independently. */
  const reloadPos = useCallback(async (): Promise<void> => {
    setPoLoading(true);
    setPoError(null);
    try {
      const r = await records.list('purchase_orders', { limit: 500 });
      setPos(r.items);
    } catch (err) {
      setPoError(err instanceof Error ? err.message : 'could not load');
    }
    setPoLoading(false);
  }, []);

  useEffect(() => {
    if (tab === 'po') void reloadPos();
  }, [tab, reloadPos]);

  /* 4.1: the L1-draft metadata and the company GSTIN load once on mount,
     so the Print and export tab's Company and project entry is prefilled. */
  useEffect(() => {
    void loadPoMeta();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * After a write: reload, then say what actually happened.
   *
   * The list is the only truth. When the written reference comes back, the
   * save is confirmed and the dialog closes. When it does not, the row either
   * did not persist or the list is hiding it behind a scope/cap — both are
   * named with the reference and the list size, so the operator never has to
   * guess which. Objection 5 was exactly this guess being made for them.
   */
  async function confirmSaved(ref: string): Promise<void> {
    const fresh = await load();
    setDlg(null);
    if (!fresh.ok) {
      // The write returned a reference; the read failed. Saying "failed"
      // would send the operator to retype a document that already exists.
      toast(`${ref || 'Indent'} was saved, but the list could not reload. Refresh the page.`, 'warn', 12000);
      return;
    }
    if (ref === '' || fresh.items.some((r) => r.ref === ref)) {
      toast(`${ref || 'Indent'} saved.`, 'ok', 6000);
      return;
    }
    // Persisted, but this list does not carry it: the row belongs to a project
    // the list is not filtered to, or the register is past its 500-row cap.
    toast(
      `${ref} was saved but is not in this list (${fresh.items.length} shown). It may sit under another project — filter Indents / PR to that project to see it.`,
      'warn',
      12000,
    );
  }

  // --- derived: per-BOQ-ref indented qty and the desk's headline values ----
  const indented = useMemo(() => {
    const byRef = new Map<string, number>();
    for (const p of indents) {
      if (!counts(p)) continue;
      for (const l of linesOf(p)) byRef.set(l.boqRef, (byRef.get(l.boqRef) ?? 0) + l.qty);
    }
    return byRef;
  }, [indents]);

  // BOQ amounts are stored in ₹L; the desk speaks whole rupees. The sum uses
  // the same per-line rule as every column (lineAmount), so a line priced by
  // qty × rate counts at its money even when no amount was typed — and the
  // BOQ value, the BOQ tab's Total and the Indented/Balance KPIs can never
  // disagree about what a line is worth.
  const boqValue = useMemo(() => boq.reduce((s, r) => s + lineAmount(r), 0), [boq]);
  // A BOQ row without an explicit rate falls back to its own amount ÷ qty.
  // Amount-only imports carry the whole line's ₹ value in `amount` (₹L) and
  // leave `rate` empty; derived indent values would otherwise read 0 for
  // every line even though the BOQ value is fully populated. Objection 4:
  // the whole desk prices through this one shared rule. A lump-sum line
  // (amount, no qty) prices at its whole amount for its single unit, so an
  // indent against the client's five amount-only rows carries real money.
  const rowRate = useCallback((r: RecordRow) => lineRate(r), []);
  const rateOfRef = useCallback(
    (ref: string) => {
      const r = boq.find((b) => b.ref === ref);
      return r ? rowRate(r) : 0;
    },
    [boq, rowRate],
  );
  const indentValue = useCallback(
    (p: RecordRow) => linesOf(p).reduce((s, l) => s + l.qty * rateOfRef(l.boqRef), 0),
    [rateOfRef],
  );
  const indentedValue = useMemo(
    () => indents.reduce((s, p) => (counts(p) ? s + indentValue(p) : s), 0),
    [indents, indentValue],
  );
  const awaiting = useMemo(
    () => indents.filter((p) => {
      const s = String(p.data.status ?? '');
      return s === 'Draft' || s === 'Submitted';
    }).length,
    [indents],
  );

  /** PR-<year>-<n>: one past the largest existing suffix. */
  const suggestPrNo = useMemo(() => {
    const y = new Date().getFullYear();
    let mx = 0;
    for (const p of indents) {
      const m = /(\d+)$/.exec(String(p.data.prNo ?? ''));
      if (m) mx = Math.max(mx, Number(m[1]));
    }
    return `PR-${y}-${String(mx + 1).padStart(3, '0')}`;
  }, [indents]);

  // --- mutations -------------------------------------------------------------
  async function removeBoq(r: RecordRow): Promise<void> {
    // A BOQ line in use by a live indent cannot be deleted — the balance math
    // would float. Reject it with a reason instead of orphaning indent lines.
    if ((indented.get(r.ref) ?? 0) > 0) {
      toast('This item is used in an indent. Remove it there first.', 'warn');
      return;
    }
    if (!window.confirm(`Delete ${r.ref}? This cannot be undone.`)) return;
    try {
      await records.remove(BOQ_KEY, r.id);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Delete failed', 'warn');
    }
  }

  async function removeIndent(r: RecordRow): Promise<void> {
    if (!window.confirm(`Delete ${r.ref}? This cannot be undone.`)) return;
    try {
      await records.remove(IND_KEY, r.id);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Delete failed', 'warn');
    }
  }

  /** The desk's Import-Excel companion: a template whose headings are exactly
   *  what the importer matches (field label or key, lowercased). */
  function downloadBoqTemplate(): void {
    downloadCsv('BOQ-template.csv', [
      ['Description', 'Unit', 'quantity', 'rate'],
      ['Excavation in ordinary soil', 'Cum', 120, 185],
      ['PCC 1:4:8 below foundation', 'Cum', 18, 5200],
    ]);
  }

  /** The desk's sample data: the 24-line sample BOQ, then — only when the
   *  desk is empty — five indents and five RFQs that use it. Re-loading
   *  after data exists only tops up missing BOQ lines, so a click never
   *  doubles what is already there. */
  async function loadSampleData(): Promise<void> {
    if (boq.length > 0 || indents.length > 0 || rfqs.length > 0) {
      if (!window.confirm('Load the sample BOQ? Missing sample lines are added; existing items stay. Indents and RFQs are added only while the desk is empty.')) return;
    }
    try {
      const existing = new Set(boq.map((b) => String(b.data.description ?? '').trim().toLowerCase()));
      const rows = SAMPLE_BOQ
        .filter(([desc]) => !existing.has(desc.trim().toLowerCase()))
        .map(([description, u, quantity, rate]) => ({
          description,
          unit: UNIT_MAP[u] ?? u,
          quantity,
          rate,
          status: 'Approved',
        }));
      let refs: string[] = [];
      if (rows.length > 0) {
        refs = (await records.createBulk(BOQ_KEY, { rows })).refs;
      }
      // Indent + RFQ samples only make sense on a fully empty desk.
      if (indents.length === 0 && rfqs.length === 0 && refs.length === SAMPLE_BOQ.length) {
        const y = String(new Date().getFullYear());
        // Each sample indent/RFQ covers a quarter of the sample BOQ: 4 lines,
        // 40 % of each line's quantity, rounded to at least 1.
        const indLines = (i: number): { boqRef: string; qty: number }[] =>
          SAMPLE_BOQ.slice(i * 4, i * 4 + 4)
            .map((row, k) => ({ boqRef: refs[i * 4 + k] ?? '', qty: Math.max(1, Math.round(row[2] * 0.4)) }));
        await Promise.all(
          SAMPLE_RAISED_BY.map((by, i) =>
            records.create(IND_KEY, {
              data: {
                prNo: `PR-${y}-${String(i + 1).padStart(3, '0')}`,
                date: todayIso(),
                raisedBy: by,
                deliverySite: SAMPLE_SITES[i],
                lines: indLines(i),
                status: 'Draft',
              },
            }),
          ),
        );
        await Promise.all(
          SAMPLE_RAISED_BY.map((_, i) =>
            records.create('rfq_registers', {
              data: {
                item: `RF-${y}-${String(i + 1).padStart(3, '0')}`,
                rfqDate: todayDmy(),
                dueDate: addDaysIso(todayIso(), 7),
                deliverySite: SAMPLE_SITES[i],
                subject: 'Quotation for BOQ materials',
                rfqTerms: RFQ_DEFAULT_TERMS,
                status: 'Not yet issued',
                lines: indLines(i),
              },
            }),
          ),
        );
      }
      await load();
      void reloadRfqs();
      toast('Sample data loaded.', 'ok', 6000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not load sample data', 'warn');
    }
  }

  /** The desk's Clear-all: every BOQ item, indent, RFQ and quote in the
   *  desk's four registers. Callers arm the button first.
   *
   *  6.3: an RFQ that has a PO cannot be deleted until the PO is deleted —
   *  a live PO still standing on an RFQ blocks the whole clear, named so
   *  the operator knows which order to cancel or delete first. */
  async function clearAllData(): Promise<void> {
    try {
      const [b, i, r, q, poPage] = await Promise.all([
        records.list(BOQ_KEY, { limit: 1000 }),
        records.list(IND_KEY, { limit: 1000 }),
        records.list('rfq_registers', { limit: 1000 }),
        records.list('rfq_quotes', { limit: 1000 }),
        records.list('purchase_orders', { limit: 1000 }),
      ]);
      // 6.3: the live POs (anything not Cancelled or Closed) hold their RFQs.
      const livePos = poPage.items.filter((p) => !['Cancelled', 'Closed'].includes(String(p.data.status ?? '')));
      if (livePos.length > 0) {
        const holdRefs = [...new Set(livePos.map((p) => String(p.data.poNo ?? p.ref)))];
        toast(`Cannot clear — ${livePos.length} live PO${livePos.length === 1 ? '' : 's'} still stand${livePos.length === 1 ? 's' : ''} on the RFQs (${holdRefs.slice(0, 3).join(', ')}${holdRefs.length > 3 ? '…' : ''}). Cancel or delete them first.`, 'warn', 14000);
        return;
      }
      await Promise.all([
        ...q.items.map((x) => records.remove('rfq_quotes', x.id)),
        ...r.items.map((x) => records.remove('rfq_registers', x.id)),
        ...i.items.map((x) => records.remove(IND_KEY, x.id)),
        ...b.items.map((x) => records.remove(BOQ_KEY, x.id)),
      ]);
      await load();
      void reloadRfqs();
      toast('All BOQ, indent, RFQ and quote data cleared.', 'ok', 8000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not clear the data', 'warn');
    }
  }

  /**
   * The one shared RFQ form, from its three start paths (client spec 4.1):
   *  - new: blank lines, nothing prefilled ("New RFQ" on the RFQ tab).
   *  - boq: every BOQ line that still has balance quantity is prefilled at
   *    that balance — the operator clears or changes any line.
   *  - indent: that indent's items and quantities are copied, and the
   *    indent's PR no is recorded as the source.
   * In every case the same dialog opens: a filter box plus a quantity
   * column for each BOQ item.
   */
  function openRfqFrom(kind: 'new' | 'boq' | 'indent', source?: RecordRow): void {
    setRfqPrRef('');
    setRfqBoqRef('');
    // Desk defaults: today's date (dd-mm-yyyy text) and a seven-day window.
    setRfqDueDate(addDaysIso(todayIso(), 7));
    setRfqDate(todayDmy());
    setRfqDeliverySite('');
    setRfqSubject('');
    setRfqTerms(RFQ_DEFAULT_TERMS);
    setRfqVendorsInvited('0');
    setRfqRemarks('');
    setRfqStatus('Not yet issued');
    setRfqErr('');
    setRfqLines({});
    setRfqSupList([]);
    setRfqTermRows({});
    if (kind === 'boq') {
      // Prefill at the live balance: units already indented come off it.
      // A lump-sum line still holding its one unit prefills at 1.
      const init: Record<string, string> = {};
      for (const b of boq) {
        const units = lineUnits(b);
        if (units <= 0) continue;
        const bal = units - (indented.get(b.ref) ?? 0);
        if (bal <= 0) continue;
        init[b.ref] = String(bal);
      }
      setRfqLines(init);
      setRfqSubject('Quotation for BOQ materials');
      // Leave the RFQ number blank: it is the operator's to type. Prefill
      // only the quantities (client spec 4.1).
    } else if (kind === 'indent' && source) {
      // Copy the indent's lines verbatim; its PR no is the source record.
      const init: Record<string, string> = {};
      for (const l of linesOf(source)) init[l.boqRef] = String(l.qty);
      setRfqLines(init);
      const prNo = String(source.data.prNo ?? source.ref);
      setRfqPrRef(prNo);
      setRfqSubject(`Quotation for materials against ${prNo}`);
      setRfqDeliverySite(String(source.data.deliverySite ?? ''));
      setRfqRemarks(`RFQ raised from indent ${prNo}.`);
      setRfqItem('');
    } else {
      setRfqItem('');
    }
    setRfqForm('new');
    setTab('rfq');
  }

  /** A status change is a partial merge: send the one field, keep the lines. */
  async function setStatus(row: RecordRow, status: string): Promise<void> {
    try {
      await records.update(IND_KEY, row.id, { data: { status } });
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Status update failed', 'warn');
    }
  }

  /* PO helpers: placed here so the render and RfqTab share them. */
  async function createPoFromAward(q: RecordRow): Promise<void> {
    const vendor = String(q.data.vendor ?? '').trim();
    const item = String(q.data.boqItemDesc ?? q.data.boqRef ?? '').trim();
    const rfqRef = String(q.data.rfqRef ?? '').trim();
    if (!vendor || !item) {
      toast('Vendor and item are required to create a PO.', 'warn');
      return;
    }
    const qty = Number(q.data.quantity ?? 0);
    const rate = Number(q.data.unitRate ?? 0);
    const valueInL = qty > 0 && rate > 0 ? Math.round(((qty * rate) / 100_000) * 100) / 100 : 0;
    const rfqRow = rfqs.find((r) => r.ref === rfqRef);
    const dueDate = String(rfqRow?.data.dueDate ?? '');
    try {
        const po = await records.create('purchase_orders', {
          data: {
            vendor,
            item,
            qty,
            serviceLine: 'EPC',
            discipline: 'Process',
            value: valueInL,
            paymentTerms: String(q.data.paymentTerms ?? ''),
            gstPct: 0,
            freight: 0,
            deliveryDate: dueDate ? addDaysIso(dueDate, Number(q.data.deliveryDays ?? 0)) : '',
            promised: dueDate ? addDaysIso(dueDate, Number(q.data.deliveryDays ?? 0)) : '',
            status: 'Draft',
            prRef: String(q.data.rfqRef ?? ''),
            rfqRef,
            deliverySite: String(rfqRow?.data.deliverySite ?? ''),
            // 5.2: start from the nine standard terms, not a stray RFQ text.
            terms: standardPoTermsText(),
          },
        });
        await records.update('rfq_quotes', q.id, { data: { status: 'Accepted' } });
        if (rfqRow) await records.update('rfq_registers', rfqRow.id, { data: { status: 'PO placed' } });
        void reloadRfqs();
        void reloadPos();
        toast(`PO ${po.ref} created for ${vendor}.`, 'ok', 8000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not create PO', 'warn');
    }
  }

  function createPoManual(): void {
    const vendor = prompt('Vendor:');
    if (!vendor?.trim()) return;
    const item = prompt('Item / description:');
    if (!item?.trim()) return;
    // PO value is a money field — the Execution lens does not surface it.
    const valStr = money ? prompt('PO value (₹L):') : undefined;
    const value = valStr ? Number(valStr) : 0;
    records
      .create('purchase_orders', {
        data: { vendor: vendor.trim(), item: item.trim(), serviceLine: 'EPC', discipline: 'Process', value, status: 'Draft' },
      })
      .then((po) => {
        void reloadPos();
        toast(`PO ${po.ref} created.`, 'ok');
      })
      .catch(() => toast('Could not create PO.', 'warn'));
  }

  /* 3.1/3.2 — "Create PO to L1": the metadata the draft pulls from.
     Returns the fresh values (projectSites, vendors, companyGstin) so the
     caller builds the draft from what was just read, not the last render's
     state. */
  async function loadPoMeta(): Promise<{ projectSites: string[]; vendors: RecordRow[]; companyGstin: string; defaultTerms: string }> {
    let sites: string[] = [];
    let vRows: RecordRow[] = [];
    let gstin = '';
    let terms = '';
    try { setPoType(await records.type('purchase_orders')); } catch { setPoType(null); }
    try {
      const stages = await projects.list({ kind: 'stage' });
      const names = new Set<string>();
      for (const p of stages) if (String(p.name ?? '').trim()) names.add(String(p.name).trim());
      sites = [...names];
    } catch { sites = []; }
    try { vRows = (await records.list('vendor_master', { limit: 500 })).items; } catch { vRows = []; }
    /* 4.1: the company GSTIN and 5.2: the default terms — both read off the
       one company_profile row. */
    try {
      const cp = (await records.list('company_profile', { limit: 1 })).items;
      gstin = String(cp[0]?.data.gstNo ?? '').trim();
      terms = String(cp[0]?.data.defaultTerms ?? '').trim();
    } catch { /* the row may not exist yet */ }
    setProjectSites(sites);
    setVendors(vRows);
    setCompanyGstin(gstin);
    setDefaultTerms(terms);
    return { projectSites: sites, vendors: vRows, companyGstin: gstin, defaultTerms: terms };
  }

  async function createPoFromL1(): Promise<void> {
    const sel = String(l1RfqSel || '').trim();
    const rfq = rfqs.find((r) => r.id === sel);
    if (!rfq) {
      toast('Pick an RFQ first, then Create PO to L1.', 'warn');
      return;
    }
    setL1Busy(true);
    try {
      // The L1 ranking lives on the comparative statement: only a cleared
      // statement's qualified suppliers are compared. Load the row here —
      // a view built without it has no ranked suppliers at all.
      let cstRow: RecordRow | undefined;
      try {
        const csts = (await records.list('comparative_statements', { limit: 500 })).items;
        cstRow = csts.find((c) => String(c.data.rfqRef ?? '') === rfq.ref);
      } catch { /* no statement register yet */ }
      const rfqQuotes = quotes.filter((q) => String(q.data.rfqRef ?? '') === rfq.ref);
      const boqRefMap = new Map(boq.map((b) => [b.ref, b]));
      const view = viewOf(rfq, rfqQuotes, cstRow);
      if (!isCleared(view.cst)) {
        toast('Clear the technical evaluation before pulling the L1 PO draft.', 'warn', 8000);
        return;
      }
      const stats = commStats(view, boqRefMap);
      const meta = await loadPoMeta();
      const draft = buildL1PoDraft({ rfq, view, stats, boqByRef: boqRefMap, projectSites: meta.projectSites, pos, vendors: meta.vendors, defaultTerms: meta.defaultTerms });
      if (!draft) {
        toast('No L1 supplier — no vendor has quoted every item on this RFQ.', 'warn', 8000);
        return;
      }
      setPoDraft(draft);
    } finally {
      setL1Busy(false);
    }
  }

  /** RecordForm hands back { data }; the draft is written to a PO row. */
  async function savePoDraftL1(body: Record<string, unknown>): Promise<void> {
    const data = (body.data ?? {}) as Record<string, unknown>;
    try {
      await records.create('purchase_orders', { data });
      setPoDraft(null);
      await reloadPos();
      toast(`PO ${String(data.poNo ?? 'draft')} drafted from ${poDraft?.sourceRfq ?? 'the RFQ'} — vendor and rates inherited from the L1 quote.`, 'ok', 10000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not create the PO draft', 'warn', 10000);
    }
  }

  /* 4.1/4.3 — the PO print: company GSTIN on the letterhead, item table
     with the locked L1 rates, on-screen totals and the total in words. */
  function printPoL1(po: RecordRow): void {
    const d = po.data;
    const rows = Array.isArray(d.lines) ? d.lines : [];
    const basic = rows.reduce((s: number, r: Record<string, unknown>) => s + (Number(r.qty) || 0) * (Number(r.rate) || 0), 0);
    const gstPct = Number(d.gstPct) || 0;
    const gstAmt = (basic * gstPct) / 100;
    const freight = Number(d.freight) || 0;
    const total = basic + gstAmt + freight;
    // 6.2: the printed copy of a cancelled order carries the CANCELLED mark.
    const cancelled = String(d.status ?? '') === 'Cancelled';
    openPrintReport({
      title: 'Purchase Order',
      sub: cancelled ? `${String(d.poNo ?? po.ref)} — CANCELLED` : String(d.poNo ?? po.ref),
      meta: [
        `Vendor: ${String(d.vendor ?? '')}`,
        `Vendor GSTIN: ${String(d.vendorGstin ?? '') || '—'}`,
        `Delivery: ${String(d.deliverySite ?? '') || '—'}`,
      ],
      tables: [
        {
          title: 'Items',
          head: ['Sl', 'BOQ item', 'Description', 'Qty', 'Rate (₹)', 'Amount (₹)'],
          aligns: ['left', 'left', 'left', 'right', 'right', 'right'],
          rows: rows.map((r, i) => {
            const amt = Math.round((Number(r.qty) || 0) * (Number(r.rate) || 0) * 100) / 100;
            return [String(i + 1), String(r.boqRef ?? ''), String(r.desc ?? ''), String(r.qty ?? ''), String(r.rate ?? ''), inr(amt)];
          }),
        },
      ],
      notes: [
        `Basic ${inr(basic)}  ·  GST ${gstPct}% ${inr(gstAmt)}  ·  Freight ${inr(freight)}  ·  Total ${inr(total)}`,
        `Total in words: ${rupeesInWords(total)}`,
        `Payment terms: ${String(d.paymentTerms ?? '') || '—'}  ·  Delivery date: ${fmtDay(d.deliveryDate)}`,
        `Remarks: ${String(d.remarks ?? '') || '—'}`,
        // 5.1: the terms are ours, printed on the order as numbered clauses.
        // Each PO keeps its own copy, so this is exactly this order's list.
        ...clausesFromTerms(String(d.terms ?? '')).map((c, i) => `Terms — ${i + 1}. ${c}`),
      ].join('\n'),
      signatures: [`Issued by: ${String(d.issuedBy ?? '')}`, 'Authorised signatory'],
      companyGstin,
    });
  }

  /* 4.1: write (or update) the single company_profile row. The GSTIN prints
     on every PO, so there is exactly one row. */
  async function saveCompanyGstin(gstin: string): Promise<void> {
    setCompanyGstinBusy(true);
    try {
      const existing = (await records.list('company_profile', { limit: 1 })).items;
      // One row per company: update the existing row in place, keep whatever
      // company name it already carries.
      const data = {
        company: existing.length ? String(existing[0].data.company ?? 'KEC Agritech') : 'KEC Agritech',
        gstNo: gstin,
      };
      if (existing.length) await records.update('company_profile', existing[0].id, { data });
      else await records.create('company_profile', { data });
      setCompanyGstin(gstin);
      toast('Company GSTIN saved — it now prints on every PO.', 'ok', 6000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save the company GSTIN.', 'warn', 8000);
    } finally {
      setCompanyGstinBusy(false);
    }
  }

  /* 5.3(e): "Save these as default terms" — the clause list typed in a PO
     draft becomes the starting list for every new PO. A $set patch on the
     same company_profile row: it touches defaultTerms only, the GSTIN is
     kept. Issued orders are untouched — each keeps its own copy. */
  async function saveDefaultTerms(terms: string): Promise<void> {
    setDefaultTermsBusy(true);
    try {
      const existing = (await records.list('company_profile', { limit: 1 })).items;
      const id = existing.length ? existing[0].id : null;
      if (id) await records.update('company_profile', id, { data: { defaultTerms: terms } });
      else await records.create('company_profile', { data: { company: 'KEC Agritech', defaultTerms: terms } });
      setDefaultTerms(terms);
      toast('Default terms saved — every new PO starts from this list.', 'ok', 6000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save the default terms.', 'warn', 8000);
    } finally {
      setDefaultTermsBusy(false);
    }
  }

  /* Spec 6 — issue, cancellation and correction.
   *
   *   6.1  Issue is accepted only when the vendor is still Qualified and
   *        L1, at least one item has a quantity, and the delivery date and
   *        the issuer's name are filled.
   *   6.2  On issue the status changes to Issued, the date is recorded, the
   *        entries lock, the items are marked as awarded to the vendor, and
   *        the RFQ shows Awarded.
   *
   * The row actions (the PoTab's action column):
   *   Cancel PO      issued orders. Printed copy then carries a CANCELLED mark.
   *   Revert to draft issued orders that need correction.
   *   Reopen as draft cancelled orders, if no other live PO exists on the same RFQ.
   *   Delete         Drafts only.
   */

  /** The award lines for one RFQ, live from the award_lines register. */
  async function awardsOfRfq(rfqRef: string): Promise<RecordRow[]> {
    try {
      const page = await records.list(AWD_KEY, { limit: 500 });
      return page.items.filter((a) => String(a.data.rfqRef ?? '') === rfqRef);
    } catch {
      return [];
    }
  }

  /** 6.2: mark the RFQ's items as awarded to the vendor (or un-mark on
   *  cancel/revert). The RFQ shows Awarded while an order stands. */
  async function markAwards(rfqRef: string, vendor: string, on: boolean): Promise<void> {
    const awards = await awardsOfRfq(rfqRef);
    for (const a of awards) {
      try {
        await records.update(AWD_KEY, a.id, {
          data: on
            ? { status: 'Awarded', vendor }
            : { status: 'Cancelled' },
        });
      } catch { /* one line failing must not stop the rest */ }
    }
    const rfqRow = rfqs.find((x) => x.ref === rfqRef);
    if (rfqRow) {
      try {
        // On: the RFQ shows Awarded. Off: back to the post-evaluation state
        // an issued order used to land in.
        await records.update('rfq_registers', rfqRow.id, {
          data: { status: on ? 'Awarded' : 'PO placed' },
        });
      } catch { /* the PO itself is the source of truth */ }
    }
  }

  /** A live PO on an RFQ: anything that is not Cancelled and not Closed.
   *  `excludeId` drops the order itself — it is still counted live in the
   *  in-memory list the moment it goes Cancelled. */
  function livePoCount(ref: string, excludeId?: string): number {
    return pos.filter(
      (p) =>
        p.id !== excludeId &&
        String(p.data.rfqRef ?? '').trim() === ref &&
        !['Cancelled', 'Closed'].includes(String(p.data.status ?? '')),
    ).length;
  }

  /** 6.1: issue the draft order after checking the preview. */
  async function issuePo(r: RecordRow): Promise<void> {
    const poVendor = String(r.data.vendor ?? '').trim();
    const deliveryDate = String(r.data.deliveryDate ?? '').trim();
    if (!deliveryDate) {
      toast('The delivery date must be filled before the order is issued.', 'warn', 8000);
      return;
    }
    // 6.1: at least one item carries a quantity.
    const lineRows = Array.isArray(r.data.lines) ? r.data.lines : [];
    const qtyOk = Number(r.data.qty) > 0 || lineRows.some((l: Record<string, unknown>) => Number(l.qty) > 0);
    if (!qtyOk) {
      toast('At least one item needs a quantity before the order is issued.', 'warn', 8000);
      return;
    }
    // 2.3/6.1: re-check the vendor is still Qualified and L1 when issuing.
    const rfqRef = String(r.data.rfqRef ?? '').trim();
    if (rfqRef) {
      const rfqRow = rfqs.find((x) => x.ref === rfqRef);
      if (rfqRow) {
        const rfqQuotes = quotes.filter((q) => String(q.data.rfqRef ?? '') === rfqRow.ref);
        const boqRefMap = new Map(boq.map((b) => [b.ref, b]));
        const view = viewOf(rfqRow, rfqQuotes, undefined);
        const stats = commStats(view, boqRefMap);
        const currentL1 = l1Of(stats);
        if (currentL1 && poVendor !== currentL1) {
          toast(`PO cannot be issued — ${poVendor} is no longer L1. Current L1: ${currentL1}.`, 'warn', 12000);
          return;
        }
        if (currentL1 && !eligible(view, currentL1)) {
          toast(`PO cannot be issued — L1 vendor ${currentL1} is no longer Qualified in technical evaluation.`, 'warn', 12000);
          return;
        }
      }
    }
    // 4.4/6.1: the issuer's name is filled.
    const issuedBy = String(r.data.issuedBy ?? '').trim();
    const name = issuedBy || String(window.prompt('Name of the person issuing the order:') ?? '').trim();
    if (!name) {
      toast('The issuer name is required before the order can be issued.', 'warn', 10000);
      return;
    }
    const today = new Date();
    const issuedOn = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    try {
      await records.update('purchase_orders', r.id, {
        data: { status: 'Issued', issuedBy: name, issuedOn },
      });
      // 6.2: the items are marked as awarded to this vendor, the RFQ shows Awarded.
      if (rfqRef) await markAwards(rfqRef, poVendor, true);
      await reloadPos();
      toast(`PO ${String(r.data.poNo ?? r.ref)} issued and locked on ${issuedOn}.`, 'ok', 8000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not issue the PO.', 'warn', 10000);
    }
  }

  /** A plain status move that is not issue/cancel (e.g. In production,
   *  Delivered) — the entries on an issued order are locked, so these are
   *  recorded without re-checking L1. */
  async function setPoStatus(r: RecordRow, status: string): Promise<void> {
    try {
      await records.update('purchase_orders', r.id, { data: { status } });
      await reloadPos();
      toast(`PO ${String(r.data.poNo ?? r.ref)} is now ${status}.`, 'ok', 6000);
    } catch {
      toast('Could not update PO status.', 'warn');
    }
  }

  /** 6.2 action: cancel an issued order. The armed second-click on the row
   *  button is the confirmation; the printed copy then carries the
   *  CANCELLED mark, and the award lines and the RFQ are un-marked when no
   *  other live PO stands on the RFQ. */
  async function cancelPo(r: RecordRow): Promise<void> {
    try {
      await records.update('purchase_orders', r.id, { data: { status: 'Cancelled' } });
      const rfqRef = String(r.data.rfqRef ?? '').trim();
      if (rfqRef && livePoCount(rfqRef, r.id) === 0) await markAwards(rfqRef, '', false);
      await reloadPos();
      toast(`PO ${String(r.data.poNo ?? r.ref)} cancelled.`, 'ok', 6000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not cancel the PO.', 'warn', 8000);
    }
  }

  /** 6.2 action: revert an issued order that needs correction. The armed
   *  second-click on the row button is the confirmation. Back to Draft with
   *  its values intact — the corrections happen, then issue again. */
  async function revertPoToDraft(r: RecordRow): Promise<void> {
    try {
      await records.update('purchase_orders', r.id, { data: { status: 'Draft' } });
      const rfqRef = String(r.data.rfqRef ?? '').trim();
      if (rfqRef && livePoCount(rfqRef, r.id) === 0) await markAwards(rfqRef, '', false);
      await reloadPos();
      toast(`PO ${String(r.data.poNo ?? r.ref)} is a draft again — correct it and issue.`, 'ok', 8000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not revert the PO to draft.', 'warn', 8000);
    }
  }

  /** 6.2 action: reopen a cancelled order as a live draft — only while no
   *  other live PO exists on the same RFQ. (The order itself is already
   *  Cancelled, so it is not in the live count: the gate is "any other".) */
  async function reopenPo(r: RecordRow): Promise<void> {
    const rfqRef = String(r.data.rfqRef ?? '').trim();
    if (rfqRef && livePoCount(rfqRef) > 0) {
      toast('Another live PO already exists on this RFQ — the cancelled order cannot be reopened.', 'warn', 10000);
      return;
    }
    try {
      await records.update('purchase_orders', r.id, { data: { status: 'Draft' } });
      await reloadPos();
      toast(`PO ${String(r.data.poNo ?? r.ref)} reopened as a draft.`, 'ok', 6000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not reopen the PO.', 'warn', 8000);
    }
  }

  /** 6.2 action: delete — Drafts only. The armed second-click on the row
   *  button is the confirmation; the button labels the state ("Delete" →
   *  "Click to delete"). */
  async function removePo(r: RecordRow): Promise<void> {
    const s = String(r.data.status ?? 'Draft');
    if (s !== 'Draft') {
      toast('Only draft orders can be deleted. Cancel it first.', 'warn', 8000);
      return;
    }
    try {
      await records.remove('purchase_orders', r.id);
      await reloadPos();
      toast('PO deleted.', 'ok');
    } catch {
      toast('Could not delete.', 'warn');
    }
  }

  /* CR-6: write the awarded vendor's rate into the BOQ register. */
  async function updateBoqRateFromAward(boqRef: string, unitRate: number): Promise<void> {
    const row = boq.find((b) => b.ref === boqRef);
    if (!row) return;
    try {
      await records.update(BOQ_KEY, row.id, { data: { rate: String(Math.round(unitRate)) } });
      await load();
      toast(`BOQ rate updated to ₹${unitRate.toLocaleString('en-IN')} for ${boqRef}.`, 'ok', 8000);
    } catch {
      toast('Could not update BOQ rate from award.', 'warn', 8000);
    }
  }

  function openPrintFromPr(r: RecordRow): void {
    setPtDoc('pr');
    setPtPr(r.id);
    setTab('pt');
  }

  // --- print and export (the client's "Print and export" tab) ---------------
  function printBoq(): void {
    openPrintReport({
      title: 'Bill of Quantities',
      sub: 'BOQ schedule',
      meta: money ? [`BOQ value: ${inr(boqValue)}`] : [],
      tables: [
        {
          title: 'Bill of Quantities',
          head: ['Sl', 'Item no', 'Description', 'Unit', 'Qty', ...(money ? ['Rate', 'Amount'] : [])],
          aligns: ['left', 'left', 'left', 'left', 'right', ...(money ? ['right' as const, 'right' as const] : [])],
          rows: boq.map((b, i) => {
            const r = rowRate(b);
            const q = Number(b.data.quantity) || 0;
            // A lump-sum line prints as one unit at the whole amount, so the
            // paper reads the same money the screen does.
            const base: string[] = [
              String(i + 1),
              b.ref,
              String(b.data.description ?? ''),
              String(b.data.unit ?? ''),
              q > 0 ? qtyf(q) : isLumpSum(b) ? '1 (lump sum)' : '—',
            ];
            // Money columns (Rate, Amount) are dropped in the Execution lens.
            return money ? [...base, inr(r), inr(lineAmount(b))] : base;
          }),
        },
      ],
      notes: money ? `Total: ${inr(boqValue)}` : '',
      signatures: ['Prepared by', 'Checked by', 'Approved by'],
    });
  }

  function printIndent(prId: string): void {
    const p = indents.find((x) => x.id === prId);
    if (!p) {
      toast('Pick an indent to print.', 'warn');
      return;
    }
    const lines = linesOf(p);
    const total = lines.reduce((s, l) => s + l.qty * rateOfRef(l.boqRef), 0);
    openPrintReport({
      title: 'Purchase Request / Indent',
      sub: p.ref,
      meta: [
        `PR no: ${String(p.data.prNo ?? '')}`,
        `Date: ${fmtDay(p.data.date)}`,
        `Required by: ${fmtDay(p.data.needBy)}`,
        `Priority: ${String(p.data.priority ?? 'Normal')}`,
        `Raised by: ${String(p.data.raisedBy ?? '—')}`,
        `Delivery site: ${String(p.data.deliverySite ?? '—')}`,
      ],
      tables: [
        {
          title: 'Item lines',
          head: ['Sl', 'Item no', 'Description', 'Unit', 'BOQ qty', 'Indent qty', ...(money ? ['Est. amount'] : [])],
          aligns: ['left', 'left', 'left', 'left', 'right', 'right', ...(money ? ['right' as const] : [])],
          rows: lines.map((l, i) => {
            const b = boq.find((x) => x.ref === l.boqRef);
            const q = Number(b?.data.quantity ?? 0);
            const base: string[] = [
              String(i + 1),
              l.boqRef,
              String(b?.data.description ?? l.boqRef),
              String(b?.data.unit ?? ''),
              q > 0 ? qtyf(q) : isLumpSum(b) ? 'lump sum' : '—',
              qtyf(l.qty),
            ];
            return money ? [...base, inr(l.qty * rateOfRef(l.boqRef))] : base;
          }),
        },
      ],
      notes:
        (money ? `Estimated total: ${inr(total)}  ` : '') + (p.data.remarks ? `Remarks: ${String(p.data.remarks)}` : ''),
      signatures: ['Site engineer', 'Project manager', 'Purchase dept.', 'Approved by'],
    });
  }

  function exportCsvBoq(): void {
    // The Execution lens drops the money columns (Rate, Amount) from the sheet.
    const head = ['Item No', 'Description', 'Unit', 'Qty', ...(money ? ['Rate', 'Amount'] : []), 'Indented', 'Balance'];
    const rows = boq.map((b) => {
      // Same basis as the BOQ tab: a lump-sum line carries one unit, so the
      // export's Qty/Balance columns match what the screen shows.
      const q = lineUnits(b);
      const ind = indented.get(b.ref) ?? 0;
      const base: (string | number)[] = [b.ref, String(b.data.description ?? ''), String(b.data.unit ?? ''), q];
      const mid: (string | number)[] = money ? [rowRate(b), inr(lineAmount(b))] : [];
      return [...base, ...mid, ind, q - ind];
    });
    downloadCsv('BOQ.csv', [head, ...rows]);
  }

  function exportCsvIndent(prId: string): void {
    const p = indents.find((x) => x.id === prId);
    if (!p) {
      toast('Pick an indent first.', 'warn');
      return;
    }
    const lines = linesOf(p);
    const meta: (string | number)[][] = [
      ['PR no', String(p.data.prNo ?? p.ref)],
      ['Date', fmtDay(p.data.date)],
      ['Required by', fmtDay(p.data.needBy)],
      ['Raised by', String(p.data.raisedBy ?? '')],
      ['Priority', String(p.data.priority ?? '')],
      ['Status', String(p.data.status ?? '')],
      [],
      ['Item No', 'Description', 'Unit', 'BOQ Qty', 'Indent Qty', ...(money ? ['Rate', 'Est. Amount'] : [])],
    ];
    const rows = lines.map((l) => {
      const b = boq.find((x) => x.ref === l.boqRef);
      const q = Number(b?.data.quantity ?? 0);
      const base: (string | number)[] = [
        l.boqRef,
        String(b?.data.description ?? l.boqRef),
        String(b?.data.unit ?? ''),
        // A lump-sum line has no BOQ qty; the indent is one line at the whole
        // amount, so the sheet says so instead of printing 0.
        q > 0 ? q : isLumpSum(b) ? 'lump sum' : 0,
        l.qty,
      ];
      // Money columns (Rate, Est. Amount) are dropped in the Execution lens.
      return money ? [...base, rateOfRef(l.boqRef), inr(l.qty * rateOfRef(l.boqRef))] : base;
    });
    downloadCsv(`${String(p.data.prNo ?? p.ref).replace(/[^a-zA-Z0-9-_]+/g, '-')}.csv`, [...meta, ...rows]);
  }

  // --- render -----------------------------------------------------------------
  // The desk's two lenses ride on one flag: the Execution view masks every
  // money surface (rates, amounts, values, totals) so execution staff never
  // see money; the Commercial view shows the full desk. The flag is the
  // context value, so the shared dialogs (indent / RFQ form) mask in step.
  return (
    <MoneyCtx.Provider value={money}>
      {/* Follows the sidebar's ?lens= onto this one route: the Execution
          group row (?lens=execution) and the Commercial row (plain path) both
          land here, and a query-only nav doesn't remount the page, so the
          lens is re-derived from the URL. Suspense-wrapped: useSearchParams
          is not safe during static pre-render. */}
      <Suspense fallback={null}>
        <LensSync setMode={setMode} setTab={setTab} />
      </Suspense>
      <PageHead
        title="BOQ Indent Desk"
        description="Bill of quantities, purchase requests and indents. Quantities are checked against the BOQ balance, so you cannot indent more than was bid."
      />

      {/* Row 1 — the Execution / Commercial lens. One desk, two lenses:
          Execution is the working view (everything except money); Commercial
          keeps the rates, values and totals execution staff must not see. */}
      <div className="flex items-center gap-2" style={{ borderBottom: '1px solid var(--line)', paddingBottom: 8 }}>
        <div
          role="group"
          aria-label="Desk view"
          className="flex shrink-0 items-center rounded-md"
          style={{ border: '1px solid var(--line)', background: 'var(--panel)', overflow: 'hidden' }}
        >
          {([['execution', 'Execution'], ['commercial', 'Commercial']] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => switchMode(k)}
              aria-pressed={mode === k}
              className="px-3 py-1.5 text-[12px] font-semibold"
              style={{
                border: 'none',
                cursor: 'pointer',
                background: mode === k ? 'var(--accent)' : 'transparent',
                color: mode === k ? '#fff' : 'var(--muted)',
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
          {mode === 'execution' ? 'Amounts are not visible in this view' : 'Amounts visible'}
        </span>
      </div>

      {/* Row 2 — the desk's views, under the lens. */}
      <div className="mb-4 flex flex-wrap items-center gap-2 overflow-x-auto" style={{ borderBottom: '1px solid var(--line)' }}>
        {(
          [
            ['ov', 'Overview'],
            ['boq', 'BOQ'],
            ['pr', 'Indents / PR'],
            ['rfq', 'RFQ'],
            ['po', 'PO'],
            ['cmp', 'Comparative statement'],
            ['pt', 'Print and export'],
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

      {/*
        A failed desk load (a red Notice, not a blank spinner) is the
        difference between "no documents are saved" and "the list could not be
        read". Objection 5 read as lost documents because a failed indents
        list left the screen looking identical to a healthy empty one.
        The error is now visible on every tab.
      */}
      {error ? <Notice>{error}</Notice> : null}
      {loading ? (
        <div className="py-10 text-center text-[13px]" style={{ color: 'var(--muted)' }}>Loading…</div>
      ) : null}

      {!loading ? (
        <>
          {tab === 'ov' ? (
            <Overview
              boq={boq}
              indents={indents}
              indented={indented}
              boqValue={boqValue}
              indentedValue={indentedValue}
              awaiting={awaiting}
              indentValue={indentValue}
              onGo={(t) => setTab(t)}
              onNew={() => setDlg('new')}
              mayNew={mayCreate}
              rfqs={rfqs}
              onGoRfq={() => setTab('rfq')}
            />
          ) : null}

          {tab === 'boq' ? (
            <BoqTab
              boq={boq}
              indented={indented}
              rowRate={rowRate}
              mayCreate={mayCreate}
              mayProcCreate={mayProcCreate}
              onAdd={() => setBoqForm('new')}
              onEdit={(r) => setBoqForm(r)}
              onImport={() => setImportOpen(true)}
              onDelete={(r) => void removeBoq(r)}
              quotes={quotes}
              onCreateRfq={(b) => openRfqFrom('boq', b)}
              onRfqFromBoq={() => openRfqFrom('boq')}
              onDownloadTemplate={downloadBoqTemplate}
              onLoadSample={() => void loadSampleData()}
              onClearAll={() => void clearAllData()}
              mayDelete={mayDelete && mayProcDelete}
            />
          ) : null}

          {tab === 'pr' ? (
            <PrTab
              indents={indents}
              indentValue={indentValue}
              mayCreate={mayCreate}
              onNew={() => setDlg('new')}
              onEdit={(r) => setDlg(r)}
              onPrint={(r) => openPrintFromPr(r)}
              onStatus={(r, s) => void setStatus(r, s)}
              onDelete={(r) => void removeIndent(r)}
              onCreateRfq={(indent) => openRfqFrom('indent', indent)}
            />
          ) : null}

          {tab === 'rfq' ? (
            <RfqTab
              boq={boq}
              indented={indented}
              rfqs={rfqs}
              quotes={quotes}
              indents={indents}
              loading={rfqLoading}
              error={rfqError}
              onReload={() => void reloadRfqs()}
              onAwarded={updateBoqRateFromAward}
              rfqForm={rfqForm}
              setRfqForm={setRfqForm}
              rfqItem={rfqItem}
              setRfqItem={setRfqItem}
              rfqPrRef={rfqPrRef}
              setRfqPrRef={setRfqPrRef}
              rfqBoqRef={rfqBoqRef}
              setRfqBoqRef={setRfqBoqRef}
              rfqDueDate={rfqDueDate}
              setRfqDueDate={setRfqDueDate}
              rfqVendorsInvited={rfqVendorsInvited}
              setRfqVendorsInvited={setRfqVendorsInvited}
              rfqRemarks={rfqRemarks}
              setRfqRemarks={setRfqRemarks}
              rfqStatus={rfqStatus}
              setRfqStatus={setRfqStatus}
              rfqLines={rfqLines}
              setRfqLines={setRfqLines}
              rfqErr={rfqErr}
              setRfqErr={setRfqErr}
              rfqBusy={rfqBusy}
              setRfqBusy={setRfqBusy}
              rfqDate={rfqDate}
              setRfqDate={setRfqDate}
              rfqDeliverySite={rfqDeliverySite}
              setRfqDeliverySite={setRfqDeliverySite}
              rfqSubject={rfqSubject}
              setRfqSubject={setRfqSubject}
              rfqTerms={rfqTerms}
              setRfqTerms={setRfqTerms}
              rfqSupList={rfqSupList}
              setRfqSupList={setRfqSupList}
              rfqTermRows={rfqTermRows}
              setRfqTermRows={setRfqTermRows}
              onNewRfq={() => openRfqFrom('new')}
              vendorMasters={vendorMasters}
              quoteForm={quoteForm}
              setQuoteForm={setQuoteForm}
              qRfqRef={qRfqRef}
              setQRfqRef={setQRfqRef}
              qBoqRef={qBoqRef}
              setQBoqRef={setQBoqRef}
              qBoqDesc={qBoqDesc}
              setQBoqDesc={setQBoqDesc}
              qBoqUnit={qBoqUnit}
              setQBoqUnit={setQBoqUnit}
              qBoqQty={qBoqQty}
              setQBoqQty={setQBoqQty}
              qVendor={qVendor}
              setQVendor={setQVendor}
              qQuoteDate={qQuoteDate}
              setQQuoteDate={setQQuoteDate}
              qValidThrough={qValidThrough}
              setQValidThrough={setQValidThrough}
              qUnitRate={qUnitRate}
              setQUnitRate={setQUnitRate}
              qQtyOffered={qQtyOffered}
              setQQtyOffered={setQQtyOffered}
              qTotalAmount={qTotalAmount}
              setQTotalAmount={setQTotalAmount}
              qDeliveryDays={qDeliveryDays}
              setQDeliveryDays={setQDeliveryDays}
              qPaymentTerms={qPaymentTerms}
              setQPaymentTerms={setQPaymentTerms}
              qRemarks={qRemarks}
              setQRemarks={setQRemarks}
              qStatus={qStatus}
              setQStatus={setQStatus}
              qRank={qRank}
              setQRank={setQRank}
              quoteBusy={quoteBusy}
              setQuoteBusy={setQuoteBusy}
              onCreatePoFromQuote={createPoFromAward}
            />
          ) : null}

          {tab === 'po' ? (
            <PoTab
              pos={pos}
              loading={poLoading}
              error={poError}
              onReload={() => void reloadPos()}
              onCreateFromAwards={async () => {
                const row = quotes.find((q) => ['Accepted', 'Awarded'].includes(String(q.data.status ?? '')));
                if (row) await createPoFromAward(row);
                else toast('No accepted/awarded quotes found.', 'warn');
              }}
              onCreateManual={createPoManual}
              onDelete={(r) => void removePo(r)}
              onIssue={(r) => void issuePo(r)}
              onCancel={(r) => void cancelPo(r)}
              onRevert={(r) => void revertPoToDraft(r)}
              onReopen={(r) => void reopenPo(r)}
              onSetStatus={(r, s) => void setPoStatus(r, s)}
              rfqs={rfqs}
              l1RfqSel={l1RfqSel}
              onL1RfqSel={(id) => setL1RfqSel(id)}
              onCreateL1={createPoFromL1}
              l1Busy={l1Busy}
              onPrintPo={(r) => printPoL1(r)}
            />
          ) : null}

          {tab === 'cmp' ? (
            <CmpTab
              rfqs={rfqs}
              quotes={quotes}
              boq={boq}
              indented={indented}
              onOpenRfq={() => setTab('rfq')}
            />
          ) : null}

          {tab === 'pt' ? (
            <PrintTab
              doc={ptDoc}
              prId={ptPr}
              indents={indents}
              boqCount={boq.length}
              onDoc={setPtDoc}
              onPr={setPtPr}
              onPrintBoq={printBoq}
              onPrintPr={printIndent}
              onCsvBoq={exportCsvBoq}
              onCsvPr={exportCsvIndent}
              onNew={() => setDlg('new')}
              mayNew={mayCreate}
              onGoPr={() => setTab('pr')}
              companyGstin={companyGstin}
              onCompanyGstin={setCompanyGstin}
              onSaveCompanyGstin={(v) => void saveCompanyGstin(v)}
              companyGstinBusy={companyGstinBusy}
            />
          ) : null}
        </>
      ) : null}

      {/* BOQ line editor — the generic record form over the BOQ register. */}
      {boqType && boqForm ? (
        <RecordForm
          type={boqType}
          record={boqForm === 'new' ? null : boqForm}
          // Objection (fields to remove): Ordered qty / Vendor / PO reference
          // belong to the RFQ and PO stages, not the indent-stage item form.
          // Excluded here on this desk only; the generic BOQ screen keeps
          // them, and editing never wipes a value a later stage wrote.
          // While CREATING a line the rate is not even offered: it is
          // derived from the amount (and qty) and saved with the row. Editing
          // keeps the full set so a derived rate can be corrected.
          excludeFields={money
            ? (boqForm === 'new'
                ? ['orderedQty', 'vendor', 'poRef', 'rate']
                : ['orderedQty', 'vendor', 'poRef'])
            : ['orderedQty', 'vendor', 'poRef', 'rate', 'amount']}
          // Objection 4: the price is never typed. Entering the BOQ qty on an
          // amount-only line splits the amount into a rate, and entering a
          // rate recomputes the amount — the line is priced either way.
          deriveFrom={deriveBoqLine}
          onCancel={() => setBoqForm(null)}
          onSubmit={async (body) => {
            if (boqForm === 'new') await records.create(BOQ_KEY, body);
            else if (boqForm) await records.update(BOQ_KEY, boqForm.id, body);
            setBoqForm(null);
            await load();
          }}
        />
      ) : null}

      {/* 3.1/4 — the L1 PO draft: the PO form opens pre-filled from the
          chosen RFQ and its L1 quotation; the 4.3 on-screen totals ride on
          the strip under the title. */}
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
            /* 5.3: the terms field renders the clause editor instead of a
               plain input — the value still lands on the row as the
               numbered clause list. */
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
          onSubmit={savePoDraftL1}
        />
      ) : null}

      {/* Import the BOQ from the client's Excel/CSV. */}
      {importOpen && boqType ? (
        <ImportExcelModal
          type={boqType}
          // Objection 4, at the source: a sheet that carries Amount but no
          // Rate imports a line whose money never calculates. With a qty, the
          // rate is derived from amount ÷ qty. With no qty the line stays a
          // lump sum (one unit at the whole amount) — the desk prices it, so
          // nothing is rejected for a column the sheet simply does not have.
          prepare={(data) => {
            const qty = Number(data.quantity) || 0;
            const amount = Number(data.amount) || 0;
            if (qty > 0 && amount > 0 && !(Number(data.rate) > 0)) {
              return { ...data, rate: String(round2((amount * 100_000) / qty)) };
            }
            return data;
          }}
          create={async (data) => {
            await records.create(BOQ_KEY, { data });
          }}
          onClose={() => setImportOpen(false)}
          onImported={() => void load()}
        />
      ) : null}

      {/* Indent / PR editor with the balance-capped line picker. */}
      {dlg ? (
        <IndentDialog
          key={dlg === 'new' ? 'new' : dlg.id}
          boq={boq}
          indented={indented}
          existing={dlg === 'new' ? null : dlg}
          suggestNo={suggestPrNo}
          onClose={() => setDlg(null)}
          onSaved={(ref) => confirmSaved(ref)}
        />
      ) : null}
    </MoneyCtx.Provider>
  );
}

// ---------------------------------------------------------------------------
// Tab: Overview
// ---------------------------------------------------------------------------

function Overview({
  boq,
  indents,
  indented,
  boqValue,
  indentedValue,
  awaiting,
  indentValue,
  onGo,
  onNew,
  mayNew,
  rfqs,
  onGoRfq,
}: {
  boq: RecordRow[];
  indents: RecordRow[];
  indented: Map<string, number>;
  boqValue: number;
  indentedValue: number;
  awaiting: number;
  indentValue: (p: RecordRow) => number;
  onGo: (t: 'boq' | 'pr') => void;
  onNew: () => void;
  mayNew: boolean;
  rfqs: RecordRow[];
  onGoRfq: () => void;
}) {
  // The Execution lens: the money KPIs (BOQ value, Indented value, Balance
  // value) are not shown to execution staff.
  const money = useMoney();
  const openRfqs = useMemo(
    () => rfqs.filter((r) => {
      const s = String(r.data.status ?? '');
      // 6.2: Awarded is a live state — the L1 PO stands on the RFQ, so it
      // stays in the open list exactly like PO placed does.
      return s !== 'Closed';
    }),
    [rfqs],
  );
  const recentRfqs = useMemo(
    () => [...rfqs].sort((a, b) => String(b.ref).localeCompare(String(a.ref))).slice(0, 5),
    [rfqs],
  );
  // Items indented above their BOQ quantity — the desk's key red flag.
  // A lump-sum line (amount-only import) caps at its single unit, so it is
  // part of the check: indenting it twice reads as over-indented.
  const over = boq
    .map((b) => ({ b, q: lineUnits(b), i: indented.get(b.ref) ?? 0 }))
    .filter((r) => r.q > 0 && r.i > r.q + 1e-9)
    .slice(0, 8);
  // Lines with no indentable unit: no bid quantity and no amount either, so
  // there is nothing to cap against and nothing to price from. They are named
  // so the operator prices them on the BOQ tab, which turns the cap and the
  // price on at once — Objection 4 is answered by data, not by a silent 0.
  const noQty = boq.filter((b) => lineUnits(b) <= 0).slice(0, 8);

  return (
    <>
      <KpiGrid
        cols={money ? 5 : 3}
        items={[
          { label: 'BOQ items', value: String(boq.length) },
          {
            label: 'Open RFQs',
            value: String(openRfqs.length),
            note: 'not awarded or closed',
            tone: openRfqs.length > 0 ? 'warn' : 'good',
          },
          { label: 'Indents awaiting', value: String(awaiting), note: 'Draft or Submitted' },
          ...(money
            ? [
                { label: 'BOQ value', value: `₹${inr(boqValue)}` },
                { label: 'Indented value', value: `₹${inr(indentedValue)}` },
                {
                  label: 'Balance value',
                  value: `₹${inr(boqValue - indentedValue)}`,
                  tone: boqValue - indentedValue < 0 ? ('bad' as const) : undefined,
                },
              ]
            : []),
        ]}
      />

      <div className="mt-[18px]"></div>

      <Grid cols={2}>
        <Panel title="Recent RFQs">
          {recentRfqs.length === 0 ? (
            <Empty text="No RFQs yet." />
          ) : (
            <div className="flex flex-col gap-0.5">
              {recentRfqs.map((r) => {
                const s = String(r.data.status ?? '');
                return (
                  <div key={r.id} className="flex flex-wrap items-center gap-2 py-1.5 text-[13px]">
                    <span className="num text-[12px]" style={{ color: 'var(--muted)' }}>{r.ref}</span>
                    <span className="font-medium">{String(r.data.item ?? '')}</span>
                    <Chip tone={s === 'Closed' || s === 'PO placed' || s === 'Awarded' ? 'ok' : s === 'Awaiting offers' ? 'warn' : 'mute'}>{s || '—'}</Chip>
                    <span className="num ml-auto text-[12px]" style={{ color: 'var(--muted)' }}>
                      {String(r.data.vendorsInvited ?? 0)} vendors
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </Panel>

        <Panel title="Items indented above BOQ quantity">
          {over.length === 0 ? (
            <Empty text="Every indent is within the BOQ balance." />
          ) : (
            <div className="flex flex-col gap-1.5">
              {over.map((r) => (
                <div key={r.b.id} className="flex items-center gap-2 text-[13px]">
                  <span className="num text-[12px]" style={{ color: 'var(--muted)' }}>{r.b.ref}</span>
                  <span className="truncate">{String(r.b.data.description ?? '')}</span>
                  <span className="ml-auto shrink-0">
                    {/* A lump-sum line counts in whole lines, not units. */}
                    <Chip tone="bad">
                      {isLumpSum(r.b)
                        ? `indented ${qtyf(r.i)} times (lump sum line)`
                        : `${qtyf(r.i)} of ${qtyf(r.q)} ${String(r.b.data.unit ?? '')}`}
                    </Chip>
                  </span>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </Grid>

      {/* Objection 4, the data side: a line with no bid quantity and no money
          has no indentable unit, so its balance reads "—". Naming those lines
          makes the gap visible instead of silent; pricing them on the BOQ tab
          turns the cap and the price on at once. */}
      {noQty.length > 0 ? (
        <>
          <div className="mt-[18px]"></div>
          <Panel title="Lines that cannot be indented yet">
            <p className="m-0 text-[12.5px]" style={{ color: 'var(--muted)' }}>
              These lines have no BOQ quantity and no amount, so there is no unit to indent
              and no price to carry — their Balance shows “—”. Give one on the BOQ tab (a BOQ
              qty, an amount, or a rate) and the line becomes indentable straight away.
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {noQty.map((b) => (
                <Chip key={b.id} tone="warn">{b.ref} · {String(b.data.description ?? '')}</Chip>
              ))}
            </div>
          </Panel>
        </>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Tab: BOQ
// ---------------------------------------------------------------------------

function BoqTab({
  boq,
  indented,
  rowRate,
  mayCreate,
  mayProcCreate,
  onAdd,
  onEdit,
  onImport,
  onDelete,
  quotes,
  onCreateRfq,
  onRfqFromBoq,
  onDownloadTemplate,
  onLoadSample,
  onClearAll,
  mayDelete,
}: {
  boq: RecordRow[];
  indented: Map<string, number>;
  rowRate: (b: RecordRow) => number;
  mayCreate: boolean;
  mayProcCreate: boolean;
  onAdd: () => void;
  onEdit: (r: RecordRow) => void;
  onImport: () => void;
  onDelete: (r: RecordRow) => void;
  quotes: RecordRow[];
  onCreateRfq: (b: RecordRow) => void;
  onRfqFromBoq: () => void;
  onDownloadTemplate: () => void;
  onLoadSample: () => void;
  onClearAll: () => void;
  mayDelete: boolean;
}) {
  // Execution lens: the Best-quote column and the footer money total are
  // commercial, so they stay out of the execution view.
  const money = useMoney();
  const [filter, setFilter] = useState('');
  /* The desk's two-step Clear all: the first click arms the button for 3.5 s,
     the second one inside the window does the damage. */
  const [clearArmed, setClearArmed] = useState(false);
  const clearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function onClearClick(): void {
    if (!clearArmed) {
      setClearArmed(true);
      clearTimer.current = setTimeout(() => setClearArmed(false), 3500);
      return;
    }
    if (clearTimer.current) clearTimeout(clearTimer.current);
    setClearArmed(false);
    onClearAll();
  }
  useEffect(() => () => { if (clearTimer.current) clearTimeout(clearTimer.current); }, []);
  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return boq;
    return boq.filter((b) =>
      [b.ref, b.data.description, b.data.trade].some((v) => String(v ?? '').toLowerCase().includes(q)),
    );
  }, [boq, filter]);

  /* CR-6: lowest quote rate per BOQ ref across all accepted/accepted+received quotes. */
  const bestQuoteByRef = useMemo(() => {
    const m = new Map<string, number>();
    for (const q of quotes) {
      const ref = String(q.data.boqRef ?? '').trim();
      if (!ref) continue;
      const s = String(q.data.status ?? '');
      const rate = Number(q.data.unitRate) || 0;
      if (rate <= 0) continue;
      const cur = m.get(ref);
      if (cur === undefined || rate < cur) m.set(ref, rate);
    }
    return m;
  }, [quotes]);

  // The filtered total, so a search reads like a sub-ledger. Each line's
  // money comes from the shared price rule, so an amount-only imported line
  // counts at the amount it carries instead of 0.
  const total = rows.reduce((s, b) => s + lineAmount(b), 0);

  return (
    <Panel
      title="BOQ line items"
      sub={filter ? `${rows.length} of ${boq.length}` : undefined}
      bodyless
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Search item code or description…"
            className="rounded px-2.5 py-[6px] text-[13px] outline-none sm:w-64"
            style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
          />
          <Button onClick={onImport} className="whitespace-nowrap">Import Excel</Button>
          {mayCreate ? <Button variant="primary" onClick={onAdd} className="whitespace-nowrap">Add item</Button> : null}
          {mayProcCreate ? <Button onClick={onRfqFromBoq} className="whitespace-nowrap">RFQ from BOQ</Button> : null}
          <Button onClick={onDownloadTemplate} className="whitespace-nowrap">Download template</Button>
          {mayCreate ? <Button onClick={onLoadSample} className="whitespace-nowrap">Load sample data</Button> : null}
          {mayDelete ? (
            <Button
              onClick={onClearClick}
              className="whitespace-nowrap border border-red-400 text-red-600"
            >
              {clearArmed ? 'Click again to delete everything' : 'Clear all data'}
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="p-3">
        <p className="mb-3 mt-0 text-[12px]" style={{ color: 'var(--muted)' }}>
          Import reads these column headings: Description, Unit, quantity, rate. Other columns are ignored. Imported rows are added below existing items.
        </p>
        <DataTable
          columns={[
            { key: 'ref', label: 'Item no' },
            { key: 'desc', label: 'Description' },
            { key: 'unit', label: 'Unit' },
            { key: 'qty', label: 'BOQ qty', align: 'right' },
            { key: 'ind', label: 'Indented', align: 'right' },
            { key: 'bal', label: 'Balance', align: 'right' },
            ...(money ? [{ key: 'bq', label: 'Best quote', align: 'right' as const }] : []),
            { key: 'a', label: '' },
          ]}
          rows={
            rows.length === 0
              ? [[boq.length ? 'No items match the search.' : 'No items yet. Use Import Excel or Add item.']]
              : rows.map((b) => {
                const q = Number(b.data.quantity) || 0;
                // A lump-sum line (amount, no qty) carries one indentable
                // unit, so its Indented/Balance count that unit rather than
                // showing "—" forever. Objection 4: the desk must answer
                // "how much of this line is left" for every priced line.
                const units = lineUnits(b);
                const lump = units > 0 && q <= 0;
                const rate = rowRate(b);
                const ind = indented.get(b.ref) ?? 0;
                const bal = units - ind;
                const bqCell = (
                  <span key="bq" className="num" style={(() => { const bq = bestQuoteByRef.get(b.ref); return bq !== undefined && rate > 0 && bq <= rate ? { color: 'var(--success, #16a34a)', fontWeight: 600 } : bq !== undefined && rate > 0 ? { color: 'var(--warn)' } : undefined; })()}>{(() => { const bq = bestQuoteByRef.get(b.ref); if (bq === undefined) return '—'; const pct = rate > 0 ? Math.round((bq / rate) * 100) : 100; return `₹${inr(bq)} (${pct}%)`; })()}</span>
                );
                const actCell = (
                  <span key="a" className="flex items-center justify-end gap-2 whitespace-nowrap">
                    <Button variant="small" onClick={() => onCreateRfq(b)}>RFQ</Button>
                    <Button variant="primary" className="min-w-[60px] justify-center" onClick={() => onEdit(b)}>Edit</Button>
                    <Button variant="small" onClick={() => onDelete(b)}>Delete</Button>
                  </span>
                );
                return [
                  <span key="ref" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{b.ref}</span>,
                  String(b.data.description ?? ''),
                  String(b.data.unit ?? ''),
                  <span key="qty" className="num" title={lump ? 'Lump-sum line: no BOQ qty, so it carries one unit priced at the whole amount.' : units <= 0 ? 'No amount and no BOQ qty: nothing to price or cap against.' : undefined}>{q > 0 ? qtyf(q) : lump ? 'lump sum' : '—'}</span>,
                  <span key="ind" className="num">{units > 0 ? qtyf(ind) : '—'}</span>,
                  <span key="bal" className="num" style={units > 0 && bal < 0 ? { color: 'var(--danger)' } : undefined}>{units > 0 ? qtyf(bal) : '—'}</span>,
                  ...(money ? [bqCell] : []),
                  actCell,
                ];
              })
          }
          empty="No items yet."
        />
        {rows.length > 0 && money ? (
          <div
            className="mt-3 flex items-center justify-end gap-3 text-[13px] font-semibold"
            style={{ borderTop: '1px solid var(--line)', background: 'var(--panel-2)', padding: '8px 12px' }}
          >
            <span>Total</span>
            <span className="num">₹{inr(total)}</span>
          </div>
        ) : null}
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// Tab: Indents / PR
// ---------------------------------------------------------------------------

function PrTab({
  indents,
  indentValue,
  mayCreate,
  onNew,
  onEdit,
  onPrint,
  onStatus,
  onDelete,
  onCreateRfq,
}: {
  indents: RecordRow[];
  indentValue: (p: RecordRow) => number;
  mayCreate: boolean;
  onNew: () => void;
  onEdit: (r: RecordRow) => void;
  onPrint: (r: RecordRow) => void;
  onStatus: (r: RecordRow, s: string) => void;
  onDelete: (r: RecordRow) => void;
  onCreateRfq: (indent: RecordRow) => void;
}) {
  // Execution lens: the Est. value column is money, so it stays out of the
  // execution view.
  const money = useMoney();
  return (
    <Panel
      title="Indents / PR"
      sub={`${indents.length} raised`}
      bodyless
      actions={mayCreate ? <Button variant="primary" onClick={onNew}>New indent</Button> : null}
    >
      <div className="p-3">
        <DataTable
          columns={[
            { key: 'pr', label: 'PR no' },
            { key: 'date', label: 'Date' },
            { key: 'need', label: 'Required by' },
            { key: 'raised', label: 'Raised by' },
            { key: 'prio', label: 'Priority' },
            { key: 'lines', label: 'Lines', align: 'right' },
            ...(money ? [{ key: 'val', label: 'Est. value', align: 'right' as const }] : []),
            { key: 'status', label: 'Status', align: 'right' },
            { key: 'a', label: '' },
          ]}
          rows={
            indents.length === 0
              ? [['No indents yet. Use New indent to raise one from the BOQ.']]
              : indents.map((p) => {
                const s = String(p.data.status ?? 'Draft');
                return [
                  <span key="pr" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{p.ref}</span>,
                  String(p.data.prNo ?? ''),
                  fmtDay(p.data.date),
                  String(p.data.raisedBy ?? ''),
                  <Chip key="prio" tone={PRIORITY_TONE[String(p.data.priority ?? 'Normal')] ?? 'mute'}>
                    {String(p.data.priority ?? 'Normal')}
                  </Chip>,
                  <span key="lines" className="num">{linesOf(p).length}</span>,
                  ...(money ? [<span key="val" className="num">₹{inr(indentValue(p))}</span>] : []),
                  <select
                    key="status"
                    value={s}
                    onChange={(e) => onStatus(p, e.target.value)}
                    aria-label={`Status for ${p.ref}`}
                    className="rounded px-2 py-1 text-[12px]"
                    style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
                  >
                    {STATUS_WORDS.map((w) => (
                      <option key={w} value={w}>{w}</option>
                    ))}
                  </select>,
                  <span key="a" className="flex items-center justify-end gap-2 whitespace-nowrap">
                    <Button variant="small" onClick={() => onCreateRfq(p)}>RFQ</Button>
                    <Button variant="primary" className="min-w-[60px] justify-center" onClick={() => onEdit(p)}>Edit</Button>
                    <Button variant="small" onClick={() => onPrint(p)}>Print</Button>
                    <Button variant="small" onClick={() => onDelete(p)}>Delete</Button>
                  </span>,
                ];
              })
          }
          empty="No indents yet."
        />
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// Tab: Print and export
// ---------------------------------------------------------------------------

function PrintTab({
  doc,
  prId,
  indents,
  boqCount,
  onDoc,
  onPr,
  onPrintBoq,
  onPrintPr,
  onCsvBoq,
  onCsvPr,
  onNew,
  mayNew,
  onGoPr,
  companyGstin,
  onCompanyGstin,
  onSaveCompanyGstin,
  companyGstinBusy,
}: {
  doc: 'boq' | 'pr';
  prId: string;
  indents: RecordRow[];
  /** How many BOQ lines the schedule would print; 0 means nothing to export. */
  boqCount: number;
  onDoc: (d: 'boq' | 'pr') => void;
  onPr: (id: string) => void;
  onPrintBoq: () => void;
  onPrintPr: (id: string) => void;
  onCsvBoq: () => void;
  onCsvPr: (id: string) => void;
  onNew: () => void;
  mayNew: boolean;
  onGoPr: () => void;
  /* 4.1: "Our company GSTIN is entered once under Company and project in the
     Print and export tab and appears on every PO." */
  companyGstin: string;
  onCompanyGstin: (v: string) => void;
  onSaveCompanyGstin: (v: string) => void;
  companyGstinBusy: boolean;
}) {
  const sel = (
    <select
      value={doc}
      onChange={(e) => onDoc(e.target.value as 'boq' | 'pr')}
      className="w-full rounded px-2.5 py-2 text-[13px]"
      style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
    >
      <option value="boq">BOQ schedule</option>
      <option value="pr">Indent / PR</option>
    </select>
  );
  const prSel = (
    <select
      value={prId}
      onChange={(e) => onPr(e.target.value)}
      className="w-full rounded px-2.5 py-2 text-[13px]"
      style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
    >
      {indents.length === 0 ? <option value="">No indents</option> : null}
      {indents.map((p) => (
        <option key={p.id} value={p.id}>{String(p.data.prNo ?? p.ref)} ({fmtDay(p.data.date)})</option>
      ))}
    </select>
  );

  return (
    <>
      {/* 4.1: the company identity for the print letterhead — entered once,
          printed on every PO. */}
      <Panel title="Company and project" sub="The company GSTIN appears on every PO print.">
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[12px]" style={{ color: 'var(--muted)', width: 280 }}>
            Company GSTIN
            <input
              className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none"
              style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
              value={companyGstin}
              onChange={(e) => onCompanyGstin(e.target.value)}
              placeholder="e.g. 29ABCCL1234D1Z5"
            />
          </label>
          <Button variant="primary" disabled={companyGstinBusy} onClick={() => onSaveCompanyGstin(companyGstin)}>
            {companyGstinBusy ? 'Saving…' : 'Save'}
          </Button>
          <span className="text-[12px]" style={{ color: 'var(--muted)' }}>
            {companyGstin.trim() ? 'Printed on every PO.' : 'Not entered yet — PO prints carry an empty GSTIN field.'}
          </span>
        </div>
      </Panel>
      <Panel title="Document">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
            Format
            <div className="mt-1">{sel}</div>
          </label>
          {doc === 'pr' ? (
            <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Indent
              <div className="mt-1">{prSel}</div>
            </label>
          ) : null}
        </div>
        {doc === 'boq' && boqCount === 0 ? (
          <p className="m-0 mb-3 text-[12.5px]" style={{ color: 'var(--muted)' }}>
            No BOQ lines yet — the schedule has nothing to print. Add items on the BOQ tab
            (or import the sheet) and this tab fills in straight away.
          </p>
        ) : null}
        {doc === 'pr' && indents.length === 0 ? (
          <div className="mb-3">
            <p className="m-0 text-[12.5px]" style={{ color: 'var(--muted)' }}>
              No indent / PR documents to print yet.
            </p>
            <div className="mt-2">
              {mayNew ? (
                <Button variant="primary" onClick={onNew}>New indent</Button>
              ) : (
                <Button onClick={onGoPr}>Open Indents / PR</Button>
              )}
            </div>
          </div>
        ) : null}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {doc === 'boq' ? (
            <>
              <Button variant="primary" disabled={boqCount === 0} onClick={onPrintBoq}>Download print file</Button>
              <Button disabled={boqCount === 0} onClick={onCsvBoq}>Download Excel (CSV)</Button>
            </>
          ) : (
            <>
              <Button variant="primary" disabled={!prId} onClick={() => onPrintPr(prId)}>Download print file</Button>
              <Button disabled={!prId} onClick={() => onCsvPr(prId)}>Download Excel (CSV)</Button>
            </>
          )}
          <span className="text-[12px]" style={{ color: 'var(--muted)' }}>
            The print file opens with the print dialog ready. Choose A4 and “Save as PDF” for a PDF.
          </span>
        </div>
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------------------
// Tab: Purchase Orders
// ---------------------------------------------------------------------------

const PO_STATUS_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  Draft: 'mute',
  'Pending approval': 'warn',
  Approved: 'ok',
  Rejected: 'bad',
  Issued: 'ok',
  Cancelled: 'bad',
  'In production': 'info',
  'Part received': 'info',
  'On track': 'ok',
  Delayed: 'bad',
  Delivered: 'ok',
  Closed: 'mute',
};

function PoTab({
  pos,
  loading,
  error,
  onReload,
  onCreateFromAwards,
  onCreateManual,
  onDelete,
  onIssue,
  onCancel,
  onRevert,
  onReopen,
  onSetStatus,
  rfqs,
  l1RfqSel,
  onL1RfqSel,
  onCreateL1,
  l1Busy,
  onPrintPo,
}: {
  pos: RecordRow[];
  loading: boolean;
  error: string | null;
  onReload: () => void;
  onCreateFromAwards: () => void;
  onCreateManual: () => void;
  onDelete: (r: RecordRow) => void;
  /* Spec 6: issue / cancel / revert-to-draft / reopen-a-cancelled order. */
  onIssue: (r: RecordRow) => void;
  onCancel: (r: RecordRow) => void;
  onRevert: (r: RecordRow) => void;
  onReopen: (r: RecordRow) => void;
  /** Plain lifecycle moves on an already-issued order (In production, …). */
  onSetStatus: (r: RecordRow, s: string) => void;
  /* 3.1/3.2: "Create PO to L1" — pick an RFQ, then open the pre-filled draft. */
  rfqs: RecordRow[];
  l1RfqSel: string;
  onL1RfqSel: (id: string) => void;
  onCreateL1: () => void;
  l1Busy: boolean;
  /* 4.1/4.3: print the PO with the company GSTIN and on-screen totals. */
  onPrintPo: (r: RecordRow) => void;
}) {
  // Execution lens: the PO value is money, so it stays out of the
  // execution view.
  const money = useMoney();
  /* The armed second-click (6.2 "Needs a second click to confirm"): the first
     press arms the button for 3.5 s; a press inside that window is the
     confirm, which runs the action. Reset on any other row or a re-arm.
     Cancel, Revert to draft and Delete are all armed this way. */
  const [armed, setArmed] = useState<{ id: string; act: 'cancel' | 'revert' | 'delete'; at: number } | null>(null);
  const arm = (id: string, act: 'cancel' | 'revert' | 'delete'): boolean => {
    const now = Date.now();
    if (armed && armed.id === id && armed.act === act && now - armed.at < 3500) {
      setArmed(null);
      return true;
    }
    setArmed({ id, act, at: now });
    return false;
  };
  return (
    <Panel title="Purchase orders" sub={`${pos.length} raised`} bodyless actions={
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={onCreateFromAwards}>Create from awarded quotes</Button>
        <Button onClick={onCreateManual}>Create PO manually</Button>
        {/* 3.1: build the single L1 PO draft from a chosen RFQ + its L1 quote. */}
        <select
          value={l1RfqSel}
          onChange={(e) => onL1RfqSel(e.target.value)}
          className="rounded px-2 py-1.5 text-[13px]"
          style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)', maxWidth: 240 }}
        >
          <option value="">RFQ for L1 PO…</option>
          {rfqs.map((r) => (
            <option key={r.id} value={r.id}>{String(r.data.item ?? r.ref)}</option>
          ))}
        </select>
        <Button variant="small" disabled={l1Busy} onClick={onCreateL1}>Create PO to L1</Button>
      </div>
    }>
      {error ? <Notice>{error}</Notice> : null}
      {loading ? (
        <div className="py-6 text-center text-[13px]" style={{ color: 'var(--muted)' }}>Loading POs…</div>
      ) : (
        <DataTable
          columns={[
            { key: 'ref', label: 'PO' },
            { key: 'item', label: 'Item' },
            { key: 'vendor', label: 'Vendor' },
            { key: 'line', label: 'Service line' },
            { key: 'disc', label: 'Discipline' },
            ...(money ? [{ key: 'val', label: 'Value (₹L)', align: 'right' as const }] : []),
            { key: 'pr', label: 'PR ref' },
            { key: 'rfq', label: 'RFQ ref' },
            { key: 'status', label: 'Status' },
            { key: 'a', label: '' },
          ]}
          rows={pos.length === 0
            ? [['No POs yet. Award a quote in the RFQ tab or create one manually.']]
            : pos.map((p) => {
                const s = String(p.data.status ?? 'Draft');
                return [
                  <span key="ref" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{p.ref}</span>,
                  String(p.data.item ?? ''),
                  String(p.data.vendor ?? ''),
                  String(p.data.serviceLine ?? ''),
                  String(p.data.discipline ?? ''),
                  ...(money ? [<span key="val" className="num">₹{Number(p.data.value ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}</span>] : []),
                  String(p.data.prRef ?? '') || '—',
                  String(p.data.rfqRef ?? '') || '—',
                  <span key="status"><Chip tone={PO_STATUS_TONE[s] ?? 'mute'}>{s || '—'}</Chip></span>,
                  <span key="actions" className="flex flex-wrap items-center gap-2">
                    {/* Spec 6 action column, one primary verb per state:
                          Draft      -> Issue PO (6.1 gate + 6.2 award marking)
                          Issued     -> Cancel PO / Revert to draft
                          Cancelled  -> Reopen as draft (no other live PO on the RFQ)
                          else       -> lifecycle moves (In production, Delivered, …) */}
                    {s === 'Draft' ? (
                      <Button variant="small" onClick={() => onIssue(p)}>Issue PO</Button>
                    ) : s === 'Issued' ? (
                      <>
                        <Button
                          variant="small"
                          onClick={() => { if (arm(p.id, 'cancel')) onCancel(p); }}
                          className={armed?.id === p.id && armed.act === 'cancel' ? 'font-semibold' : ''}
                        >
                          {armed?.id === p.id && armed.act === 'cancel' ? 'Click again to cancel' : 'Cancel PO'}
                        </Button>
                        <Button
                          variant="small"
                          onClick={() => { if (arm(p.id, 'revert')) onRevert(p); }}
                          className={armed?.id === p.id && armed.act === 'revert' ? 'font-semibold' : ''}
                        >
                          {armed?.id === p.id && armed.act === 'revert' ? 'Click again to revert' : 'Revert to draft'}
                        </Button>
                      </>
                    ) : s === 'Cancelled' ? (
                      <Button variant="small" onClick={() => onReopen(p)}>Reopen as draft</Button>
                    ) : null}
                    {s !== 'Draft' && s !== 'Issued' && s !== 'Cancelled' ? (
                      <select
                        value={s}
                        onChange={(e) => onSetStatus(p, e.target.value)}
                        className="rounded px-1.5 py-1 text-[12px]"
                        style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
                      >
                        {['In production', 'Part received', 'On track', 'Delayed', 'Delivered', 'Closed'].map((w) => (
                          <option key={w} value={w}>{w}</option>
                        ))}
                      </select>
                    ) : null}
                    {/* 4.1/4.3: the PO print exists for L1-draft orders —
                        the rows that carry the locked-rate item table. */}
                    {Array.isArray(p.data.lines) ? (
                      <Button variant="small" onClick={() => onPrintPo(p)}>Print</Button>
                    ) : null}
                    {s === 'Draft' ? (
                      <Button
                        variant="small"
                        onClick={() => { if (arm(p.id, 'delete')) onDelete(p); }}
                        className={armed?.id === p.id && armed.act === 'delete' ? 'font-semibold' : ''}
                      >
                        {armed?.id === p.id && armed.act === 'delete' ? 'Click again to delete' : 'Delete'}
                      </Button>
                    ) : null}
                  </span>,
                ];
              })
          }
          empty="No POs yet."
        />
      )}
    </Panel>
  );
}

// A tiny empty state with an optional action.
function Empty({ text, action, onAction }: { text: string; action?: string; onAction?: () => void }) {
  return (
    <div className="py-8 text-center text-[13px]" style={{ color: 'var(--muted)' }}>
      {text}
      {action ? (
        <div className="mt-3">
          <Button variant="primary" onClick={onAction}>{action}</Button>
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  RFQ tab (part of the BOQ Indent Desk)                              */
/* ------------------------------------------------------------------ */

const QUOTE_STATUS_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  Received: 'info',
  'Under evaluation': 'warn',
  Accepted: 'ok',
  Rejected: 'bad',
};

function RfqTab({
  boq,
  indented,
  rfqs,
  quotes,
  loading,
  error,
  onReload,
  onAwarded,
  onCreatePoFromQuote,
  rfqForm,
  setRfqForm,
  rfqItem,
  setRfqItem,
  rfqPrRef,
  setRfqPrRef,
  rfqBoqRef,
  setRfqBoqRef,
  rfqDueDate,
  setRfqDueDate,
  rfqVendorsInvited,
  setRfqVendorsInvited,
  rfqRemarks,
  setRfqRemarks,
  rfqStatus,
  setRfqStatus,
  rfqLines,
  setRfqLines,
  rfqErr,
  setRfqErr,
  rfqBusy,
  setRfqBusy,
  rfqDate,
  setRfqDate,
  rfqDeliverySite,
  setRfqDeliverySite,
  rfqSubject,
  setRfqSubject,
  rfqTerms,
  setRfqTerms,
  rfqSupList,
  setRfqSupList,
  rfqTermRows,
  setRfqTermRows,
  onNewRfq,
  quoteForm,
  setQuoteForm,
  qRfqRef,
  setQRfqRef,
  qBoqRef,
  setQBoqRef,
  qBoqDesc,
  setQBoqDesc,
  qBoqUnit,
  setQBoqUnit,
  qBoqQty,
  setQBoqQty,
  qVendor,
  setQVendor,
  qQuoteDate,
  setQQuoteDate,
  qValidThrough,
  setQValidThrough,
  qUnitRate,
  setQUnitRate,
  qQtyOffered,
  setQQtyOffered,
  qTotalAmount,
  setQTotalAmount,
  qDeliveryDays,
  setQDeliveryDays,
  qPaymentTerms,
  setQPaymentTerms,
  qRemarks,
  setQRemarks,
  qStatus,
  setQStatus,
  qRank,
  setQRank,
  quoteBusy,
  setQuoteBusy,
  indents,
  vendorMasters = [],
}: {
  boq: RecordRow[];
  indented: Map<string, number>;
  rfqs: RecordRow[];
  quotes: RecordRow[];
  /** Indent (PR) records — feed the New RFQ dialog's PR / indent reference picker. */
  indents: RecordRow[];
  loading: boolean;
  error: string | null;
  onReload: () => void;
  onAwarded?: (boqRef: string, unitRate: number) => Promise<void>;
  rfqForm: RecordRow | 'new' | null;
  setRfqForm: (v: RecordRow | 'new' | null) => void;
  rfqItem: string;
  setRfqItem: (v: string) => void;
  rfqPrRef: string;
  setRfqPrRef: (v: string) => void;
  rfqBoqRef: string;
  setRfqBoqRef: (v: string) => void;
  rfqDueDate: string;
  setRfqDueDate: (v: string) => void;
  rfqVendorsInvited: string;
  setRfqVendorsInvited: (v: string) => void;
  rfqRemarks: string;
  setRfqRemarks: (v: string) => void;
  rfqStatus: string;
  setRfqStatus: (v: string) => void;
  rfqLines: Record<string, string>;
  setRfqLines: (v: Record<string, string>) => void;
  rfqErr: string;
  setRfqErr: (v: string) => void;
  rfqBusy: boolean;
  setRfqBusy: (v: boolean) => void;
  rfqDate: string;
  setRfqDate: (v: string) => void;
  rfqDeliverySite: string;
  setRfqDeliverySite: (v: string) => void;
  rfqSubject: string;
  setRfqSubject: (v: string) => void;
  rfqTerms: string;
  setRfqTerms: (v: string) => void;
  rfqSupList: RfqSupplierRow[];
  setRfqSupList: (v: RfqSupplierRow[]) => void;
  rfqTermRows: Record<string, RfqTermRow>;
  setRfqTermRows: (v: Record<string, RfqTermRow>) => void;
  onNewRfq: () => void;
  quoteForm: RecordRow | 'new' | null;
  setQuoteForm: (v: RecordRow | 'new' | null) => void;
  onCreatePoFromQuote?: (q: RecordRow) => void;
  qRfqRef: string;
  setQRfqRef: (v: string) => void;
  qBoqRef: string;
  setQBoqRef: (v: string) => void;
  qBoqDesc: string;
  setQBoqDesc: (v: string) => void;
  qBoqUnit: string;
  setQBoqUnit: (v: string) => void;
  qBoqQty: string;
  setQBoqQty: (v: string) => void;
  qVendor: string;
  setQVendor: (v: string) => void;
  qQuoteDate: string;
  setQQuoteDate: (v: string) => void;
  qValidThrough: string;
  setQValidThrough: (v: string) => void;
  qUnitRate: string;
  setQUnitRate: (v: string) => void;
  qQtyOffered: string;
  setQQtyOffered: (v: string) => void;
  qTotalAmount: string;
  setQTotalAmount: (v: string) => void;
  qDeliveryDays: string;
  setQDeliveryDays: (v: string) => void;
  qPaymentTerms: string;
  setQPaymentTerms: (v: string) => void;
  qRemarks: string;
  setQRemarks: (v: string) => void;
  qStatus: string;
  setQStatus: (v: string) => void;
  qRank: string;
  setQRank: (v: string) => void;
  quoteBusy: boolean;
  setQuoteBusy: (v: boolean) => void;
  vendorMasters: RecordRow[];
}) {
  // Execution lens: the quotation rates/totals and the compare-and-award
  // money columns are commercial; the execution view keeps quantities,
  // terms and status only.
  const money = useMoney();
  const boqByRef = useMemo(() => {
    const m = new Map<string, RecordRow>();
    for (const b of boq) m.set(String(b.ref), b);
    return m;
  }, [boq]);

  /* The shared RFQ form's filter box narrows the item table; the quantity
     column stays per item either way (client spec 4.1). */
  const [rfqFilter, setRfqFilter] = useState('');
  /* A failed quote save, shown where the operator can see it. */
  const [qErr, setQErr] = useState('');
  // Live counts for the form's footer, over ALL lines (not just the filtered
  // view): a filter must not hide a typed quantity from the save check.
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

  const quoteGroups: { boqRef: string; quotes: RecordRow[] }[] = useMemo(() => {
    const byRef = new Map<string, RecordRow[]>();
    for (const q of quotes) {
      const ref = String(q.data.boqRef ?? '').trim();
      if (!ref) continue;
      const arr = byRef.get(ref) ?? [];
      arr.push(q);
      byRef.set(ref, arr);
    }
    return Array.from(byRef.entries())
      .map(([boqRef, qs]) => ({ boqRef, quotes: qs }))
      .sort((a, b) => a.boqRef.localeCompare(b.boqRef));
  }, [quotes]);

  const lowestRateByBoq = useMemo(() => {
    const m = new Map<string, number>();
    for (const g of quoteGroups) {
      let lo = Infinity;
      for (const q of g.quotes) {
        const r = Number(q.data.unitRate ?? 0);
        if (r > 0 && r < lo) lo = r;
      }
      if (lo < Infinity) m.set(g.boqRef, lo);
    }
    return m;
  }, [quoteGroups]);

  const lowestTotalByBoq = useMemo(() => {
    const m = new Map<string, number>();
    for (const g of quoteGroups) {
      let lo = Infinity;
      for (const q of g.quotes) {
        const t = Number(q.data.totalAmount ?? 0);
        if (t > 0 && t < lo) lo = t;
      }
      if (lo < Infinity) m.set(g.boqRef, lo);
    }
    return m;
  }, [quoteGroups]);

  const awardedByBoq = useMemo(() => {
    const m = new Map<string, number>();
    for (const g of quoteGroups) {
      const accepted = g.quotes.find((q) => String(q.data.status ?? '') === 'Accepted');
      if (accepted) m.set(g.boqRef, Number(accepted.data.totalAmount ?? 0));
    }
    return m;
  }, [quoteGroups]);

  /**
   * Save the shared RFQ form. Client spec 4.1: a number (the `item` field,
   * now labelled RFQ number) and at least one item with a quantity above
   * zero. Lines are written as the register's `lines` table; the head
   * `boqRef` field keeps the first line's ref for old screens. When the form
   * edits an existing RFQ, every stored line is carried forward, so
   * clearing a quantity in the table removes that line on save instead of
   * the stored value silently surviving.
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
    // Stored lines that have no cell in the table carry forward untouched.
    // A cell the operator touched (even cleared) is the operator's word, so
    // it lands in outLines or is dropped — never re-added from storage.
    const stored = rfqForm !== 'new' && rfqForm ? linesOf(rfqForm) : [];
    const carried = stored.filter((c) => !(c.boqRef in rfqLines));
    // The RFQ's invited suppliers and quote terms: the columns the
    // comparative statement builds its grids from.
    const supOut = rfqSupList.map((s) => ({ s: s.name.trim(), contact: s.contact, phone: s.phone, email: s.email })).filter((x) => x.s);
    const termsOut = Object.entries(rfqTermRows)
      .map(([s, t]) => ({ s, pay: t.pay, days: t.days, valid: t.valid, gst: t.gst, freight: t.freight }))
      .filter((x) => x.s);
    setRfqBusy(true);
    setRfqErr('');
    const headRef = outLines[0].boqRef;
    const body = {
      data: {
        item: rfqItem.trim(),
        prRef: rfqPrRef,
        boqRef: headRef,
        dueDate: rfqDueDate || undefined,
        vendorsInvited: supOut.length > 0 ? supOut.length : Number(rfqVendorsInvited) || 0,
        remarks: rfqRemarks,
        status: rfqStatus,
        lines: [...outLines, ...carried.filter((c) => !outLines.some((o) => o.boqRef === c.boqRef))],
        suppliers: supOut,
        supTerms: termsOut,
        rfqDate: rfqDate || undefined,
        deliverySite: rfqDeliverySite,
        subject: rfqSubject,
        rfqTerms: rfqTerms,
      },
    };
    try {
      if (rfqForm === 'new') await records.create('rfq_registers', body);
      else if (rfqForm) await records.update('rfq_registers', rfqForm.id, body);
      setRfqForm(null);
      // After saving, the RFQ opens in its working view: reload the
      // register and quotes so the new row shows up.
      void onReload();
    } catch (e) {
      setRfqErr(e instanceof Error ? e.message : 'Could not save the RFQ');
      return;
    } finally {
      setRfqBusy(false);
    }
  }

  async function saveQuote(): Promise<void> {
    // Unit rate is a money field: it is only required in the Commercial lens,
    // where the input is shown. Execution saves the quote without a rate.
    const required = money ? [qRfqRef, qBoqRef, qVendor, qUnitRate] : [qRfqRef, qBoqRef, qVendor];
    const missing = required.filter((v) => !String(v).trim());
    if (missing.length) {
      setQErr(money
        ? 'Fill RFQ reference, BOQ reference, Vendor, and Unit rate before saving.'
        : 'Fill RFQ reference, BOQ reference, and Vendor before saving.');
      return;
    }
    setQuoteBusy(true);
    setQErr('');
    try {
      const body = {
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
      };
      if (quoteForm === 'new') await records.create('rfq_quotes', body);
      else if (quoteForm) await records.update('rfq_quotes', quoteForm.id, body);
      setQuoteForm(null);
      void onReload();
    } finally {
      setQuoteBusy(false);
    }
  }

  /** Blank RFQ: the same form, nothing prefilled (client spec 4.1). */
  function openBlankRfq() {
    setRfqFilter('');
    setRfqErr('');
    onNewRfq();
  }

  /** Open a saved RFQ in the working form: its lines back into the table. */
  function openRfq(r: RecordRow): void {
    setRfqFilter('');
    setRfqErr('');
    setRfqItem(String(r.data.item ?? ''));
    setRfqPrRef(String(r.data.prRef ?? ''));
    // The head boqRef stays for old rows; the lines table carries the
    // quantity, so a pre-table row opens with its single item's quantity 0
    // and the operator types it.
    setRfqBoqRef(String(r.data.boqRef ?? ''));
    // <input type="date"> takes YYYY-MM-DD; a stored ISO timestamp is trimmed,
    // so the control and a save round-trip the same day, not the whole stamp.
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
    // Invite-list and quote terms back into the editors.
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

  function openNewQuote() {
    setQErr('');
    setQRfqRef('');
    setQBoqRef('');
    setQBoqDesc('');
    setQBoqUnit('');
    setQBoqQty('0');
    setQVendor('');
    setQQuoteDate('');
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

  function openQuote(q: RecordRow) {
    setQErr('');
    setQRfqRef(String(q.data.rfqRef ?? ''));
    setQBoqRef(String(q.data.boqRef ?? ''));
    setQBoqDesc(String(q.data.boqItemDesc ?? ''));
    setQBoqUnit(String(q.data.boqUnit ?? ''));
    setQBoqQty(String(q.data.boqQty ?? '0'));
    setQVendor(String(q.data.vendor ?? ''));
    setQQuoteDate(String(q.data.quoteDate ?? ''));
    setQValidThrough(String(q.data.validThrough ?? ''));
    setQUnitRate(String(q.data.unitRate ?? ''));
    setQQtyOffered(String(q.data.quantity ?? '0'));
    setQTotalAmount(String(q.data.totalAmount ?? ''));
    setQDeliveryDays(String(q.data.deliveryDays ?? ''));
    setQPaymentTerms(String(q.data.paymentTerms ?? ''));
    setQRemarks(String(q.data.remarks ?? ''));
    setQStatus(String(q.data.status ?? ''));
    setQRank(String(q.data.rank ?? ''));
    setQuoteForm(q);
  }

  async function awardQuote(q: RecordRow, onAwarded?: (boqRef: string, unitRate: number) => void): Promise<void> {
    const boqRef = String(q.data.boqRef ?? '');
    const group = quoteGroups.find((g) => g.boqRef === boqRef);
    if (!group) return;
    if (!window.confirm(`Award ${String(q.data.vendor ?? 'this vendor')} for ${boqRef}? Other quotes for this item will be rejected.`)) return;
    await Promise.all(
      group.quotes.map((r) =>
        records.update('rfq_quotes', r.id, { data: { status: r.id === q.id ? 'Accepted' : 'Rejected' } }),
      ),
    );
    // Set the RFQ status to Awarded.
    const rfqRef = String(q.data.rfqRef ?? '');
    const rfqRow = rfqs.find((r) => r.ref === rfqRef);
    if (rfqRow) {
      await records.update('rfq_registers', rfqRow.id, { data: { status: 'Awarded' } });
    }
    if (onAwarded) await onAwarded(boqRef, Number(q.data.unitRate ?? 0));
  }

  async function awardLowest(g: typeof quoteGroups[number], onAwarded?: (boqRef: string, unitRate: number) => void): Promise<void> {
    if (!window.confirm(`Award lowest quote for ${g.boqRef}? Other quotes for this item will be rejected.`)) return;
    const lo = lowestRateByBoq.get(g.boqRef);
    const target = g.quotes.find((q) => Number(q.data.unitRate ?? 0) === lo);
    if (!target) return;
    await Promise.all(
      g.quotes.map((r) =>
        records.update('rfq_quotes', r.id, { data: { status: r.id === target.id ? 'Accepted' : 'Rejected' } }),
      ),
    );
    // Set the RFQ status to Awarded.
    const rfqRef = String(target.data.rfqRef ?? '');
    const rfqRow = rfqs.find((r) => r.ref === rfqRef);
    if (rfqRow) {
      await records.update('rfq_registers', rfqRow.id, { data: { status: 'Awarded' } });
    }
    if (onAwarded) await onAwarded(g.boqRef, Number(target.data.unitRate ?? 0));
  }

  return (
    <>
      {error ? <Notice>{error}</Notice> : null}
      {loading ? (
        <div className="py-6 text-center text-[13px]" style={{ color: 'var(--muted)' }}>Loading RFQ…</div>
      ) : (
        <><Grid cols={2}>
          <Panel title="RFQ register" sub={`${rfqs.length} raised`} bodyless actions={<Button variant="primary" onClick={openBlankRfq}>New RFQ</Button>}>
            <DataTable
              columns={[
                { key: 'no', label: 'RFQ no', align: 'center' },
                { key: 'lines', label: 'Lines', align: 'center' },
                { key: 'pr', label: 'PR ref', align: 'center' },
                { key: 'vendors', label: 'Vendors invited', align: 'center' },
                { key: 'offers', label: 'Offers', align: 'center' },
                { key: 'due', label: 'Due', align: 'center' },
                { key: 'status', label: 'Status', align: 'center' },
                { key: 'a', label: '', align: 'center' },
              ]}
              rows={rfqs.length === 0
                ? [['No RFQs yet.']]
                : rfqs.map((r) => {
                  const s = String(r.data.status ?? '');
                  const ln = linesOf(r);
                  return [
                    <span key="no" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{String(r.data.item ?? r.ref)}</span>,
                    <span key="l" className="num">{ln.length > 0 ? String(ln.length) : '—'}</span>,
                    <span key="pr">{String(r.data.prRef ?? '') || '—'}</span>,
                    <span key="v" className="num">{String(r.data.vendorsInvited ?? 0)}</span>,
                    <span key="o" className="num">{quotes.filter((q) => String(q.data.rfqRef ?? '') === r.ref).length}</span>,
                    <span key="due" className="whitespace-nowrap">{fmtDay(r.data.dueDate)}</span>,
                    <span key="s"><Chip tone={s === 'Closed' || s === 'PO placed' || s === 'Awarded' ? 'ok' : s === 'Awaiting offers' ? 'warn' : 'mute'}>{s || '—'}</Chip></span>,
                    <span key="a"><Button variant="small" onClick={() => openRfq(r)}>Open</Button></span>,
                  ];
                })}
              empty="No RFQs yet." />
          </Panel>

          <Panel title="Vendor quotations" sub={`${quotes.length} lines`} bodyless actions={<Button variant="primary" onClick={openNewQuote}>Add quote</Button>}>
            <DataTable
              columns={money
                ? [
                    { key: 'rfq', label: 'RFQ', align: 'center' },
                    { key: 'boq', label: 'BOQ', align: 'center' },
                    { key: 'vendor', label: 'Vendor', align: 'center' },
                    { key: 'rate', label: 'Unit rate (₹)', align: 'center' },
                    { key: 'qty', label: 'Qty', align: 'center' },
                    { key: 'total', label: 'Total (₹)', align: 'center' },
                    { key: 'deliv', label: 'Delivery (d)', align: 'center' },
                    { key: 'status', label: 'Status', align: 'center' },
                  ]
                : [
                    { key: 'rfq', label: 'RFQ', align: 'center' },
                    { key: 'boq', label: 'BOQ', align: 'center' },
                    { key: 'vendor', label: 'Vendor', align: 'center' },
                    { key: 'qty', label: 'Qty', align: 'center' },
                    { key: 'deliv', label: 'Delivery (d)', align: 'center' },
                    { key: 'status', label: 'Status', align: 'center' },
                  ]}
              rows={quotes.length === 0
                ? [['No quotations yet.']]
                : quotes.map((q) => {
                  const s = String(q.data.status ?? '');
                  const rateCell = <span key="rate" className="num">₹{inr(Number(q.data.unitRate ?? 0))}</span>;
                  const totalCell = <span key="total" className="num">₹{inr(Number(q.data.totalAmount ?? 0))}</span>;
                  return [
                    <span key="rfq" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{String(q.data.rfqRef ?? '')}</span>,
                    <span key="boq" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{String(q.data.boqRef ?? '')}</span>,
                    String(q.data.vendor ?? ''),
                    ...(money ? [rateCell] : []),
                    <span key="qty" className="num">{qtyf(Number(q.data.quantity ?? 0))}</span>,
                    ...(money ? [totalCell] : []),
                    <span key="deliv" className="num">{String(q.data.deliveryDays ?? '—')}</span>,
                    <span key="s"><Chip tone={QUOTE_STATUS_TONE[s] ?? 'mute'}>{s || '—'}</Chip></span>,
                  ];
                })}
              empty="No quotations yet." />
          </Panel>
        </Grid>

        <div className="mt-[18px]"></div>

        <Panel title="Compare and award">
            {quoteGroups.length === 0 ? (
              <p className="m-0 text-[13px]" style={{ color: 'var(--muted)' }}>
                No quote lines yet. Add quotations above and they will appear here grouped by BOQ item.
              </p>
            ) : (
              <div className="space-y-4">
                {quoteGroups.map((g) => {
                  const loRate = lowestRateByBoq.get(g.boqRef);
                  const loTotal = lowestTotalByBoq.get(g.boqRef);
                  const boqRow = boqByRef.get(g.boqRef);
                  return (
                    <div key={g.boqRef}>
                      <div className="mb-1 text-[13px] font-medium">
                        {g.boqRef} — {String(boqRow?.data.description ?? g.boqRef)} {boqRow?.data.unit ? `(${String(boqRow.data.unit)})` : ''}
                      </div>
                      <DataTable
                        columns={money ? [
                          { key: 'vendor', label: 'Vendor', align: 'center' },
                          { key: 'rate', label: 'Unit rate (₹)', align: 'center' },
                          { key: 'qty', label: 'Qty', align: 'center' },
                          { key: 'total', label: 'Total (₹)', align: 'center' },
                          { key: 'deliv', label: 'Delivery (d)', align: 'center' },
                          { key: 'pay', label: 'Payment terms', align: 'center' },
                          { key: 'status', label: 'Status', align: 'center' },
                          { key: 'award', label: '', align: 'center' },
                        ] : [
                          { key: 'vendor', label: 'Vendor', align: 'center' },
                          { key: 'qty', label: 'Qty', align: 'center' },
                          { key: 'deliv', label: 'Delivery (d)', align: 'center' },
                          { key: 'pay', label: 'Payment terms', align: 'center' },
                          { key: 'status', label: 'Status', align: 'center' },
                          { key: 'award', label: '', align: 'center' },
                        ]}
                        rows={g.quotes.length === 0
                          ? [['No quotes yet.']]
                          : g.quotes.map((q) => {
                            const r = Number(q.data.unitRate ?? 0);
                            const t = Number(q.data.totalAmount ?? 0);
                            const s = String(q.data.status ?? '');
                            const isLoRate = loRate !== undefined && r > 0 && r === loRate;
                            const isLoTotal = loTotal !== undefined && t > 0 && t === loTotal;
                            const rateCell = <span key="rate" className="num" style={isLoRate ? { color: 'var(--success, #16a34a)', fontWeight: 700 } : undefined}>₹{inr(r)}</span>;
                            const totalCell = <span key="total" className="num" style={isLoTotal ? { color: 'var(--success, #16a34a)', fontWeight: 700 } : undefined}>₹{inr(t)}</span>;
                            return [
                              <span key="v" className="font-medium">{String(q.data.vendor ?? '')}</span>,
                              ...(money ? [rateCell] : []),
                              <span key="qty" className="num">{qtyf(Number(q.data.quantity ?? 0))}</span>,
                              ...(money ? [totalCell] : []),
                              <span key="deliv" className="num">{String(q.data.deliveryDays ?? '—')}</span>,
                              String(q.data.paymentTerms ?? '—'),
                              <span key="s"><Chip tone={QUOTE_STATUS_TONE[s] ?? 'mute'}>{s || '—'}</Chip></span>,
                              <span key="a">
                                {s !== 'Accepted' && s !== 'Rejected' ? (
                                  <div className="flex items-center gap-1">
                                    <Button variant="small" onClick={() => awardQuote(q, onAwarded)}>Award</Button>
                                    {onCreatePoFromQuote ? (
                                      <Button variant="small" onClick={() => onCreatePoFromQuote(q)}>Create PO</Button>
                                    ) : null}
                                  </div>
                                ) : null}
                              </span>,
                            ];
                          })}
                        empty="No quotes yet." />
                        <div className="mt-2 flex items-center justify-between">
                          <span className="text-[12px]" style={{ color: 'var(--muted)' }}>
                            {money ? <>Awarded: {awardedByBoq.has(g.boqRef) ? `₹${inr(awardedByBoq.get(g.boqRef) ?? 0)}` : '—'}</> : 'Awarded: —'}
                          </span>
                          {money && !awardedByBoq.has(g.boqRef) && loRate !== undefined ? (
                            <Button variant="small" onClick={() => awardLowest(g, onAwarded)}>Award lowest per item</Button>
                          ) : null}
                        </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Panel></>
      )}

      {/* RFQ editor modal */}
      {rfqForm ? (
        <div className="fixed inset-0 z-50 grid place-items-center p-4" style={{ background: 'rgba(15, 23, 41, 0.45)' }} role="dialog" aria-modal="true">
          <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-lg" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
            <header className="flex items-center justify-between px-4 py-3" style={{ borderBottom: '1px solid var(--line-2)' }}>
              <h3 className="m-0 text-[14px] font-semibold">{rfqForm === 'new' ? 'New RFQ' : `Edit ${rfqForm.ref}`}</h3>
              <button type="button" className="text-[18px] leading-none" style={{ color: 'var(--muted)', background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => setRfqForm(null)} aria-label="Close">×</button>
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
                suppliers={rfqSupList} setSuppliers={setRfqSupList}
                terms={rfqTermRows} setTerms={setRfqTermRows}
                sourceNote={rfqPrRef ? `Source: indent ${rfqPrRef}` : 'Source: BOQ balances'}
                indents={indents}
                vendorMasters={vendorMasters}
              />
              <div className="mt-4 flex justify-end gap-2">
                <Button variant="small" onClick={() => setRfqForm(null)}>Cancel</Button>
                <Button variant="primary" onClick={() => void saveRfq()} disabled={rfqBusy}>{rfqBusy ? 'Saving…' : 'Save RFQ'}</Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Quote editor modal */}
      {quoteForm ? (
        <div className="fixed inset-0 z-50 grid place-items-center p-4" style={{ background: 'rgba(15, 23, 41, 0.45)' }} role="dialog" aria-modal="true">
          <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-lg" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
            <header className="flex items-center justify-between px-4 py-3" style={{ borderBottom: '1px solid var(--line-2)' }}>
              <h3 className="m-0 text-[14px] font-semibold">{quoteForm === 'new' ? 'New quotation' : `Edit ${quoteForm.ref}`}</h3>
              <button type="button" className="text-[18px] leading-none" style={{ color: 'var(--muted)', background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => setQuoteForm(null)} aria-label="Close">×</button>
            </header>
            <div className="p-4">
              <QuoteFields existing={quoteForm} rfqRef={qRfqRef} setRfqRef={setQRfqRef} boqRef={qBoqRef} setBoqRef={setQBoqRef} boqItemDesc={qBoqDesc} setBoqItemDesc={setQBoqDesc} boqUnit={qBoqUnit} setBoqUnit={setQBoqUnit} boqQty={qBoqQty} setBoqQty={setQBoqQty} vendor={qVendor} setVendor={setQVendor} quoteDate={qQuoteDate} setQuoteDate={setQQuoteDate} validThrough={qValidThrough} setValidThrough={setQValidThrough} unitRate={qUnitRate} setUnitRate={setQUnitRate} quantity={qQtyOffered} setQuantity={setQQtyOffered} totalAmount={qTotalAmount} setTotalAmount={setQTotalAmount} deliveryDays={qDeliveryDays} setDeliveryDays={setQDeliveryDays} paymentTerms={qPaymentTerms} setPaymentTerms={setQPaymentTerms} remarks={qRemarks} setRemarks={setQRemarks} status={qStatus} setStatus={setQStatus} rank={qRank} setRank={setQRank} boqItems={boq} allRfqs={rfqs} vendorMasters={vendorMasters} />
              {qErr ? (
                <p className="mt-3 mb-0 text-[12.5px]" role="alert" style={{ color: 'var(--danger)' }}>{qErr}</p>
              ) : null}
              <div className="mt-4 flex justify-end gap-2">
                <Button variant="small" onClick={() => setQuoteForm(null)}>Cancel</Button>
                <Button variant="primary" onClick={() => void saveQuote()} disabled={quoteBusy}>{quoteBusy ? 'Saving…' : 'Save'}</Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}


/* Quote entry fields */
function QuoteFields({
  existing,
  rfqRef, setRfqRef,
  boqRef, setBoqRef,
  boqItemDesc, setBoqItemDesc,
  boqUnit, setBoqUnit,
  boqQty, setBoqQty,
  vendor, setVendor,
  quoteDate, setQuoteDate,
  validThrough, setValidThrough,
  unitRate, setUnitRate,
  quantity, setQuantity,
  totalAmount, setTotalAmount,
  deliveryDays, setDeliveryDays,
  paymentTerms, setPaymentTerms,
  remarks, setRemarks,
  status, setStatus,
  rank, setRank,
  boqItems,
  allRfqs,
  vendorMasters = [],
}: {
  existing: RecordRow | 'new';
  rfqRef: string; setRfqRef: (v: string) => void;
  boqRef: string; setBoqRef: (v: string) => void;
  boqItemDesc: string; setBoqItemDesc: (v: string) => void;
  boqUnit: string; setBoqUnit: (v: string) => void;
  boqQty: string; setBoqQty: (v: string) => void;
  vendor: string; setVendor: (v: string) => void;
  quoteDate: string; setQuoteDate: (v: string) => void;
  validThrough: string; setValidThrough: (v: string) => void;
  unitRate: string; setUnitRate: (v: string) => void;
  quantity: string; setQuantity: (v: string) => void;
  totalAmount: string; setTotalAmount: (v: string) => void;
  deliveryDays: string; setDeliveryDays: (v: string) => void;
  paymentTerms: string; setPaymentTerms: (v: string) => void;
  remarks: string; setRemarks: (v: string) => void;
  status: string; setStatus: (v: string) => void;
  rank: string; setRank: (v: string) => void;
  boqItems: RecordRow[];
  allRfqs: RecordRow[];
  vendorMasters: RecordRow[];
}) {
  const isNew = existing === 'new';
  const money = useMoney();

  useEffect(() => {
    if (isNew) return;
    setRfqRef(String(existing.data.rfqRef ?? ''));
    setBoqRef(String(existing.data.boqRef ?? ''));
    setBoqItemDesc(String(existing.data.boqItemDesc ?? ''));
    setBoqUnit(String(existing.data.boqUnit ?? ''));
    setBoqQty(String(existing.data.boqQty ?? '0'));
    setVendor(String(existing.data.vendor ?? ''));
    setQuoteDate(String(existing.data.quoteDate ?? ''));
    setValidThrough(String(existing.data.validThrough ?? ''));
    setUnitRate(String(existing.data.unitRate ?? ''));
    setQuantity(String(existing.data.quantity ?? '0'));
    setTotalAmount(String(existing.data.totalAmount ?? ''));
    setDeliveryDays(String(existing.data.deliveryDays ?? ''));
    setPaymentTerms(String(existing.data.paymentTerms ?? ''));
    setRemarks(String(existing.data.remarks ?? ''));
    setStatus(String(existing.data.status ?? ''));
    setRank(String(existing.data.rank ?? ''));
  }, [existing, isNew]);

  // Auto-fill BOQ details when a BOQ ref is picked.
  function handleBoqChange(v: string) {
    setBoqRef(v);
    const row = boqItems.find((b) => b.ref === v);
    if (row) {
      setBoqItemDesc(String(row.data.description ?? ''));
      setBoqUnit(String(row.data.unit ?? ''));
      setBoqQty(String(row.data.quantity ?? '0'));
    }
  }

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
        RFQ reference
        <select className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={rfqRef} onChange={(e) => setRfqRef(e.target.value)}>
          <option value="">— select RFQ —</option>
          {allRfqs.map((r) => (
            <option key={r.ref} value={r.ref}>{r.ref} — {String(r.data.item ?? '')} ({fmtDay(r.data.dueDate)})</option>
          ))}
        </select>
      </label>
      <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
        BOQ reference
        <select className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={boqRef} onChange={(e) => handleBoqChange(e.target.value)}>
          <option value="">— select BOQ line —</option>
          {boqItems.map((b) => (
            <option key={b.ref} value={b.ref}>{b.ref} — {String(b.data.description ?? '')}</option>
          ))}
        </select>
      </label>
      <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
        BOQ description
        <input className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={boqItemDesc} readOnly />
      </label>
      <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
        Unit
        <input className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={boqUnit} readOnly />
      </label>
      <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
        BOQ quantity
        <input type="number" min={0} className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={boqQty} readOnly />
      </label>
      <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
        Vendor
        <select className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={vendor} onChange={(e) => setVendor(e.target.value)}>
          <option value="">— select vendor —</option>
          {(() => {
            // Primary: vendor names from the onboarding/master register.
            const names = new Set<string>();
            if (vendorMasters.length > 0) {
              vendorMasters.forEach((v) => {
                const n = String(v.data?.vendor ?? v.data?.name ?? '').trim();
                if (n) names.add(n);
              });
            } else {
              // Fallback: names from RFQ invite lists.
              allRfqs.forEach((r) => {
                (Array.isArray(r.data.suppliers) ? r.data.suppliers : []).forEach((s) => {
                  const n = typeof s === 'string' ? s.trim() : String(s?.s ?? s?.name ?? '').trim();
                  if (n) names.add(n);
                });
              });
            }
            return [...names].sort().map((s) => <option key={s} value={s}>{s}</option>);
          })()}
        </select>
      </label>
      <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
        Quote date
        <input type="date" className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={quoteDate} onChange={(e) => setQuoteDate(e.target.value)} />
      </label>
      <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
        Valid through
        <input type="date" className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={validThrough} onChange={(e) => setValidThrough(e.target.value)} />
      </label>
      {money ? (
      <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
        Unit rate (₹)
        <input type="number" min={0} step="0.01" className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={unitRate} onChange={(e) => {
          const v = e.target.value; setUnitRate(v);
          const q = Number(quantity) || 0; const r = Number(v) || 0;
          if (q && r) setTotalAmount(String(q * r));
        }} />
      </label>
      ) : null}
      <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
        Qty offered
        <input type="number" min={0} className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={quantity} onChange={(e) => {
          const v = e.target.value; setQuantity(v);
          const q = Number(v) || 0; const r = Number(unitRate) || 0;
          if (q && r) setTotalAmount(String(q * r));
        }} />
      </label>
      {money ? (
      <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
        Total amount (₹)
        <input type="number" min={0} step="0.01" className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={totalAmount} onChange={(e) => setTotalAmount(e.target.value)} />
      </label>
      ) : null}
      <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
        Delivery (days)
        <input type="number" min={0} className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={deliveryDays} onChange={(e) => setDeliveryDays(e.target.value)} />
      </label>
      <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
        Payment terms
        <input className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)} />
      </label>
      <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
        Rank
        <input type="number" min={1} className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={rank} onChange={(e) => setRank(e.target.value)} />
      </label>
      <label className="text-[12px] sm:col-span-2" style={{ color: 'var(--muted)' }}>
        Remarks
        <textarea className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
      </label>
      <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
        Status
        <select className="mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} value={status} onChange={(e) => setStatus(e.target.value)}>
          {['Received', 'Under evaluation', 'Accepted', 'Rejected'].map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
      </label>
    </div>
  );
}

// RFC-4180-ish CSV to a browser download. No package: a Blob + an anchor.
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
  URL.revokeObjectURL(url);
}

/**
 * Follows the sidebar's `?lens=` onto this one route. Both lens rows link
 * here — Execution group: `/epc/boq-indent?lens=execution`, Commercial
 * group: the plain path — and a query-only navigation does not remount the
 * page, so the lens must be re-derived from the URL. Absent param = the
 * Commercial full view.
 */
function LensSync({
  setMode,
  setTab,
}: {
  setMode: (m: 'execution' | 'commercial') => void;
  setTab: (t: 'ov' | 'boq' | 'pr' | 'rfq' | 'po' | 'cmp' | 'pt') => void;
}) {
  const searchParams = useSearchParams();
  useEffect(() => {
    setMode(searchParams.get('lens') === 'execution' ? 'execution' : 'commercial');
    // A sidebar row may target a tab directly (?tab=pr). Follow it; a plain
    // ?lens= row (no ?tab=) leaves the operator where they already are.
    const t = searchParams.get('tab');
    if (t && DESK_TABS.has(t)) setTab(t as 'ov' | 'boq' | 'pr' | 'rfq' | 'po' | 'cmp' | 'pt');
  }, [searchParams, setMode, setTab]);
  return null;
}
