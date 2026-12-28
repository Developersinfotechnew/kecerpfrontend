'use client';

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

import { inr, linesOf, qtyf, useMoney } from '@/components/IndentDialog';
import { Button } from '@/components/ui';
import { isLumpSum, lineRate, lineUnits } from '@/lib/boq-price';
import type { RecordRow } from '@/lib/types';

/**
 * The shared RFQ form's body: the head fields plus the item table with its
 * filter box and the quantity column for each BOQ item (client spec 4.1).
 * All three start paths — New RFQ, RFQ from BOQ, RFQ from an indent — land
 * on this same form, so the quantities are one source of truth. Used by
 * both the BOQ Indent Desk (`/epc/boq-indent`) and the RFQ Module
 * screen (`/epc/rfq`).
 */
export interface RfqSupplierRow {
  name: string;
  contact: string;
  phone: string;
  /** The supplier's email id: typed per row, printed on the RFQ sheet. */
  email: string;
}

export interface RfqTermRow {
  pay: string;
  days: string;
  valid: string;
  gst: string;
  freight: string;
}

/** The desk's default "Terms printed on the RFQ" text. */
export const RFQ_DEFAULT_TERMS = 'Rates inclusive of delivery at site. GST extra as applicable. Quotation valid for 30 days.';

/**
 * Indent-quantity vs RFQ-quantity check.
 *
 * When an RFQ carries a PR / indent reference, its lines that belong to that
 * indent may not ask for more than the indent's outstanding quantity —
 * the indent's original quantity minus the total already asked by the other
 * active RFQs against the same indent. Closed / cancelled RFQs release
 * their quantity back to the indent, so they do not count as coverage.
 * The page-level save handlers call this before persisting; the backend
 * repeats the same rule on every write so no client can over-commit an
 * indent by talking to the API directly.
 */
const RFQ_INACTIVE_STATUSES = new Set(['Closed', 'Cancelled']);

/**
 * Indent-quantity tracking for one linked indent: the original indent
 * quantity per item, what the other active RFQs against the same indent
 * already ask for, and the outstanding (= original − covered) the new RFQ
 * may still draw on.
 */
export interface RfqIndentQty {
  /** The indent reference (its register ref or PR no) the RFQ is linked to. */
  indentRef: string;
  /** The indent's PR no, for display. */
  prNo: string;
  /** The original indent quantity, per BOQ item. */
  original: Map<string, number>;
  /** Total quantity already asked by the OTHER active RFQs on this indent,
   *  per BOQ item. The edited RFQ's own lines are excluded. */
  covered: Map<string, number>;
  /** outstanding = original − covered, clamped at 0, per BOQ item. */
  outstanding: Map<string, number>;
}

/**
 * Build the tracking for the indent a PR / indent reference links to, or
 * null when there is no link, no live indent row, or the indent carries no
 * items (in which case the form shows the plain BOQ-balance view).
 */
export function computeIndentQty(opts: {
  indents: RecordRow[];
  rfqs: RecordRow[];
  prRef: string;
  /** The RFQ being edited — its own lines do not count as coverage. */
  selfId?: string;
}): RfqIndentQty | null {
  const ref = opts.prRef.trim();
  if (!ref) return null;
  const indent = opts.indents.find((i) => i.ref === ref || String(i.data.prNo ?? '').trim() === ref);
  if (!indent) return null;
  const original = new Map<string, number>();
  for (const l of linesOf(indent)) original.set(l.boqRef, (original.get(l.boqRef) ?? 0) + l.qty);
  if (original.size === 0) return null;
  // Coverage: everything the other active RFQs against the same indent
  // already ask for. A Closed / Cancelled RFQ released its quantity back to
  // the indent, so it does not count.
  const covered = new Map<string, number>();
  for (const r of opts.rfqs) {
    if (opts.selfId && r.id === opts.selfId) continue;
    if (RFQ_INACTIVE_STATUSES.has(String(r.data.status ?? ''))) continue;
    if (String(r.data.prRef ?? '').trim() !== ref) continue;
    for (const l of linesOf(r)) {
      if (original.has(l.boqRef)) covered.set(l.boqRef, (covered.get(l.boqRef) ?? 0) + l.qty);
    }
  }
  const outstanding = new Map<string, number>();
  for (const [k, v] of original) outstanding.set(k, Math.max(0, v - (covered.get(k) ?? 0)));
  return { indentRef: ref, prNo: String(indent.data.prNo ?? '').trim() || indent.ref, original, covered, outstanding };
}

