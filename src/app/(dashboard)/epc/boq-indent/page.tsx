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
  linesOf,
  qtyf,
  useMoney,
} from '@/components/IndentDialog';
import { NewBoqModal } from '@/components/NewBoqModal';
import { Button, Chip, DataTable, Grid, KpiGrid, Notice, PageHead, Panel } from '@/components/ui';
import type { ChipTone } from '@/components/ui';
import { toast } from '@/components/toast';
import { deriveBoqLine, isLumpSum, lineAmount, lineRate, lineUnits, round2 } from '@/lib/boq-price';
import { openPrintReport } from '@/lib/print-report';
import { approvals, projects, records } from '@/lib/services';
import type { RecordApprovalSummary } from '@/lib/services';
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

/** The BOQ line's approval state, as it moves through the chain. */
const BOQ_STATUS_TONE: Record<string, ChipTone> = {
  'Pending approval': 'warn',
  Approved: 'ok',
  'PR raised': 'info',
  'PO raised': 'info',
  'Partially received': 'info',
  Received: 'ok',
  Superseded: 'mute',
};

// The indent / PR chain words ride the row: "Under approval" is the in-flight
// stamp the engine writes when the row is sent to commercial -> CEO / Director,
// "Returned" is where an approver's return lands it for rework.
const STATUS_TONE: Record<string, ChipTone> = {
  Draft: 'mute',
  Submitted: 'warn',
  'Under approval': 'warn',
  Returned: 'info',
  Approved: 'ok',
  Ordered: 'ok',
  Rejected: 'bad',
};

/** The desk's tab keys. ?tab= on the URL is one of these: a sidebar row can
 *  open the desk directly on a tab (the Execution "Indents / PR" row lands
 *  on ?lens=execution&tab=pr), so the first paint and LensSync both read it. */
const DESK_TABS = new Set(['ov', 'boq', 'pr', 'prap', 'pt']);
type DeskTabKey = 'ov' | 'boq' | 'pr' | 'prap' | 'pt';

function tabFromUrl(): DeskTabKey {
  if (typeof window === 'undefined') return 'ov';
  const t = new URLSearchParams(window.location.search).get('tab');
  return t && DESK_TABS.has(t) ? (t as DeskTabKey) : 'ov';
}

