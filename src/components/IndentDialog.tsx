'use client';

import { createContext, useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

import { Button } from '@/components/ui';
import { hasBidQty, isLumpSum, lineRate, lineUnits } from '@/lib/boq-price';
import { projects, records } from '@/lib/services';
import type { RecordRow } from '@/lib/types';

/**
 * The indent / PR dialog — pick BOQ lines, cap each at its balance.
 *
 * Shared by two screens so the rules cannot drift: the BOQ Indent Desk
 * (`/epc/boq-indent`, the client's own desk) and the purchase & procurement
 * screen (`/epc/procure`). Both raise the SAME `boq_indents` rows, so an
 * indent is one document wherever it is raised, and the desk's balance math
 * sees it immediately.
 *
 * Every amount is derived, never typed: a line's amount is its quantity times
 * the BOQ rate, and the estimated total is the sum of those. Nothing on this
 * dialog is a stored snapshot.
 */

export const BOQ_KEY = 'boq_register';
export const IND_KEY = 'boq_indents';

/**
 * An indent's item line as it is stored: the boq_register ref + quantity,
 * with the free-text description and UoM of an indent item that is NOT on
 * the BOQ — the shape the equipment-requirement graduation writes.
 *
 * Equipment reqs raised from the Equipment Req screen are indents for goods
 * the BOQ never carried, so when their approval chain clears they graduate
 * into this register as lines whose `boqRef` is the source PR ref, not a
 * BOQ row. The desk re-joins the live BOQ register at render time, so those
 * lines print their own description and unit instead of a BOQ lookup.
 */
export interface IndentLine {
  boqRef: string;
  qty: number;
  /** Free-text item description; absent on lines raised from the BOQ. */
  item?: string;
  /** Free-text unit of measure; absent on lines raised from the BOQ. */
  uom?: string;
}

/**
 * The same { boqRef, qty } line shape on an RFQ row: one RFQ asks quotes
 * against several BOQ items at once, so its lines ride on `rfq_registers`
 * as a table exactly the way an indent's do.
 */
export type IndLine = IndentLine;

/** Rejected indents do not count: they were withdrawn, so the balance comes back. */
export const counts = (p: RecordRow): boolean => String(p.data.status ?? '') !== 'Rejected';

/**
 * Indent-quantity vs RFQ-quantity tracking.
 *
 * An RFQ raised against an indent (its `prRef` links the indent) draws on the
 * indent's remaining quantity. Several RFQs may be raised against the same
 * indent until its quantity is fully covered; the total still available for a
 * given item is the indent's original quantity minus what the OTHER active RFQs
 * on that indent already ask for.
 *
 *   Outstanding = Original Indent Qty − Total Active RFQ Qty
 *
 * The figures are derived live from the two registers (boq_indents and
 * rfq_registers), never stored: creating an RFQ lowers what is left, and
 * cancelling one (status `Closed`, the register's terminal/cancel word) or
 * reducing its quantity frees that quantity back to the indent automatically.
 */
export interface IndentOutstanding {
  /** The linked indent row, or null when prRef links to no live indent. */
  indent: RecordRow | null;
  /** Original indent quantity, per BOQ item (`boqRef` → qty). */
  original: Record<string, number>;
  /** Quantity already claimed by the other active RFQs on this indent. */
  covered: Record<string, number>;
  /** max(0, original − covered) per item — what a new RFQ may still draw on. */
  outstanding: Record<string, number>;
}

/**
 * A closed RFQ has been settled (or cancelled): its quantity is released back
 * to the indent pool, so it no longer counts toward the covered total. Every
 * other status — including the committed `Awarded` / `PO placed` words — is a
 * live claim on the indent and counts.
 */
export const isRfqActive = (status: unknown): boolean => String(status ?? '') !== 'Closed';

/**
 * Compute, for one indent (by its `prRef` — its register ref or PR no), the
 * original per-item indent quantity, how much the other active RFQs already
 * cover, and the outstanding balance. `selfId` is the RFQ being edited, whose
 * own lines are excluded so the operator can keep or reduce them freely.
 *
 * Returns null when there is no prRef or it does not link to a live indent —
 * in that case there is nothing to cap against and the plain BOQ balance
 * applies as before.
 */
export function computeIndentOutstanding(
  prRef: string,
  indents: RecordRow[],
  rfqs: RecordRow[],
  selfId?: string,
): IndentOutstanding | null {
  const ref = String(prRef ?? '').trim();
  if (!ref) return null;
  // prRef is stored as the indent's register ref (the form's dropdown value);
  // older or hand-entered rows may hold the PR no instead — match either.
  const indent =
    indents.find((i) => i.ref === ref) ??
    indents.find((i) => String(i.data.prNo ?? '').trim() === ref) ??
    null;
  if (!indent) return null;

  const original: Record<string, number> = {};
  for (const l of linesOf(indent)) original[l.boqRef] = (original[l.boqRef] ?? 0) + l.qty;

  const covered: Record<string, number> = {};
  for (const r of rfqs) {
    if (selfId && r.id === selfId) continue; // an edit gives its own lines back
    if (!isRfqActive(r.data.status)) continue; // closed / cancelled releases its qty
    if (String(r.data.prRef ?? '').trim() !== ref) continue; // only this indent
    for (const l of linesOf(r)) covered[l.boqRef] = (covered[l.boqRef] ?? 0) + l.qty;
  }

  const outstanding: Record<string, number> = {};
  for (const k of Object.keys(original)) outstanding[k] = Math.max(0, (original[k] ?? 0) - (covered[k] ?? 0));

  return { indent, original, covered, outstanding };
}

/**
 * A line of a candidate RFQ is over the indent's outstanding when the item
 * belongs to that indent and the RFQ asks for more than the remaining balance.
 * Items the indent does not carry are not capped (no outstanding to cap to).
 */
export function indentCapExceeded(
  o: IndentOutstanding | null,
  boqRef: string,
  qty: number,
): number | null {
  if (!o) return null;
  const cap = o.outstanding[boqRef];
  if (cap === undefined) return null;
  return qty > cap + 1e-9 ? cap : null;
}

/** The stored `lines` table, coerced to a safe shape. */
export function linesOf(row: RecordRow): IndentLine[] {
  const raw = row.data.lines;
  if (!Array.isArray(raw)) return [];
  const out: IndentLine[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const ref = String((r as { boqRef?: unknown }).boqRef ?? '').trim();
    // A graduated equipment line carries no BOQ ref — its description is
    // the line's identity; drop empty rows without either.
    if (ref === '' && String((r as { item?: unknown }).item ?? '').trim() === '') continue;
    const qty = Number((r as { qty?: unknown }).qty) || 0;
    const item = String((r as { item?: unknown }).item ?? '').trim();
    const uom = String((r as { uom?: unknown }).uom ?? '').trim();
    out.push(
      item !== ''
        ? { boqRef: ref, qty, item, ...(uom !== '' ? { uom } : {}) }
        : { boqRef: ref, qty },
    );
  }
  return out;
}

/** ₹ with Indian digit grouping, two decimals — the desk's money voice. */
export const inr = (n: number): string =>
  (n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Whole-number Indian grouping, for quantities. */
export const qtyf = (n: number): string => (n || 0).toLocaleString('en-IN');

/**
 * BOQ Indent Desk lens: the Execution desk hides every money surface
 * (rates, amounts, values, totals); the Commercial desk shows them. One
 * flag, consumed at each money cell — defaulting to visible so screens that
 * render without a provider (the purchase & procurement screen, the RFQ
 * module, the comparative screen) keep their full commercial view.
 */
export const MoneyCtx = createContext<boolean>(true);
export const useMoney = (): boolean => useContext(MoneyCtx);

/** A stored date as 12 Sep 2026, or an em dash when absent. */
export const fmtDay = (v: unknown): string => {
  if (v === null || v === undefined || String(v).trim() === '') return '—';
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

/** Today as YYYY-MM-DD for <input type="date"> — built from local date pieces.
 *  toISOString() is UTC, so at UTC+5:30 the first 5:30 of the morning would
 *  save yesterday's date. */
const todayIso = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * A failed save, in words the operator can act on.
 *
 * The engine answers a bad field with "Record failed validation" and the real
 * reason in `details` keyed by field. Showing only the headline told the
 * operator nothing, which is how a rejected save reads as a dead button. Each
 * named field is spelled out; a plain network/HTTP failure passes through.
 */
function explain(e: unknown): string {
  const details = (e as { details?: unknown })?.details;
  if (details && typeof details === 'object' && !Array.isArray(details)) {
    const parts = Object.entries(details as Record<string, unknown>)
      .map(([k, v]) => `${k}: ${String(v)}`);
    if (parts.length > 0) return parts.join(' · ');
  }
  return e instanceof Error && e.message ? e.message : 'Could not save the indent';
}

/** A stored date as YYYY-MM-DD, or empty string when absent. <input
 *  type="date"> only speaks this shape, so every screen that loads a stored
 *  date into one trims through this. */
export const isoDay = (v: unknown): string => {
  if (v === null || v === undefined || String(v).trim() === '') return '';
  const s = String(v);
  // Backend may return ISO timestamp or already-trimmed date.
  return s.slice(0, 10);
};

export function IndentDialog({
  boq,
  indented,
  existing,
  suggestNo,
  onClose,
  onSaved,
  indents,
}: {
  boq: RecordRow[];
  indented: Map<string, number>;
  existing: RecordRow | null;
  suggestNo: string;
  onClose: () => void;
  /**
   * Fired after a successful write, with the saved row's reference. The desk
   * reloads and checks that the reference actually came back in the list —
   * that is what tells a save that persisted but is invisible (scope, filters)
   * apart from a save that silently failed. The dialog itself never claims
   * success: only the caller, after that check, does.
   */
  onSaved: (ref: string) => void | Promise<void>;
  /** The register's live indent rows: the PR/indents item filter. */
  indents?: RecordRow[];
}) {
  // The BOQ Indent Desk's Execution lens masks every money surface; screens
  // without the provider keep the full commercial view (context default true).
  const money = useMoney();
  const inp = 'w-full rounded px-2.5 py-[6px] text-[13px] outline-none';
  const inpStyle: CSSProperties = { border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' };

  // The head fields start from the existing row, or fresh with a suggested no.
  const [prNo, setPrNo] = useState(existing ? String(existing.data.prNo ?? '') : suggestNo);
  // <input type="date"> only accepts YYYY-MM-DD. fmtDay renders "12 Sep 2026",
  // which the control drops silently — that is why an edit could not be saved.
  const [date, setDate] = useState(existing ? isoDay(existing.data.date) : todayIso());
  const [needBy, setNeedBy] = useState(existing ? isoDay(existing.data.needBy) : '');
  const [raisedBy, setRaisedBy] = useState(existing ? String(existing.data.raisedBy ?? '') : '');
  const [deliverySite, setDeliverySite] = useState(existing ? String(existing.data.deliverySite ?? '') : '');
  const [priority, setPriority] = useState(existing ? String(existing.data.priority ?? 'Normal') : 'Normal');
  const [remarks, setRemarks] = useState(existing ? String(existing.data.remarks ?? '') : '');
  // The status is carried on the saved row; the dialog edits its own fields.
  // A new indent is born Submitted: creation is the submission, the trigger
  // opens the CEO / Director chain on save, and the row reads Under
  // approval at once. Legacy rows keep whatever word they carry.
  const [status] = useState(existing ? String(existing.data.status ?? 'Draft') : 'Submitted');

  // Per-BOQ-ref indent quantity, prefilled from the existing row's lines.
  const [q, setQ] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const l of existing ? linesOf(existing) : []) init[l.boqRef] = String(l.qty);
    return init;
  });
  const [dq, setDq] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  // A blocked save must not be invisible. The error paragraph sits below the
  // 38vh item table, so on a laptop every message the dialog raises lands
  // under the fold — the operator clicks Save, sees nothing change and reads
  // it as "the button does not work" (Objection 3 and 5). The alert is
  // therefore repeated at the top, and the box is scrolled back up to it.
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (err) boxRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }, [err]);

  // A row without an explicit rate falls back to amount ÷ qty (₹L × 100000),
  // the same rule as the desk: amount-only BOQ imports still price an indent
  // instead of every total reading 0. Objection 4: this number is derived,
  // never typed — the operator enters a quantity and the money follows.
  // A lump-sum line (amount, no BOQ qty) prices at its whole amount for its
  // single unit, so the indent is worth the line's money either way.
  const rateOf = (ref: string): number => lineRate(boq.find((x) => x.ref === ref));

  // A BOQ row imported amount-only carries no quantity, so there is no bid
  // quantity to cap against. Capping it at 0 makes the dialog reject every
  // indent quantity, so the desk cannot save a single document against such a
  // row — the wall behind "Create does not work" on amount-only imports. Such
  // a row is a lump sum: it carries exactly one indentable unit, so it prices
  // and caps at 1 instead of refusing. Rows with a bid quantity keep the bid
  // cap. Objection 4: every line is indentable and priced the moment it has
  // money.
  const unitsOf = (b: RecordRow): number => lineUnits(b);
  const capped = (b: RecordRow): boolean => unitsOf(b) > 0;

  // When editing, this indent's own lines were already counted in `indented`,
  // so give them back before comparing against the balance.
  const myOwn = (() => {
    const m = new Map<string, number>();
    for (const l of existing ? linesOf(existing) : []) m.set(l.boqRef, l.qty);
    return m;
  })();
  const balanceOf = (b: RecordRow): number =>
    unitsOf(b) - (indented.get(b.ref) ?? 0) + (myOwn.get(b.ref) ?? 0);

  // Dynamic item filters, stacked on the text search above: BOQ number,
  // project and PR/indent — each a select whose options derive from the rows
  // the dialog was given, so a value can only be picked while some carries it.
  const [fNo, setFNo] = useState('');
  const [fProject, setFProject] = useState('');
  const [fIndent, setFIndent] = useState('');
  /** Names for the project select: the rows only carry ids. */
  const [projectNames, setProjectNames] = useState<Record<string, string>>({});
  useEffect(() => {
    void projects.list()
      .then((list) => setProjectNames(Object.fromEntries(list.map((p) => [p.id, p.name]))))
      .catch(() => setProjectNames({}));
  }, []);
  const noOpts = useMemo(
    () => [...new Set(boq.map((b) => String(b.data.boqNo ?? '').trim()).filter((v) => v !== ''))],
    [boq],
  );
  const projOpts = useMemo(
    () => [...new Set(boq.map((b) => (b.projectId ? String(b.projectId) : '')).filter((v) => v !== ''))],
    [boq],
  );
  // The PR / indent references carrying at least one BOQ line: the pickers'
  // options. When the desk passes its live indent rows we prefer them; the
  // dialog can also fall back to the BOQ rows' own indent reference.
  const indentOpts = useMemo(() => {
    const refs = new Set<string>();
    for (const p of indents ?? []) {
      if (!counts(p)) continue; // a rejected indent is withdrawn
      const label = String(p.data.prNo ?? '').trim() || p.ref;
      if (label !== '') refs.add(label);
    }
    // When no indent rows are passed, the option still reads from the BOQ
    // register's own `prRef` / indent fields, if any carry one.
    if (indents === undefined) {
      for (const b of boq) {
        const v = String(b.data.prRef ?? b.data.indentRef ?? '').trim();
        if (v !== '') refs.add(v);
      }
    }
    return [...refs];
  }, [indents, boq]);

  // The BOQ items a chosen PR / indent covers, so the filter narrows the
  // picker to the lines that document actually raised.
  const indentCoveredRefs = useMemo(() => {
    if (!fIndent) return null;
    const target = (indents ?? []).find((p) => counts(p) && (String(p.data.prNo ?? '').trim() || p.ref) === fIndent);
    if (target) return new Set(linesOf(target).map((l) => l.boqRef));
    return null;
  }, [fIndent, indents]);

  const f = dq.trim().toLowerCase();
  const shown = boq.filter((b) => {
    if (fNo && String(b.data.boqNo ?? '').trim() !== fNo) return false;
    if (fProject && String(b.projectId ?? '') !== fProject) return false;
    if (fIndent && indentCoveredRefs && !indentCoveredRefs.has(b.ref)) return false;
    if (f && !(b.ref + ' ' + String(b.data.description ?? '')).toLowerCase().includes(f)) return false;
    return true;
  });

  // Live count + estimated total as the operator types.
  let nSel = 0;
  let total = 0;
  for (const b of boq) {
    const n = Number(q[b.ref]) || 0;
    if (n > 0) nSel += 1;
    total += n * rateOf(b.ref);
  }


  async function save(): Promise<void> {
    const lines: IndentLine[] = [];
    let firstErr = '';
    for (const b of boq) {
      const n = Number(q[b.ref]) || 0;
      if (n <= 0) continue;
      const bal = balanceOf(b);
      if (capped(b) && n > bal + 1e-9 && !firstErr) {
        // A lump-sum line has one unit, not a quantity — say that plainly
        // rather than quoting a balance of 1 against a typed 5.
        firstErr = isLumpSum(b)
          ? `Item ${b.ref}: this is a lump-sum line (amount only, no BOQ qty), so it can be indented once at qty 1.`
          : `Item ${b.ref}: indent qty ${qtyf(n)} is above the balance of ${qtyf(bal)}.`;
      }
      // Unpriced lines are indentable: the indent saves and commercial prices
      // the item from here — the line's est. amount reads ₹0 until a rate or
      // amount is set on the BOQ tab. Nothing blocks the save on a price.
      lines.push({ boqRef: b.ref, qty: n });
    }
    // Item lines on the row being edited — graduated equipment lines, a
    // free-text description without a BOQ join — carry over unchanged:
    // this dialog edits BOQ lines only, so saving must not drop them.
    if (existing) {
      for (const l of linesOf(existing)) {
        if (l.item !== undefined) lines.push(l);
      }
    }
    if (lines.length === 0) firstErr = firstErr || 'Enter an indent quantity for at least one item.';
    if (!prNo.trim()) firstErr = firstErr || 'PR number is required.';
    // The engine makes the date required; an emptied date input would only
    // surface as an API error, so name it here.
    if (!date) firstErr = firstErr || 'Date is required.';
    if (firstErr) {
      setErr(firstErr);
      return;
    }

    setBusy(true);
    setErr('');

    const body = {
      data: {
        prNo,
        date,
        needBy,
        raisedBy,
        deliverySite,
        priority,
        estValue: total,
        remarks,
        status,
        lines,
      },
    };

    // The save's own reference: the caller reloads the list and looks for it.
    // A cap or a scope filter can hide a row that saved perfectly well, and
    // blaming the write for that is what made Objection 5 read as "documents
    // are never saved".
    let ref = existing ? existing.ref : '';
    try {
      if (existing) await records.update(IND_KEY, existing.id, body);
      else ref = (await records.create(IND_KEY, body)).ref;
    } catch (e) {
      // Nothing was written, so this is a real failure. Say which field the
      // engine rejected instead of a bare "failed".
      setErr(explain(e));
      setBusy(false);
      return;
    }

    // The write landed. Only the caller knows whether the row came back from
    // the list, so the dialog does not announce success — it hands over and
    // waits to be closed. A throw from the caller is about the list, not the
    // write, so it surfaces in the console rather than as a save failure; the
    // busy flag is cleared either way.
    try {
      await onSaved(ref);
    } catch (e) {
      console.error('Indent saved, but confirming it against the list failed', e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center p-4"
      style={{ background: 'rgba(15, 23, 41, 0.45)' }}
      role="dialog"
      aria-modal="true"
    >
      <div ref={boxRef} className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-lg" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
        <header className="flex items-center justify-between px-4 py-3" style={{ borderBottom: '1px solid var(--line-2)' }}>
          <h3 className="m-0 text-[14px] font-semibold">{existing ? `Edit ${existing.ref}` : 'New indent'}</h3>
          <button
            type="button"
            className="text-[18px] leading-none"
            style={{ color: 'var(--muted)', background: 'none', border: 'none', cursor: 'pointer' }}
            onClick={onClose}
            aria-label="Close"
          >
            ×
          </button>
        </header>

        {/* The same failure the footer states, repeated where it cannot be
            missed. A blocked save that looks like a dead button is Objection 3
            and 5; the reason belongs above the item table, not under it. */}
        {err ? (
          <p
            className="m-0 px-4 py-2 text-[12.5px]"
            role="alert"
            style={{ background: 'var(--danger-soft, #fdecec)', color: 'var(--danger)', borderBottom: '1px solid var(--line-2)' }}
          >
            {err}
          </p>
        ) : null}

        <div className="p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
              PR no
              <div className="mt-1"><input value={prNo} onChange={(e) => setPrNo(e.target.value)} className={inp} style={inpStyle} /></div>
            </label>
            <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Date
              <div className="mt-1"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inp} style={inpStyle} /></div>
            </label>
            <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Required by
              <div className="mt-1"><input type="date" value={needBy} onChange={(e) => setNeedBy(e.target.value)} className={inp} style={inpStyle} /></div>
            </label>
            <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Raised by
              <div className="mt-1"><input value={raisedBy} onChange={(e) => setRaisedBy(e.target.value)} className={inp} style={inpStyle} /></div>
            </label>
            <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Delivery site
              <div className="mt-1"><input value={deliverySite} onChange={(e) => setDeliverySite(e.target.value)} className={inp} style={inpStyle} /></div>
            </label>
            <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Priority
              <div className="mt-1">
                <select value={priority} onChange={(e) => setPriority(e.target.value)} className={inp} style={inpStyle}>
                  {['Low', 'Normal', 'Urgent'].map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </div>
            </label>
            <label className="text-[12px] sm:col-span-3" style={{ color: 'var(--muted)' }}>
              Remarks
              <div className="mt-1"><textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} className={inp} style={inpStyle} /></div>
            </label>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={dq}
              onChange={(e) => setDq(e.target.value)}
              placeholder="Filter BOQ items"
              className={inp}
              style={{ ...inpStyle, flex: 1, minWidth: 160 }}
            />
            {/* Dynamic filters: options come from the items themselves, so a
                value appears only while some item actually carries it. */}
            <select
              value={fNo}
              onChange={(e) => setFNo(e.target.value)}
              aria-label="Filter by BOQ number"
              className={inp}
              style={{ ...inpStyle, maxWidth: 150 }}
            >
              <option value="">BOQ no: All</option>
              {noOpts.map((v) => (
                <option key={v} value={v}>BOQ no: {v}</option>
              ))}
            </select>
            <select
              value={fProject}
              onChange={(e) => setFProject(e.target.value)}
              aria-label="Filter by project"
              className={inp}
              style={{ ...inpStyle, maxWidth: 170 }}
            >
              <option value="">Project: All</option>
              {projOpts.map((id) => (
                <option key={id} value={id}>Project: {projectNames[id] ?? id.slice(0, 6)}</option>
              ))}
            </select>
            <select
              value={fIndent}
              onChange={(e) => setFIndent(e.target.value)}
              aria-label="Filter by PR / indent"
              className={inp}
              style={{ ...inpStyle, maxWidth: 150 }}
            >
              <option value="">PR / Indents: All</option>
              {indentOpts.map((v) => (
                <option key={v} value={v}>PR: {v}</option>
              ))}
            </select>
            <span className="whitespace-nowrap text-[12px]" style={{ color: 'var(--muted)' }}>
              {nSel} item{nSel === 1 ? '' : 's'} selected{money ? ` · value ₹${inr(total)}` : ''}
            </span>
          </div>

          <div className="mt-2 max-h-[38vh] overflow-auto rounded" style={{ border: '1px solid var(--line)' }}>
            <table className="w-full border-collapse text-[12.5px]">
              <thead style={{ background: 'var(--panel-2)' }}>
                <tr>
                  {(money
                    ? ['Item no', 'Description', 'Unit', 'BOQ qty', 'Balance', 'Indent qty', 'Amount']
                    : ['Item no', 'Description', 'Unit', 'BOQ qty', 'Balance', 'Indent qty']
                  ).map((h, i) => (
                    <th
                      key={i}
                      className="px-2 py-1 text-[11px] font-semibold"
                      style={{
                        border: '1px solid var(--line)',
                        color: 'var(--muted)',
                        textAlign: i >= 3 ? 'right' : 'left',
                        textTransform: 'uppercase',
                        letterSpacing: '.04em',
                      }}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.length === 0 ? (
                  <tr>
                    <td colSpan={money ? 7 : 6} className="px-3 py-6 text-center" style={{ color: 'var(--muted)' }}>
                      {boq.length === 0 ? 'Add BOQ items first.' : 'No items match the filter.'}
                    </td>
                  </tr>
                ) : (
                  shown.map((b) => {
                    const isCap = capped(b);
                    const hasQ = hasBidQty(b);
                    // A line with an amount and no BOQ qty is a lump sum: one
                    // unit, priced at the line's whole amount. The break-even
                    // here is "does it have money", never "does it have a qty".
                    const lump = isLumpSum(b);
                    const bal = balanceOf(b);
                    const v = q[b.ref] ?? '';
                    const over = isCap && Number(v) > bal + 1e-9;
                    return (
                      <tr key={b.id}>
                        <td className="num px-2 py-1.5" style={{ border: '1px solid var(--line)', color: 'var(--muted)' }}>{b.ref}</td>
                        <td className="px-2 py-1.5" style={{ border: '1px solid var(--line)' }}>{String(b.data.description ?? '')}</td>
                        <td className="px-2 py-1.5" style={{ border: '1px solid var(--line)' }}>{String(b.data.unit ?? '')}</td>
                        <td className="num px-2 py-1.5 text-right" style={{ border: '1px solid var(--line)' }}>
                          <span title={lump ? 'Lump-sum line: no BOQ qty, so it carries one unit priced at the whole amount.' : 'BOQ qty'}>
                            {hasQ ? qtyf(Number(b.data.quantity) || 0) : lump ? 'lump sum' : '—'}
                          </span>
                        </td>
                        <td className="num px-2 py-1.5 text-right" style={{ border: '1px solid var(--line)', color: isCap && bal < 0 ? 'var(--danger)' : undefined }} title="Balance">
                          {isCap ? qtyf(bal) : '—'}
                        </td>
                        <td className="px-2 py-1.5" style={{ border: '1px solid var(--line)' }}>
                          <input
                            inputMode="decimal"
                            value={v}
                            onChange={(e) => setQ((s) => ({ ...s, [b.ref]: e.target.value }))}
                            className="num w-[90px] rounded px-1.5 py-1 text-right text-[12.5px]"
                            style={{
                              border: `1px solid ${over ? 'var(--danger)' : 'var(--line)'}`,
                              background: 'var(--panel)',
                              color: over ? 'var(--danger)' : undefined,
                            }}
                          />
                        </td>
                        {/* Auto amount: indent qty times the BOQ rate. The live
                            total above and the saved est value follow it. */}
                        {money ? (
                        <td className="num px-2 py-1.5 text-right" style={{ border: '1px solid var(--line)' }}>
                          {Number(v) > 0 ? inr(Number(v) * rateOf(b.ref)) : '—'}
                        </td>
                        ) : null}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <p className="mt-2 min-h-[16px] text-[12.5px]" style={{ color: err ? 'var(--danger)' : 'var(--muted)' }}>
            {err ||
              (money
                ? 'Amounts calculate from the BOQ rate as you type — enter a quantity and the value follows. Quantities are checked against the BOQ balance, so you cannot indent more than was bid. A “lump sum” line has no BOQ qty: it counts as one unit, priced at the whole line amount.'
                : 'Quantities are checked against the BOQ balance, so you cannot indent more than was bid. Rates and amounts are not shown in the Execution view — the Commercial view carries them.') ||
              ''}
          </p>

          <div className="mt-2 flex justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={busy} onClick={() => void save()}>
              {busy ? 'Saving…' : 'Save indent'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