export interface RfqIndentQtyCheck {
  /** The RFQ lines being saved, qty already resolved to numbers. */
  lines: Array<{ boqRef: string; qty: number }>;
  /** The PR / indent reference the RFQ is raised against (may be blank). */
  prRef: string;
  /** The live indent register rows. */
  indents: RecordRow[];
  /** All RFQ register rows (the caller's already-loaded list). */
  rfqs: RecordRow[];
  /** The RFQ being edited: its own lines do not count against itself. */
  selfId?: string;
}

/**
 * Frontend save guard, the mirror of the backend's indent-quantity check:
 * an error string when any line exceeds the indent's outstanding quantity,
 * otherwise ''. A blank prRef or an indent without items leaves the RFQ
 * uncapped (the BOQ balance view still applies).
 */
export function checkRfqIndentQty({ lines, prRef, indents, rfqs, selfId }: RfqIndentQtyCheck): string {
  const iq = computeIndentQty({ indents, rfqs, prRef, selfId });
  if (!iq) return '';
  for (const l of lines) {
    const o = iq.outstanding.get(l.boqRef); // undefined: item not on this indent
    if (o === undefined) continue;
    if (l.qty > o + 1e-9) {
      const c = iq.covered.get(l.boqRef) ?? 0;
      return `Item ${l.boqRef}: RFQ qty ${qtyf(l.qty)} exceeds the outstanding indent qty of ${qtyf(o)} (indent ${iq.prNo}: original ${qtyf(o + c)}, already ${qtyf(c)} in other active RFQs).`;
    }
  }
  return '';
}