export default function EpcBoqIndentPage() {
  const { can } = useSession();
  const mayCreate = can('boq:create');
  const mayDelete = can('boq:delete');
  const mayProcDelete = can('procurement:delete');

  const [tab, setTab] = useState<DeskTabKey>(() => tabFromUrl());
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
  // Indents / PR register: execution-only — it tracks the purchase
  // requirements of the project team, so Commercial (money view) hides it.
  // A restored ?tab=pr or ?tab=prap under the Commercial lens falls back to
  // the Overview instead of the hidden tab.
  const deskTab: DeskTabKey = money && (tab === 'pr' || tab === 'prap') ? 'ov' : tab;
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

  // Live chain position of each indent row: who its approval is with now and
  // who is next. The indent / PR chain (commercial review -> CEO / Director
  // sanction) owns the row's status word, so the desk reads it here, not off
  // a stale list fetch.
  const [indentStates, setIndentStates] = useState<Record<string, RecordApprovalSummary>>({});

  /** The Approved Indents / PR tab's rows: the settled words, plus any row
   *  whose chain already approved even before the sync word lands on the
   *  row itself. */
  const approvedIndents = useMemo(
    () =>
      indents.filter((p) => {
        const s = String(p.data.status ?? '');
        if (s === 'Approved' || s === 'Ordered') return true;
        return indentStates[p.ref]?.status === 'approved';
      }),
    [indents, indentStates],
  );

  // Delete confirmation dialog state
  const [deleteConfirm, setDeleteConfirm] = useState<{ type: 'boq' | 'indent'; ref: string; id: string } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  // BOQ line editor + Excel import.
  const [boqForm, setBoqForm] = useState<RecordRow | 'new' | null>(null);
  // "One BOQ document, many items" batch editor — the multi-item dialog the
  // desk's BOQ tab opens instead of (or in addition to) the single-item form.
  const [newBoqOpen, setNewBoqOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  // The indent / PR dialog.
  const [dlg, setDlg] = useState<RecordRow | 'new' | null>(null);

  /* 4.1: the company GSTIN, entered under Company and project in the Print
     and export tab and printed on every PO. */
  const [companyGstin, setCompanyGstin] = useState('');
  const [companyGstinBusy, setCompanyGstinBusy] = useState(false);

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
      // Show every BOQ line, not just approved ones: a line the operator just
      // raised is "Pending approval" until the site→commercial→pm chain
      // completes, and the Status column below is what says so. Filtering to
      // Approved hid the operator's own new lines behind "0 shown".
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

  // After the indent list settles, ask the approval engine where each row's
  // chain sits — the status column shows this live, so an approver's
  // decision flips the row on the next read without a full list reload.
  // A failed lookup clears the map: a blank read is "no chain shown", never
  // a stale position from a previous load.
  useEffect(() => {
    if (indents.length === 0) {
      setIndentStates({});
      return;
    }
    let cancelled = false;
    approvals
      .recordStates(IND_KEY, indents.map((p) => p.ref))
      .then((states) => {
        if (!cancelled) setIndentStates(states ?? {});
      })
      .catch(() => {
        if (!cancelled) setIndentStates({});
      });
    return () => {
      cancelled = true;
    };
    // The refs joined is the real trigger, same rule as the register's row
    // approval hook.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [IND_KEY, indents.map((p) => p.ref).join(',')]);

  /* 4.1: the company GSTIN loads once on mount, so the Print and export
     tab's Company and project entry is prefilled. */
  useEffect(() => {
    void loadCompanyGstin();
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
  // "Awaiting" = not yet a settled fact: draft rows, unsubmitted rows, and
  // rows live in their chain (in flight, or returned for rework).
  const awaiting = useMemo(
    () => indents.filter((p) => {
      const s = String(p.data.status ?? '');
      return s === 'Draft' || s === 'Submitted' || s === 'Under approval' || s === 'Returned';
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
    if ((indented.get(r.ref) ?? 0) > 0) {
      toast('This item is used in an indent. Remove it there first.', 'warn');
      return;
    }
    setDeleteConfirm({ type: 'boq', ref: r.ref, id: r.id });
  }

  async function removeIndent(r: RecordRow): Promise<void> {
    setDeleteConfirm({ type: 'indent', ref: r.ref, id: r.id });
  }

  async function confirmDelete(): Promise<void> {
    if (!deleteConfirm) return;
    setDeleteBusy(true);
    try {
      const key = deleteConfirm.type === 'boq' ? BOQ_KEY : IND_KEY;
      await records.remove(key, deleteConfirm.id);
      await load();
      setDeleteConfirm(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Delete failed', 'warn');
    } finally {
      setDeleteBusy(false);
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

  /** The desk's Clear-all: every BOQ item and indent in the desk's two
   *  registers. Callers arm the button first. */
  async function clearAllData(): Promise<void> {
    try {
      const [b, i] = await Promise.all([
        records.list(BOQ_KEY, { limit: 1000 }),
        records.list(IND_KEY, { limit: 1000 }),
      ]);
      await Promise.all([
        ...i.items.map((x) => records.remove(IND_KEY, x.id)),
        ...b.items.map((x) => records.remove(BOQ_KEY, x.id)),
      ]);
      await load();
      toast('All BOQ and indent data cleared.', 'ok', 8000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not clear the data', 'warn');
    }
  }

  /* 4.1: the metadata the Print and export tab's Company and project entry
     needs — read once on mount. Returns the fresh values so a caller never
     reads a stale render's state. */
  async function loadCompanyGstin(): Promise<string> {
    let gstin = '';
    try {
      const cp = (await records.list('company_profile', { limit: 1 })).items;
      gstin = String(cp[0]?.data.gstNo ?? '').trim();
    } catch { /* the row may not exist yet */ }
    setCompanyGstin(gstin);
    return gstin;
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
              // Graduated indent lines (equipment reqs, not on the BOQ)
              // carry their own description and UoM on the line; a line
              // raised from the BOQ still joins the register row live.
              l.item ?? String(b?.data.description ?? l.boqRef),
              l.uom ?? String(b?.data.unit ?? ''),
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
        // Graduated indent lines carry their own description / UoM; BOQ
        // lines still join the register row live.
        l.item ?? String(b?.data.description ?? l.boqRef),
        l.uom ?? String(b?.data.unit ?? ''),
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
        {(() => {
          const all = [
            ['ov', 'Overview'],
            ['boq', 'BOQ'],
            ['pr', 'Indents / PR'],
            ['prap', 'Approved Indents / PR'],
            ['pt', 'Print and export'],
          ] as const;
          // Execution-only: the Indents / PR register belongs to the project
          // team's working view; the Commercial lens drops it.
          const list = money
            ? (all.filter(([k]) => k !== 'pr' && k !== 'prap') as unknown as typeof all)
            : all;
          return list.map(([k, label]) => (
            <button
            key={k}
            role="tab"
            aria-selected={deskTab === k}
            onClick={() => setTab(k)}
            className="whitespace-nowrap px-3.5 py-2 text-[13px] font-medium"
            style={{
              border: 'none',
              background: 'transparent',
              color: deskTab === k ? 'var(--accent)' : 'var(--muted)',
              borderBottom: deskTab === k ? '2px solid var(--accent)' : '2px solid transparent',
              cursor: 'pointer',
            }}
          >
            {label}
          </button>
          ));
        })()}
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
          {deskTab === 'ov' ? (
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
            />
          ) : null}

          {deskTab === 'boq' ? (
            <BoqTab
              boq={boq}
              indented={indented}
              rowRate={rowRate}
              mayCreate={mayCreate}
              onAdd={() => setBoqForm('new')}
              onNewBoq={() => setNewBoqOpen(true)}
              onEdit={(r) => setBoqForm(r)}
              onImport={() => setImportOpen(true)}
              onDelete={(r) => void removeBoq(r)}
              onDownloadTemplate={downloadBoqTemplate}
              onClearAll={() => void clearAllData()}
              mayDelete={mayDelete && mayProcDelete}
            />
          ) : null}

          {deskTab === 'pr' ? (
            <PrTab
              indents={indents}
              indentValue={indentValue}
              mayCreate={mayCreate}
              states={indentStates}
              onNew={() => setDlg('new')}
              onEdit={(r) => setDlg(r)}
              onPrint={(r) => openPrintFromPr(r)}
              onDelete={(r) => void removeIndent(r)}
            />
          ) : null}

          {deskTab === 'prap' ? (
            <PrTab
              indents={approvedIndents}
              readonly
              indentValue={indentValue}
              mayCreate={mayCreate}
              states={indentStates}
              onNew={() => setDlg('new')}
              onPrint={(r) => openPrintFromPr(r)}
            />
          ) : null}

          {deskTab === 'pt' ? (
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
              money={money}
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
          // amount and status are hidden (derived / defaulted on save). Rate
          // stays visible so the operator can enter the line price.
          excludeFields={money
            ? ['orderedQty', 'vendor', 'poRef', 'amount', 'status']
            : ['orderedQty', 'vendor', 'poRef', 'rate', 'amount', 'status']}
          // Objection 4: the price is never typed. Entering the BOQ qty on an
          // amount-only line splits the amount into a rate, and entering a
          // rate recomputes the amount — the line is priced either way.
          deriveFrom={deriveBoqLine}
          onCancel={() => setBoqForm(null)}
          onSubmit={async (body) => {
            const data = { ...((body.data ?? {}) as Record<string, unknown>) };
            // amount and status are excluded from the form but required by the
            // backend: derive amount from qty × rate, default status to Pending approval.
            const qty = Number(data.quantity) || 0;
            const rate = Number(data.rate) || 0;
            if (qty > 0 && rate > 0) data.amount = String(round2((qty * rate) / 100_000));
            else if (qty <= 0 && !data.amount) data.amount = '0';
            if (!data.status) data.status = 'Pending approval';
            if (boqForm === 'new') await records.create(BOQ_KEY, { data });
            else if (boqForm) await records.update(BOQ_KEY, boqForm.id, { data });
            setBoqForm(null);
            await load();
          }}
        />
      ) : null}

      {/* New BOQ: one document with many item lines, saved together. New
          lines land as Pending approval — this desk's table shows the
          approved reference only, so the operator sees them on the BOQ &
          estimation screen; after approval they join this desk's lines. */}
      {newBoqOpen && boqType ? (
        <NewBoqModal
          type={boqType}
          onCreated={() => { setNewBoqOpen(false); void load(); }}
          onClose={() => setNewBoqOpen(false)}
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
          indents={indents}
        />
      ) : null}

      {/* Delete confirmation dialog */}
      {deleteConfirm ? (
        <div className="fixed inset-0 z-50 grid place-items-center p-4" style={{ background: 'rgba(15, 23, 41, 0.45)' }} role="dialog" aria-modal="true">
          <div className="w-full max-w-sm rounded-lg p-5" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
            <h3 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--danger)' }}>Delete {deleteConfirm.type === 'boq' ? 'BOQ item' : 'indent'}</h3>
            <p className="mt-2 text-[13px]" style={{ color: 'var(--muted)' }}>
              Delete <strong>{deleteConfirm.ref}</strong>? This cannot be undone.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button onClick={() => setDeleteConfirm(null)} disabled={deleteBusy}>Cancel</Button>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => void confirmDelete()}
                className={`inline-flex items-center rounded border px-[13px] py-[7px] text-[13px] font-medium ${deleteBusy ? 'cursor-not-allowed opacity-50' : ''}`}
                style={{ background: '#dc2626', borderColor: '#dc2626', color: '#fff' }}
              >
                {deleteBusy ? 'Deleting…' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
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
}: {
  boq: RecordRow[];
  indents: RecordRow[];
  indented: Map<string, number>;
  boqValue: number;
  indentedValue: number;
  awaiting: number;
  indentValue: (p: RecordRow) => void;
  onGo: (t: 'boq' | 'pr') => void;
  onNew: () => void;
  mayNew: boolean;
}) {
  // The Execution lens: the money KPIs (BOQ value, Indented value, Balance
  // value) are not shown to execution staff.
  const money = useMoney();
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
          { label: 'Indents awaiting', value: String(awaiting), note: 'Not yet approved' },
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
  onAdd,
  onNewBoq,
  onEdit,
  onImport,
  onDelete,
  onDownloadTemplate,
  onClearAll,
  mayDelete,
}: {
  boq: RecordRow[];
  indented: Map<string, number>;
  rowRate: (b: RecordRow) => number;
  mayCreate: boolean;
  onAdd: () => void;
  onNewBoq: () => void;
  onEdit: (r: RecordRow) => void;
  onImport: () => void;
  onDelete: (r: RecordRow) => void;
  onDownloadTemplate: () => void;
  onClearAll: () => void;
  mayDelete: boolean;
}) {
  // Execution lens: the Best-quote column and the footer money total are
  // commercial, so they stay out of the execution view.
  const money = useMoney();
  const [filter, setFilter] = useState('');
  // One select each for status, BOQ number, project, DSR — where the desk's
  // old "Load sample data" button sat; all four stack on top of the text search.
  const [fStatus, setFStatus] = useState('');
  const [fNo, setFNo] = useState('');
  const [fProject, setFProject] = useState('');
  const [fDsr, setFDsr] = useState('');
  /** Names for the project select: the register rows only carry ids. */
  const [projectNames, setProjectNames] = useState<Record<string, string>>({});
  useEffect(() => {
    void projects.list()
      .then((list) => setProjectNames(Object.fromEntries(list.map((p) => [p.id, p.name]))))
      .catch(() => setProjectNames({}));
  }, []);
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
  // The distinct values the four selects can show. Each is derived from the
  // rows themselves, so an option exists only while some item carries it.
  const statusOptions = useMemo(() => [...new Set(boq.map((b) => String(b.data.status ?? 'Pending approval')))], [boq]);
  const noOptions = useMemo(
    () => [...new Set(boq.map((b) => String(b.data.boqNo ?? '').trim()).filter((v) => v !== ''))],
    [boq],
  );
  const projectIds = useMemo(
    () => [...new Set(boq.map((b) => (b.projectId ? String(b.projectId) : '')).filter((v) => v !== ''))],
    [boq],
  );
  const dsrOptions = useMemo(
    () => [...new Set(boq.map((b) => String(b.data.dsrRef ?? '').trim()).filter((v) => v !== ''))],
    [boq],
  );

  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase();
    // The four header selects narrow first; the text search stacks on top.
    const base = boq.filter((b) => {
      if (fStatus && String(b.data.status ?? 'Pending approval') !== fStatus) return false;
      if (fNo && String(b.data.boqNo ?? '').trim() !== fNo) return false;
      if (fProject && String(b.projectId ?? '') !== fProject) return false;
      if (fDsr && String(b.data.dsrRef ?? '').trim() !== fDsr) return false;
      if (
        q &&
        ![b.ref, b.data.boqNo, b.data.description, b.data.trade].some((v) =>
          String(v ?? '').toLowerCase().includes(q),
        )
      )
        return false;
      return true;
    });
    // Searching keeps the API order. Unfiltered, items of one document
    // (the same BOQ number) must sit together, so sort by BOQ number then
    // item code; lines without a number (plain Excel import) sink to the end.
    if (q) return base;
    return [...base].sort((a, b) => {
      const an = String(a.data.boqNo ?? '').trim() || '\uffff';
      const bn = String(b.data.boqNo ?? '').trim() || '\uffff';
      return an === bn
        ? String(a.ref).localeCompare(String(b.ref), undefined, { numeric: true })
        : an.localeCompare(bn);
    });
  }, [boq, filter, fStatus, fNo, fProject, fDsr]);

  const anyFilter = filter !== '' || fStatus !== '' || fNo !== '' || fProject !== '' || fDsr !== '';

  // The filtered total, so a search reads like a sub-ledger. Each line's
  // money comes from the shared price rule, so an amount-only imported line
  // counts at the amount it carries instead of 0.
  const total = rows.reduce((s, b) => s + lineAmount(b), 0);

  return (
    <Panel
      title="BOQ line items"
      sub={anyFilter ? `${rows.length} of ${boq.length}` : undefined}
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
          {/* New BOQ: the bulk entry — one document, many item lines. Add item:
              the full single-item form (Revision, WBS ref, DSR, Attachment…),
              which stays the path for a line with the complete field set. */}
          {mayCreate ? <Button variant="primary" onClick={onNewBoq} className="whitespace-nowrap">New BOQ</Button> : null}
          {mayCreate ? <Button onClick={onAdd} className="whitespace-nowrap">Add item</Button> : null}
          <Button onClick={onDownloadTemplate} className="whitespace-nowrap">Download template</Button>
          {/* The desk's item filters: any one of the four narrows the list;
              All resets that dimension. Options derive from the rows, so a
              value can only be picked while some item actually carries it. */}
          <select
            value={fStatus}
            onChange={(e) => setFStatus(e.target.value)}
            aria-label="Filter by status"
            className="rounded py-[6px] pr-2 text-[13px] outline-none sm:w-[150px]"
            style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
          >
            <option value="">Status: All</option>
            <option value="Pending approval">Status: Pending approval</option>
            <option value="Approved">Status: Approved</option>
            {statusOptions.filter((s) => s !== 'Pending approval' && s !== 'Approved').map((s) => (
              <option key={s} value={s}>Status: {s}</option>
            ))}
          </select>
          <select
            value={fNo}
            onChange={(e) => setFNo(e.target.value)}
            aria-label="Filter by BOQ number"
            className="rounded py-[6px] pr-2 text-[13px] outline-none sm:w-[150px]"
            style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
          >
            <option value="">BOQ no: All</option>
            {noOptions.map((v) => (
              <option key={v} value={v}>BOQ no: {v}</option>
            ))}
          </select>
          <select
            value={fProject}
            onChange={(e) => setFProject(e.target.value)}
            aria-label="Filter by project"
            className="rounded py-[6px] pr-2 text-[13px] outline-none sm:w-[170px]"
            style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
          >
            <option value="">Project: All</option>
            {projectIds.map((id) => (
              <option key={id} value={id}>Project: {projectNames[id] ?? id.slice(0, 6)}</option>
            ))}
          </select>
          <select
            value={fDsr}
            onChange={(e) => setFDsr(e.target.value)}
            aria-label="Filter by DSR"
            className="rounded py-[6px] pr-2 text-[13px] outline-none sm:w-[150px]"
            style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
          >
            <option value="">DSR: All</option>
            {dsrOptions.map((v) => (
              <option key={v} value={v}>DSR: {v}</option>
            ))}
          </select>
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
            { key: 'no', label: 'BOQ no' },
            { key: 'desc', label: 'Description' },
            { key: 'unit', label: 'Unit' },
            { key: 'qty', label: 'BOQ qty', align: 'right' },
            { key: 'st', label: 'Status', align: 'right' },
            { key: 'ind', label: 'Indented', align: 'right' },
            { key: 'a', label: '' },
          ]}
          rows={
            rows.length === 0
              ? [[boq.length ? 'No items match the filters.' : 'No items yet. Use Import Excel or Add item.']]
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
                const actCell = (
                  <span key="a" className="flex items-center justify-end gap-2 whitespace-nowrap">
                    <Button variant="primary" className="min-w-[60px] justify-center" onClick={() => onEdit(b)}>Edit</Button>
                    <Button variant="small" onClick={() => onDelete(b)}>Delete</Button>
                  </span>
                );
                const status = String(b.data.status ?? 'Pending approval');
                const boqNo = String(b.data.boqNo ?? '').trim();
                return [
                  <span key="ref" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{b.ref}</span>,
                  boqNo ? <Chip key="no">{boqNo}</Chip> : <span key="no" style={{ color: 'var(--faint)' }}>—</span>,
                  String(b.data.description ?? ''),
                  String(b.data.unit ?? ''),
                  <span key="qty" className="num" title={lump ? 'Lump-sum line: no BOQ qty, so it carries one unit priced at the whole amount.' : units <= 0 ? 'No amount and no BOQ qty: nothing to price or cap against.' : undefined}>{q > 0 ? qtyf(q) : lump ? 'lump sum' : '—'}</span>,
                  <Chip key="st" tone={BOQ_STATUS_TONE[status] ?? 'mute'}>{status}</Chip>,
                  <span key="ind" className="num">{units > 0 ? qtyf(ind) : '—'}</span>,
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
  states,
  onNew,
  onEdit,
  onPrint,
  onDelete,
  readonly,
}: {
  indents: RecordRow[];
  indentValue: (p: RecordRow) => number;
  mayCreate: boolean;
  /** Live chain position per indent ref: the step the row's approval is with
   *  now and who owns the next step, so the status column reads live. */
  states: Record<string, RecordApprovalSummary>;
  onNew: () => void;
  onEdit?: (r: RecordRow) => void;
  onPrint: (r: RecordRow) => void;
  onDelete?: (r: RecordRow) => void;
  /** The Approved Indents / PR view: read-only rows — only Print, no
   *  Edit / Delete, and the panel header names it as the approved list. */
  readonly?: boolean;
}) {
  // Execution lens: the Est. value column is money, so it stays out of the
  // execution view.
  const money = useMoney();
  return (
    <Panel
      title={readonly ? 'Approved Indents / PR' : 'Indents / PR'}
      sub={readonly ? `${indents.length} approved` : `${indents.length} raised`}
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
              ? [[
                  readonly
                    ? 'No approved indents yet — a row lands here once the CEO / Director approves it on the Indents / PR tab.'
                    : 'No indents yet. Use New indent to raise one from the BOQ.',
                ]]
              : indents.map((p) => {
                const s = String(p.data.status ?? 'Draft');
                // The live chain position: while a row's approval is in flight
                // the row shows exactly who it is with now and who is next —
                // the engine's own words, so it updates the moment a decision
                // lands (no reload needed, the list re-reads the states).
                const st = states[p.ref];
                // The pill word: a row whose chain is in flight reads
                // "Under approval" no matter what the row word says (it may
                // still carry the stale "Draft"); a returned-for-rework chain
                // reads "Returned"; a settled chain's outcome wins — unless
                // the row has already moved on to "Ordered" after approval,
                // which is the desk's own word and stays.
                const displayWord =
                  st && st.status === 'pending'
                    ? st.awaitingUser
                      ? 'Returned'
                      : 'Under approval'
                    : s === 'Ordered'
                      ? 'Ordered'
                      : st && st.status === 'approved'
                        ? 'Approved'
                        : st && st.status === 'rejected'
                          ? 'Rejected'
                          : s;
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
                  <Chip key="status" tone={STATUS_TONE[displayWord] ?? 'mute'}>{displayWord}</Chip>,
                  <span key="a" className="flex items-center justify-end gap-2 whitespace-nowrap">
                    {onEdit ? (
                      <Button variant="primary" className="min-w-[60px] justify-center" onClick={() => onEdit(p)}>Edit</Button>
                    ) : null}
                    <Button variant="small" onClick={() => onPrint(p)}>Print</Button>
                    {onDelete ? (
                      <Button variant="small" onClick={() => onDelete(p)}>Delete</Button>
                    ) : null}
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
  money,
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
  /** Commercial lens: hides the Indent / PR print document type — the
     register is execution-only, so its print format goes with it. */
  money: boolean;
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
      {!money ? <option value="pr">Indent / PR</option> : null}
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
  // Execution-only print: the Indent / PR document type belongs to the
  // execution desk, so the Commercial lens falls back to the BOQ schedule.
  useEffect(() => {
    if (money && doc === 'pr') onDoc('boq');
  }, [money, doc, onDoc]);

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
  setTab: (t: DeskTabKey) => void;
}) {
  const searchParams = useSearchParams();
  useEffect(() => {
    setMode(searchParams.get('lens') === 'execution' ? 'execution' : 'commercial');
    // A sidebar row may target a tab directly (?tab=pr). Follow it; a plain
    // ?lens= row (no ?tab=) leaves the operator where they already are.
    const t = searchParams.get('tab');
    if (t && DESK_TABS.has(t)) setTab(t as DeskTabKey);
  }, [searchParams, setMode, setTab]);
  return null;
}