export function RfqFormBody({
  existing,
  boq,
  indented,
  item, setItem,
  prRef, setPrRef,
  remarks, setRemarks,
  lines, setLines,
  filter, setFilter,
  nSel, total,
  err,
  suppliers, setSuppliers,
  terms, setTerms,
  rfqDate, setRfqDate,
  deliverySite, setDeliverySite,
  subject, setSubject,
  rfqTerms, setRfqTerms,
  sourceNote,
  vendorMasters,
  indents,
  rfqs,
}: {
  existing: RecordRow | 'new';
  boq: RecordRow[];
  indented: Map<string, number>;
  item: string; setItem: (v: string) => void;
  prRef: string; setPrRef: (v: string) => void;
  remarks: string; setRemarks: (v: string) => void;
  lines: Record<string, string>;
  setLines: (v: Record<string, string>) => void;
  filter: string; setFilter: (v: string) => void;
  nSel: number;
  total: number;
  err: string;
  /** Invited suppliers of the RFQ — the columns the comparative statement
   *  builds its grids from. Optional: screens that don't carry them yet
   *  simply don't render the section. */
  suppliers?: RfqSupplierRow[];
  setSuppliers?: (v: RfqSupplierRow[]) => void;
  /** Quote terms keyed by supplier name (the commercial ranking's inputs). */
  terms?: Record<string, RfqTermRow>;
  setTerms?: (v: Record<string, RfqTermRow>) => void;
  /** The desk's New RFQ dialog head: date, delivery site, subject and the
   *  terms printed on the RFQ. Each renders only when its setter is passed,
   *  so the three existing call sites keep working unchanged. */
  rfqDate?: string; setRfqDate?: (v: string) => void;
  deliverySite?: string; setDeliverySite?: (v: string) => void;
  subject?: string; setSubject?: (v: string) => void;
  rfqTerms?: string; setRfqTerms?: (v: string) => void;
  /** One-line note of what the RFQ was raised from (BOQ balances, an indent). */
  sourceNote?: string;
  /** Vendor master rows; the "Vendors invited" picker's options come from here. */
  vendorMasters?: RecordRow[];
  /** List of indent records for the PR / indent reference dropdown. */
  indents?: RecordRow[];
  /** All RFQ register rows: the form derives the linked indent's
   *  outstanding quantity from them (the OTHER active RFQs on the same
   *  indent are the coverage). */
  rfqs?: RecordRow[];
}) {
  // Execution lens of the BOQ Indent Desk: rates, est. amounts and the
  // footer value are masked; the Commercial lens (and every screen without
  // the provider) keeps them.
  const money = useMoney();
  const inp = 'mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none';
  const inpStyle: CSSProperties = { border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' };

  // Same balance rule as the indent dialog: the RFQ asks quotes for what is
  // still un-indented. Editing an existing RFQ gives its own lines back.
  const myOwn = (() => {
    const m = new Map<string, number>();
    for (const l of existing !== 'new' ? linesOf(existing) : []) m.set(l.boqRef, l.qty);
    return m;
  })();
  // Linked-indent view: when this RFQ is raised against an indent, the
  // Balance column is the indent's outstanding quantity — the original
  // indent qty minus what the other active RFQs on the same indent already
  // ask for (the RFQ's own lines stay editable up to it). Unlinked RFQs
  // keep the plain BOQ balance.
  const indentCapOf = (b: RecordRow): number | null =>
    indentOut ? indentOut.outstanding.get(b.ref) ?? null : null;
  const balanceOf = (b: RecordRow): number => {
    const cap = indentCapOf(b);
    if (cap !== null) return cap + (myOwn.get(b.ref) ?? 0);
    return lineUnits(b) - (indented.get(b.ref) ?? 0) + (myOwn.get(b.ref) ?? 0);
  };
  /** The indent's original quantity for the linked item, or null when the
   *  item is not on the linked indent (the Indent qty column shows '—'). */
  const indentOrigOf = (b: RecordRow): number | null =>
    indentOut ? indentOut.original.get(b.ref) ?? null : null;

  // Indent vs RFQ quantity tracking: when this form is linked to an indent
  // (the PR / indent reference), the item table gains its original indent
  // quantity and the outstanding — original minus what the OTHER active
  // RFQs on the same indent already ask for. Closing or cancelling one of
  // those RFQs frees its quantity, so the figures are recomputed from the
  // live registers on every open; the RFQ quantity is capped at the
  // outstanding on save (the backend repeats the check on every write).
  const indentOut = useMemo(
    () =>
      prRef.trim()
        ? computeIndentQty({ indents: indents ?? [], rfqs: rfqs ?? [], prRef, selfId: existing !== 'new' ? existing.id : undefined })
        : null,
    [prRef, indents, rfqs, existing],
  );
  // The linked indent's headline figures: original quantity, what the other
  // active RFQs on it already ask for, and the outstanding left for this
  // one — shown above the item table (requirement 8).
  const indentTotals = useMemo(() => {
    if (!indentOut) return null;
    const sum = (m: Map<string, number>): number => {
      let s = 0;
      for (const v of m.values()) s += v;
      return s;
    };
    return { original: sum(indentOut.original), covered: sum(indentOut.covered), outstanding: sum(indentOut.outstanding) };
  }, [indentOut]);

  // The hard cap per item — the number the save guard (checkRfqIndentQty)
  // enforces, so the "Max qty" column always matches what will actually pass.
  // When the form is linked to an indent, an item on that indent is capped at
  // the indent's outstanding (original minus the other active RFQs); an item
  // the indent does not carry, and every RFQ not linked to an indent, falls
  // back to the plain BOQ remaining balance.
  const maxOf = (b: RecordRow): number => {
    const cap = indentOut?.outstanding.get(b.ref);
    if (cap !== undefined) return cap;
    return lineUnits(b) - (indented.get(b.ref) ?? 0);
  };

  // Type-ahead picking: the filter box doubles as the picker. While it is
  // focused and has text, a dropdown lists the matching BOQ items; picking
  // one adds it to the RFQ at its live balance (a lump sum that still has
  // its unit adds at 1). The table below always shows the same matches, so
  // the picked quantity stays visible and editable.
  const [pickOpen, setPickOpen] = useState(false);
  // The pick has to look like a pick: the select is pinned to "" otherwise,
  // so choosing an item snapped straight back to the placeholder and read as
  // "not working" even though the line landed in the item table below. The
  // chosen ref now stays displayed while its line is on the RFQ.
  const [pickedRef, setPickedRef] = useState('');
  const pickedShown = pickedRef !== '' && pickedRef in lines ? pickedRef : '';

  // "Vendors invited" is the supplier rows' names — one list, two editors.
  // The dropdown writes the same supplier rows the table below edits, so a
  // vendor picked here shows its contact/phone in the table and vice versa.
  const invitedNames = (suppliers ?? []).map((s) => s.name.trim()).filter(Boolean);
  const vendorByName = new Map<string, RecordRow>();
  for (const v of vendorMasters ?? []) {
    const n = String(v.data?.vendor ?? '').trim();
    if (n) vendorByName.set(n, v);
  }
  const vendorOptions = [...vendorByName.keys()].sort((a, b) => a.localeCompare(b));
  // The vendor picker is a click-to-open dropdown (checkbox rows) — a
  // `multiple` <select> stays painted open at size>1, so the list hung below
  // the label whether or not anything was clicked.
  const [vendorOpen, setVendorOpen] = useState(false);
  const vendorBoxRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!vendorOpen) return;
    function onDocDown(e: MouseEvent) {
      if (vendorBoxRef.current && !vendorBoxRef.current.contains(e.target as Node)) setVendorOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setVendorOpen(false);
    }
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [vendorOpen]);
  function toggleVendor(n: string): void {
    const cur = invitedNames;
    setInvited(cur.includes(n) ? cur.filter((x) => x !== n) : [...cur, n]);
  }
  function setInvited(names: string[]): void {
    if (!setSuppliers) return;
    const cur = suppliers ?? [];
    const wanted = new Set(names);
    // Keep the rows already there (their typed contact/phone/email), drop
    // the unchecked ones, then append the newly picked vendors from master.
    const next = cur.filter((s) => s.name.trim() !== '' && wanted.has(s.name.trim()));
    for (const n of names) {
      if (next.some((s) => s.name.trim() === n)) continue;
      const vm = vendorByName.get(n);
      next.push({
        name: n,
        contact: String(vm?.data?.contact ?? ''),
        phone: String(vm?.data?.phone ?? ''),
        email: String(vm?.data?.email ?? ''),
      });
    }
    setSuppliers(next);
  }

  const f = filter.trim().toLowerCase();
  const shown = !f ? boq : boq.filter((b) =>
    (String(b.ref) + ' ' + String(b.data.description ?? '')).toLowerCase().includes(f),
  );
  const pickMatches = useMemo(() => {
    if (!f) return [];
    // Items not yet on the RFQ first — they are the ones the picker adds;
    // the rest stay reachable for a quantity change.
    const open = shown.filter((b) => !(b.ref in lines));
    const rest = shown.filter((b) => b.ref in lines);
    return [...open, ...rest].slice(0, 8);
  }, [f, shown, lines]);

  function pickAdd(b: RecordRow): void {
    // Default the line to what is still outstanding (the balance column):
    // when the form is linked to an indent that is the indent's remaining
    // quantity, otherwise what is still un-indented from the BOQ. A line
    // with nothing left still adds at 1 so the operator can say something
    // explicit in the cell.
    const bal = balanceOf(b);
    setLines({ ...lines, [b.ref]: String(bal > 0 ? bal : 1) });
    setPickOpen(false);
  }

  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          RFQ no
          <input className={inp} style={inpStyle} value={item} onChange={(e) => setItem(e.target.value)} placeholder="RF-2026-001" />
        </label>
        {rfqDate !== undefined && setRfqDate ? (
          <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
            Date
            {/* The desk's dd-mm-yyyy: plain text, stored and printed as typed. */}
            <input className={inp} style={inpStyle} value={rfqDate} onChange={(e) => setRfqDate(e.target.value)} placeholder="dd-mm-yyyy" />
          </label>
        ) : null}
        {deliverySite !== undefined && setDeliverySite ? (
          <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
            Delivery site
            <input className={inp} style={inpStyle} value={deliverySite} onChange={(e) => setDeliverySite(e.target.value)} />
          </label>
        ) : null}
        {subject !== undefined && setSubject ? (
          <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
            Subject
            <input className={inp} style={inpStyle} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Quotation for BOQ materials" />
          </label>
        ) : null}
        {rfqTerms !== undefined && setRfqTerms ? (
          <label className="text-[12px] sm:col-span-2" style={{ color: 'var(--muted)' }}>
            Terms printed on the RFQ
            <textarea className={inp} style={inpStyle} rows={2} value={rfqTerms} onChange={(e) => setRfqTerms(e.target.value)} />
          </label>
        ) : null}
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Approved BOQ item
          <select
            className={inp}
            style={inpStyle}
            value={pickedShown}
            onChange={(e) => {
              const ref = e.target.value;
              setPickedRef(ref);
              if (!ref) return;
              const b = boq.find((x) => x.ref === ref);
              if (!b) return;
              const bal = balanceOf(b);
              setLines({ ...lines, [b.ref]: String(bal > 0 ? bal : 1) });
              setFilter('');
              setPickOpen(false);
            }}
          >
            <option value="">— select an approved BOQ item —</option>
            {(() => {
              // The picker is never dead: approved / committed items are
              // listed first; when the register holds none (a fresh BOQ is
              // all Pending-approval rows) it falls back to the full list so
              // the operator can still start the RFQ, with the status
              // spelled out on the option.
              const statusOf = (b: RecordRow) => String(b.data.status ?? '').trim();
              const approved = boq.filter((b) => ['Approved', 'PR raised', 'PO raised'].includes(statusOf(b)));
              const pool = (approved.length > 0 ? approved : boq).slice().sort((a, b) => a.ref.localeCompare(b.ref));
              return pool.map((b) => (
                <option key={b.id} value={b.ref}>
                  {b.ref} · {String(b.data.description ?? '')} · bal {lineUnits(b) - (indented.get(b.ref) ?? 0) + (myOwn.get(b.ref) ?? 0)}{statusOf(b) ? ` · ${statusOf(b)}` : ''}
                </option>
              ));
            })()}
          </select>
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          PR / indent reference
          <select className={inp} style={inpStyle} value={prRef} onChange={(e) => setPrRef(e.target.value)}>
            <option value="">— select an indent —</option>
            {(indents ?? []).length === 0 ? (
              <option value="" disabled>No indents yet — raise one on the Indents tab first</option>
            ) : (
              (indents ?? []).map((ind) => (
                <option key={ind.id} value={ind.ref}>
                  {ind.ref} · {String(ind.data.description ?? '').trim() || 'Indent'}
                </option>
              ))
            )}
          </select>
        </label>
        {setSuppliers ? (
          <div className="text-[12px] sm:col-span-2" style={{ color: 'var(--muted)' }}>
            <span className="block">Vendors invited</span>
            {vendorOptions.length > 0 ? (
              <>
                <div ref={vendorBoxRef} className="relative mt-1">
                  <button
                    type="button"
                    className="flex w-full items-center justify-between gap-2 rounded px-2.5 py-[6px] text-left text-[13px] outline-none"
                    style={{ ...inpStyle, cursor: 'pointer' }}
                    aria-haspopup="listbox"
                    aria-expanded={vendorOpen}
                    onClick={() => setVendorOpen((o) => !o)}
                  >
                    <span
                      className="truncate text-[13px]"
                      style={{ color: invitedNames.length > 0 ? 'var(--text)' : 'var(--muted)' }}
                    >
                      {invitedNames.length > 0
                        ? invitedNames.length <= 2
                          ? invitedNames.join(', ')
                          : `${invitedNames.length} vendors selected`
                        : '— select vendors —'}
                    </span>
                    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" className="flex-none" aria-hidden="true" style={{ transform: vendorOpen ? 'rotate(180deg)' : 'none', transition: 'transform .15s ease' }}>
                      <path d="M2.5 4.25 6 7.75l3.5-3.5" stroke="var(--muted)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                  {vendorOpen ? (
                    <div
                      role="listbox"
                      aria-multiselectable="true"
                      className="absolute left-0 right-0 z-30 mt-1 max-h-64 overflow-y-auto rounded py-1 shadow-lg"
                      style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
                    >
                      {vendorOptions.map((n) => {
                        const on = invitedNames.includes(n);
                        const cat = vendorByName.get(n)?.data?.category ? String(vendorByName.get(n)?.data?.category) : '';
                        return (
                          <button
                            key={n}
                            type="button"
                            role="option"
                            aria-selected={on}
                            className="flex w-full items-center gap-2 px-2.5 py-[5px] text-left text-[13px]"
                            style={{ background: on ? 'var(--panel-2)' : 'transparent', color: 'var(--text)', cursor: 'pointer' }}
                            onMouseEnter={(e) => { if (!on) e.currentTarget.style.background = 'var(--panel-2)'; }}
                            onMouseLeave={(e) => { if (!on) e.currentTarget.style.background = 'transparent'; }}
                            onClick={() => toggleVendor(n)}
                          >
                            <span
                              aria-hidden="true"
                              className="flex h-3.5 w-3.5 flex-none items-center justify-center rounded-[3px] text-[10px] leading-none"
                              style={{ border: '1px solid ' + (on ? 'var(--accent)' : 'var(--line)'), background: on ? 'var(--accent)' : 'transparent', color: '#fff' }}
                            >
                              {on ? '✓' : ''}
                            </span>
                            <span className="truncate">
                              {n}
                              {cat ? <span style={{ color: 'var(--muted)' }}> · {cat}</span> : null}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
                <span className="mt-0.5 block text-[11px]" style={{ color: 'var(--muted)' }}>
                  From the Vendor master. Tick the vendors to invite — the chosen vendors fill the Suppliers invited table below.
                </span>
              </>
            ) : (
              <span
                className="mt-1 block rounded px-2.5 py-[6px] text-[12.5px]"
                style={{ border: '1px dashed var(--line)', color: 'var(--muted)' }}
              >
                No vendors in the Vendor master yet. Add them under Registers → Vendor master, or type them in the Suppliers invited table below.
              </span>
            )}
          </div>
        ) : null}
        <label className="text-[12px] sm:col-span-2" style={{ color: 'var(--muted)' }}>
          Remarks
          <textarea className={inp} style={inpStyle} rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
        </label>
        {sourceNote ? (
          <p className="col-span-full m-0 text-[12px]" style={{ color: 'var(--muted)' }}>{sourceNote}</p>
        ) : null}
        {indentOut && indentTotals ? (
          <p className="col-span-full m-0 text-[12px]" style={{ color: 'var(--muted)' }}>
            <span style={{ color: 'var(--text)' }}>
              Indent {indentOut.prNo}: original {qtyf(indentTotals.original)}
            </span>{' '}
            · {qtyf(indentTotals.covered)} in other active RFQs · outstanding{' '}
            <span style={{ color: indentTotals.outstanding === 0 ? 'var(--danger)' : 'var(--text)' }}>
              {qtyf(indentTotals.outstanding)}
            </span>{' '}
            left — an item may not be asked for more than its outstanding quantity.
          </p>
        ) : null}
      </div>

      {suppliers && setSuppliers ? (
        <div className="mt-4">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[12px] font-medium" style={{ color: 'var(--muted)' }}>
              Suppliers invited
            </span>
            <Button variant="small" onClick={() => setSuppliers([...suppliers, { name: '', contact: '', phone: '', email: '' }])}>
              Add supplier
            </Button>
          </div>
          {suppliers.length === 0 ? (
            <p className="m-0 text-[12px]" style={{ color: 'var(--muted)' }}>
              No suppliers yet. Pick vendors above or add them here. The comparative statement builds its comparison grid from these names.
            </p>
          ) : (
            <div className="overflow-x-auto rounded" style={{ border: '1px solid var(--line)' }}>
              <table className="w-full border-collapse text-[12.5px]">
                <thead style={{ background: 'var(--panel-2)' }}>
                  <tr>
                    {['Supplier name', 'Contact person', 'Phone', 'Email'].map((h) => (
                      <th key={h} className="px-2 py-1 text-left text-[11px] font-semibold uppercase" style={{ border: '1px solid var(--line)', color: 'var(--muted)', letterSpacing: '.04em' }}>{h}</th>
                    ))}
                    <th className="w-10 px-1 py-1" style={{ border: '1px solid var(--line)' }} />
                  </tr>
                </thead>
                <tbody>
                  {suppliers.map((s, i) => (
                    <tr key={i}>
                      <td className="px-1.5 py-1" style={{ border: '1px solid var(--line)' }}>
                        <input
                          className="w-full min-w-[160px] bg-transparent outline-none"
                          value={s.name}
                          placeholder="Supplier name"
                          onChange={(e) => setSuppliers(suppliers.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                        />
                      </td>
                      <td className="px-1.5 py-1" style={{ border: '1px solid var(--line)' }}>
                        <input
                          className="w-full min-w-[130px] bg-transparent outline-none"
                          value={s.contact}
                          onChange={(e) => setSuppliers(suppliers.map((x, j) => (j === i ? { ...x, contact: e.target.value } : x)))}
                        />
                      </td>
                      <td className="px-1.5 py-1" style={{ border: '1px solid var(--line)' }}>
                        <input
                          className="w-full min-w-[110px] bg-transparent outline-none"
                          value={s.phone}
                          onChange={(e) => setSuppliers(suppliers.map((x, j) => (j === i ? { ...x, phone: e.target.value } : x)))}
                        />
                      </td>
                      <td className="px-1.5 py-1" style={{ border: '1px solid var(--line)' }}>
                        <input
                          className="w-full min-w-[150px] bg-transparent outline-none"
                          value={s.email ?? ''}
                          placeholder="email id"
                          onChange={(e) => setSuppliers(suppliers.map((x, j) => (j === i ? { ...x, email: e.target.value } : x)))}
                        />
                      </td>
                      <td className="px-1 py-1 text-center" style={{ border: '1px solid var(--line)' }}>
                        <button
                          type="button"
                          className="text-[12px]"
                          style={{ background: 'none', border: 'none', color: 'var(--danger)', cursor: 'pointer' }}
                          onClick={() => setSuppliers(suppliers.filter((_, j) => j !== i))}
                          aria-label="Remove supplier"
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {terms && setTerms ? (
            <div className="mt-3">
              <p className="m-0 text-[12px]" style={{ color: 'var(--muted)' }}>
                Quote terms per supplier — GST % and freight feed the landed ranking; payment, delivery and validity print on the statements.
              </p>
              {suppliers.length > 0 ? (
                <div className="mt-2 overflow-x-auto rounded" style={{ border: '1px solid var(--line)' }}>
                  <table className="w-full border-collapse text-[12.5px]">
                    <thead style={{ background: 'var(--panel-2)' }}>
                      <tr>
                        {(money
                          ? ['Supplier', 'Payment terms', 'Delivery (days)', 'Validity (days)', 'GST (%)', 'Freight & other (₹)']
                          : ['Supplier', 'Payment terms', 'Delivery (days)', 'Validity (days)', 'GST (%)']
                        ).map((h) => (
                          <th key={h} className="px-2 py-1 text-left text-[11px] font-semibold uppercase" style={{ border: '1px solid var(--line)', color: 'var(--muted)', letterSpacing: '.04em' }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {suppliers
                        .filter((s) => s.name.trim() !== '')
                        .map((s) => {
                          const t = terms[s.name] ?? { pay: '', days: '', valid: '', gst: '', freight: '' };
                          const setT = (k: keyof RfqTermRow) => (val: string) =>
                            setTerms({ ...terms, [s.name]: { ...t, [k]: val } });
                          return (
                            <tr key={s.name}>
                              <td className="px-2 py-1 font-medium" style={{ border: '1px solid var(--line)' }}>{s.name}</td>
                              {(money
                                ? (['pay', 'days', 'valid', 'gst', 'freight'] as const)
                                : (['pay', 'days', 'valid', 'gst'] as const)
                              ).map((k) => (
                                <td key={k} className="px-1.5 py-1" style={{ border: '1px solid var(--line)' }}>
                                  <input
                                    inputMode={k === 'pay' ? undefined : 'decimal'}
                                    className="num w-[100px] bg-transparent outline-none"
                                    style={k === 'pay' ? { width: '100%', minWidth: 120, textAlign: 'left' } : undefined}
                                    value={t[k]}
                                    onChange={(e) => setT(k)(e.target.value)}
                                  />
                                </td>
                              ))}
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="mt-4 flex items-center gap-2">
        <div style={{ flex: 1, position: 'relative' }}>
          <input
            type="search"
            value={filter}
            onChange={(e) => { setFilter(e.target.value); setPickOpen(true); }}
            onFocus={() => setPickOpen(true)}
            onBlur={() => setTimeout(() => setPickOpen(false), 150)}
            placeholder="Filter or search BOQ items — pick one to add it"
            className={inp}
            style={{ ...inpStyle, flex: 1, marginTop: 0 }}
          />
          {pickOpen && pickMatches.length > 0 ? (
            <div
              style={{
                position: 'absolute',
                top: '100%',
                left: 0,
                right: 0,
                zIndex: 30,
                background: 'var(--panel)',
                border: '1px solid var(--line)',
                borderTop: 'none',
                borderRadius: '0 0 6px 6px',
                maxHeight: 220,
                overflowY: 'auto',
                boxShadow: '0 4px 10px rgba(0,0,0,.12)',
              }}
            >
              {pickMatches.map((b) => {
                const inLines = b.ref in lines;
                return (
                  <button
                    key={b.id}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pickAdd(b)}
                    className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[12.5px]"
                    style={{
                      border: 'none',
                      borderLeft: '3px solid ' + (inLines ? 'var(--accent)' : 'transparent'),
                      background: inLines ? 'var(--panel-2)' : 'var(--panel)',
                      color: 'var(--text)',
                      cursor: 'pointer',
                      borderBottom: '1px solid var(--line)',
                    }}
                  >
                    <span className="num shrink-0 text-[11.5px]" style={{ color: 'var(--muted)' }}>{b.ref}</span>
                    <span className="truncate flex-1">{String(b.data.description ?? '')}</span>
                    {inLines ? <span style={{ color: 'var(--accent)', fontWeight: 600 }}>on RFQ</span> : null}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
        <span className="whitespace-nowrap text-[12px]" style={{ color: 'var(--muted)' }}>
          {nSel} item{nSel === 1 ? '' : 's'}{money ? ` · value ₹${inr(total)}` : ''}
        </span>
      </div>

      <div className="mt-2 max-h-[38vh] overflow-auto rounded" style={{ border: '1px solid var(--line)' }}>
        <table className="w-full border-collapse text-[12.5px]">
          <thead style={{ background: 'var(--panel-2)' }}>
            <tr>
              {['Item no', 'Description', 'Unit', 'BOQ qty', 'Balance', 'Max qty', 'RFQ qty'].map((h, i) => (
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
                <td colSpan={7} className="px-3 py-6 text-center" style={{ color: 'var(--muted)' }}>
                  {boq.length === 0 ? 'Add BOQ items first.' : 'No items match the filter.'}
                </td>
              </tr>
            ) : (
              shown.map((b) => {
                const units = lineUnits(b);
                const bal = balanceOf(b);
                const mx = maxOf(b);
                const v = lines[b.ref] ?? '';
                // Linked to an indent: the hard cap is the outstanding, so
                // going past it is flagged. Not linked: the plain balance
                // (which gives an edited RFQ's own lines back) is the guide,
                // and an over-balance qty only warns — it still saves.
                const over = indentOut ? Number(v) > mx + 1e-9 : units > 0 && Number(v) > bal + 1e-9;
                return (
                  <tr key={b.id}>
                    <td className="num px-2 py-1.5" style={{ border: '1px solid var(--line)', color: 'var(--muted)' }}>{b.ref}</td>
                    <td className="px-2 py-1.5" style={{ border: '1px solid var(--line)' }}>{String(b.data.description ?? '')}</td>
                    <td className="px-2 py-1.5" style={{ border: '1px solid var(--line)' }}>{String(b.data.unit ?? '')}</td>
                    <td className="num px-2 py-1.5 text-right" style={{ border: '1px solid var(--line)' }}>
                      {isLumpSum(b) ? 'lump sum' : units > 0 ? qtyf(Number(b.data.quantity) || 0) : '—'}
                    </td>
                    <td className="num px-2 py-1.5 text-right" style={{ border: '1px solid var(--line)', color: units > 0 && bal < 0 ? 'var(--danger)' : undefined }}>
                      {units > 0 ? qtyf(bal) : '—'}
                    </td>
                    {/* The hard cap: a linked indent shows the outstanding (what
                        this RFQ may still draw on), otherwise the BOQ balance.
                        The red cell / save guard both key off this number. */}
                    <td className="num px-2 py-1.5 text-right" style={{ border: '1px solid var(--line)', color: 'var(--muted)' }}>
                      {qtyf(mx)}
                    </td>
                    <td className="px-2 py-1.5" style={{ border: '1px solid var(--line)' }}>
                      <input
                        inputMode="decimal"
                        value={v}
                        onChange={(e) => setLines({ ...lines, [b.ref]: e.target.value })}
                        className="num w-[90px] rounded px-1.5 py-1 text-right text-[12.5px]"
                        style={{
                          border: `1px solid ${over ? 'var(--danger)' : 'var(--line)'}`,
                          background: 'var(--panel)',
                          color: over ? 'var(--danger)' : undefined,
                        }}
                      />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <p className="mt-2 min-h-[16px] text-[12.5px]" style={{ color: err ? 'var(--danger)' : 'var(--muted)' }}>
        {err || 'Save needs an RFQ number and at least one item with a quantity above zero. The Max qty column is the most you can raise per item — against a linked indent it is that indent\u2019s outstanding quantity, so do not exceed it; otherwise the BOQ balance (going over only warns, the RFQ can still go out).'}
      </p>
    </>
  );
}
