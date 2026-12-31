'use client';

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

import { linesOf, qtyf, useMoney } from '@/components/IndentDialog';
import { Button } from '@/components/ui';
import { isLumpSum, lineUnits } from '@/lib/boq-price';
import { uploads } from '@/lib/services';
import type { FileValue, RecordRow } from '@/lib/types';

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
  /** The supplier's GST number: recorded per invited supplier on the RFQ. */
  gst: string;
}

export interface RfqTermRow {
  pay: string;
  days: string;
  valid: string;
  gst: string;
  freight: string;
}

/**
 * Redesigned RFQ: one consolidated item row. Each row carries its OWN source —
 * an approved BOQ item (`source: 'boq'`), an approved indent
 * (`source: 'indent'`), or a direct / manual procurement requirement
 * (`source: 'manual'`) — so a single RFQ can mix items from several BOQs,
 * several indents and manual entries. `sourceRef` is the indent (PR) ref for
 * indent-sourced items; `itemCode` is the BOQ register ref the item covers
 * (blank for a pure manual entry). The quantity is capped on save only for
 * indent-sourced items (against the linked indent's outstanding), never for BOQ
 * balances or manual entries. No artificial cap on the number of items.
 */
export interface RfqItemRow {
  /** Source type: 'boq' | 'indent' | 'manual'. */
  source: string;
  /** The indent / PR reference, for indent-sourced items (blank otherwise). */
  sourceRef: string;
  /** The BOQ register ref the item covers (blank for a pure manual entry). */
  itemCode: string;
  description: string;
  specs: string;
  uom: string;
  qty: string;
  /** The item's outstanding balance / indent qty, informational hint. */
  availableBalance: string;
  /** Required delivery date, dd-mm-yyyy as typed (no ISO conversion). */
  deliveryDate: string;
  remarks: string;
}

/** A blank manual procurement item. */
export function blankRfqItem(): RfqItemRow {
  return {
    source: 'manual',
    sourceRef: '',
    itemCode: '',
    description: '',
    specs: '',
    uom: '',
    qty: '',
    availableBalance: '',
    deliveryDate: '',
    remarks: '',
  };
}

/** The desk's default "Terms printed on the RFQ" text. */
export const RFQ_DEFAULT_TERMS = 'Rates inclusive of delivery at site. GST extra as applicable. Quotation valid for 30 days.';

/** Human-readable attachment size for the file chips (0 / unknown reads '—'). */
function fmtFileSize(n: number | undefined): string {
  if (!n || !Number.isFinite(n) || n <= 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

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
  // already ask for, in both row shapes — the legacy head `prRef` + `lines`
  // (a reference may be the indent's register ref OR its PR no, so the match
  // accepts either) and the redesigned per-item `rfqItems` rows whose own
  // `source === 'indent'` names the indent they draw from. A Closed /
  // Cancelled RFQ released its quantity back to the indent, so it does not
  // count. Mirrors the backend's assertRfqIndentQty exactly.
  const ident = new Set([ref, String(indent.data.prNo ?? '').trim()].filter((v) => v !== ''));
  const matches = (v: string) => v !== '' && ident.has(v);
  const covered = new Map<string, number>();
  for (const r of opts.rfqs) {
    if (opts.selfId && r.id === opts.selfId) continue;
    if (RFQ_INACTIVE_STATUSES.has(String(r.data.status ?? ''))) continue;
    const claims: Array<{ boqRef: string; qty: number }> = [];
    const headRef = String(r.data.prRef ?? '').trim();
    if (headRef !== '' && matches(headRef)) claims.push(...linesOf(r));
    const rawItems = Array.isArray(r.data.rfqItems) ? r.data.rfqItems : [];
    for (const it of rawItems) {
      if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
      const row = it as Record<string, unknown>;
      if (String(row.source ?? '').trim() !== 'indent') continue;
      const sref = String(row.sourceRef ?? '').trim();
      if (!matches(sref)) continue;
      const code = String(row.itemCode ?? '').trim();
      if (code !== '') claims.push({ boqRef: code, qty: Number(row.qty) || 0 });
    }
    for (const c of claims) {
      if (original.has(c.boqRef)) covered.set(c.boqRef, (covered.get(c.boqRef) ?? 0) + c.qty);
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
  files,
  setFiles,
  filesUploadError,
  setFilesUploadError,
  items,
  setItems,
  project,
  setProject,
  projectOptions,
}: {
  existing: RecordRow | 'new';
  boq: RecordRow[];
  indented: Map<string, number>;
  item: string; setItem: (v: string) => void;
  prRef: string; setPrRef: (v: string) => void;
  remarks: string; setRemarks: (v: string) => void;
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
  /** Attachments riding on the RFQ (the register's `files` field). Optional,
   *  like the supplier props: a screen that doesn't pass them shows no
   *  upload section. */
  files?: FileValue[];
  setFiles?: (v: FileValue[]) => void;
  /** Upload failure text to show under the attachment section. */
  filesUploadError?: string;
  /** Clears / sets the section's last error — so a retry can replace it. */
  setFilesUploadError?: (v: string) => void;
  /**
   * Redesigned RFQ items (one consolidated table; each row carries its own
   * source — BOQ / indent / manual). When the section's setters are passed
   * the dynamic "RFQ items" block renders with an Add Item button and the
   * three-source picker; screens that don't pass them keep the legacy
   * single-BOQ-item table unchanged.
   */
  items?: RfqItemRow[];
  setItems?: (v: RfqItemRow[]) => void;
  /** The project the RFQ is scoped to (id; names come from the screen). */
  project?: string;
  setProject?: (v: string) => void;
  /** Project options for the scoping field, id → name. */
  projectOptions?: Record<string, string>;
}) {
  // Execution lens of the BOQ Indent Desk: rates, est. amounts and the
  // footer value are masked; the Commercial lens (and every screen without
  // the provider) keeps them.
  const money = useMoney();
  const inp = 'mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none';
  const inpStyle: CSSProperties = { border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' };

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
        gst: String(vm?.data?.gst ?? ''),
      });
    }
    setSuppliers(next);
  }

  // An opened RFQ's head prRef is kept only while the indent register still
  // holds a matching row: a reversed or deleted indent must not survive as a
  // dead head reference on save.
  useEffect(() => {
    const p = prRef.trim();
    if (p !== '' && !(indents ?? []).some((i) => i.ref === p)) setPrRef('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [indents]);

  /* Attachments: the register's `files` field. Descriptors, not bytes —
     each upload POSTs the file to the backend and stores its signed url;
     the save handler rides the array onto the RFQ row. */
  const [filesBusy, setFilesBusy] = useState(false);
  async function addFiles(fl: FileList | null): Promise<void> {
    if (!fl || fl.length === 0 || !setFiles) return;
    setFilesBusy(true);
    try {
      const next = [...(files ?? [])];
      for (const file of Array.from(fl)) {
        // The upload is only allowed where the user can create a row: the
        // register's own create permission, no separate grant to hand out.
        const d = await uploads.upload(file, 'procurement:create');
        next.push({ url: d.url, name: d.name, size: d.size, mimetype: d.mimetype });
      }
      setFiles(next);
      setFilesUploadError?.('');
    } catch (err) {
      // Files attached earlier are kept — only the failed batch is dropped;
      // the section below shows the reason.
      setFilesUploadError?.(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setFilesBusy(false);
    }
  }
  function dropFile(i: number): void {
    if (!setFiles) return;
    setFiles((files ?? []).filter((_, j) => j !== i));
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
            <Button variant="small" onClick={() => setSuppliers([...suppliers, { name: '', contact: '', phone: '', email: '', gst: '' }])}>
              Add supplier
            </Button>
          </div>
          {suppliers.length > 0 ? (
            <div className="overflow-x-auto rounded" style={{ border: '1px solid var(--line)' }}>
              <table className="w-full border-collapse text-[12.5px]">
                <thead style={{ background: 'var(--panel-2)' }}>
                  <tr>
                    {['Supplier name', 'Contact person', 'Phone', 'Email', 'GST no.'].map((h) => (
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
                      <td className="px-1.5 py-1" style={{ border: '1px solid var(--line)' }}>
                        <input
                          className="w-full min-w-[130px] bg-transparent outline-none"
                          value={s.gst ?? ''}
                          placeholder="GST no."
                          onChange={(e) => setSuppliers(suppliers.map((x, j) => (j === i ? { ...x, gst: e.target.value } : x)))}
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
          ) : null}
          {terms && setTerms ? (
            <div className="mt-3">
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

      {setFiles ? (
        <div className="mt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-semibold" style={{ color: 'var(--text)' }}>Attachments</span>
              <span
                className="rounded-full px-2 py-[2px] text-[10.5px] font-semibold"
                style={{ background: 'var(--panel-2)', color: 'var(--muted)', border: '1px solid var(--line)' }}
              >
                {(files ?? []).length}
              </span>
              <span className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
                drawings, spec sheets, client letters — they print on the RFQ
              </span>
            </div>
            <label
              className="cursor-pointer rounded px-2.5 py-[6px] text-[12px] font-medium"
              style={{ background: 'var(--panel-2)', border: '1px solid var(--line)', color: 'var(--text)' }}
            >
              {filesBusy ? 'Uploading…' : '+ Add file'}
              <input
                type="file"
                multiple
                className="hidden"
                disabled={filesBusy}
                onChange={(e) => { void addFiles(e.target.files); e.target.value = ''; }}
              />
            </label>
          </div>
          {(files ?? []).length > 0 ? (
            <ul className="mt-2 overflow-hidden rounded list-none p-0" style={{ border: '1px solid var(--line)' }}>
              {(files ?? []).map((f, i) => {
                const ext = (f.name.split('.').pop() ?? '').toUpperCase();
                const kind = f.mimetype.startsWith('image/') ? 'IMG' : ext.includes('ZIP') || ext.includes('RAR') ? 'ZIP' : ext || 'FILE';
                return (
                  <li key={`${f.url}-${i}`} className="flex items-center gap-2 px-2.5 py-1.5 text-[12.5px]" style={{ background: i % 2 === 0 ? 'transparent' : 'color-mix(in srgb, var(--panel-2) 40%, transparent)', borderBottom: i < (files ?? []).length - 1 ? '1px solid var(--line)' : 'none' }}>
                    <span
                      className="num w-[42px] shrink-0 rounded px-1 py-0.5 text-center text-[9.5px] font-bold"
                      style={{ background: 'color-mix(in srgb, var(--accent) 14%, var(--panel))', color: 'var(--text)', letterSpacing: '.05em' }}
                    >
                      {kind}
                    </span>
                    <a href={f.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-medium" style={{ color: 'var(--accent)' }}>
                      {f.name}
                    </a>
                    <span className="num shrink-0 text-[11px]" style={{ color: 'var(--muted)' }}>{fmtFileSize(f.size)}</span>
                    <button
                      type="button"
                      className="shrink-0 rounded px-1.5 py-0.5 text-[12px]"
                      style={{ background: 'none', border: 'none', color: 'var(--danger)', cursor: 'pointer' }}
                      onClick={() => dropFile(i)}
                      aria-label={`Remove ${f.name}`}
                    >
                      ×
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {filesUploadError ? (
            <p className="m-0 mt-1 text-[12px]" style={{ color: 'var(--danger)' }}>{filesUploadError}</p>
          ) : null}
        </div>
      ) : null}

      {/* Redesigned RFQ: the one consolidated item table. Each row owns its
          source (BOQ / indent / manual); the three adders above it feed it.
          No item-count cap — the table grows as many items as the RFQ needs. */}
      {items && setItems ? (
        <div className="mt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold" style={{ color: 'var(--text)' }}>RFQ items</span>
              <span
                className="rounded-full px-2 py-[2px] text-[10.5px] font-semibold"
                style={{ background: 'var(--panel-2)', color: 'var(--muted)', border: '1px solid var(--line)' }}
              >
                {items.length}
              </span>
            </div>
            {/* Project scoping for the whole RFQ — only when the screen
                supplies the options map. The register keeps the id. */}
            {setProject && projectOptions ? (
              <label className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--muted)' }}>
                <span className="font-medium">Project</span>
                <select
                  className="rounded px-1.5 py-0.5 text-[11.5px]"
                  style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)', minWidth: 180 }}
                  value={project}
                  onChange={(e) => setProject(e.target.value)}
                  aria-label="Project"
                >
                  <option value="">— not scoped —</option>
                  {Object.entries(projectOptions).map(([id, name]) => (
                    <option key={id} value={id}>{name || id.slice(0, 6)}</option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>

          {/* The two source adders: a BOQ item adds one row at its live
              balance; an indent adds one row per item it carries, each capped
              to the indent's outstanding. Both land in the same table
              below — one RFQ, many sources. */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Add from approved BOQ
              <select
                className={inp}
                style={inpStyle}
                value=""
                onChange={(e) => {
                  const b = boq.find((x) => x.ref === e.target.value);
                  if (!b) return;
                  const bal = Math.max(0, lineUnits(b) - (indented.get(b.ref) ?? 0));
                  setItems([...items, {
                    source: 'boq',
                    sourceRef: '',
                    itemCode: b.ref,
                    description: String(b.data.description ?? ''),
                    specs: String(b.data.specs ?? ''),
                    uom: String(b.data.unit ?? ''),
                    qty: String(bal > 0 ? bal : 1),
                    availableBalance: String(bal),
                    deliveryDate: '',
                    remarks: '',
                  }]);
                }}
              >
                <option value="">— pick an item —</option>
                {(() => {
                  // The same approved-first, full-list-fallback pool as the
                  // legacy BOQ picker: a register holding only
                  // Pending-approval BOQs still lets the operator start.
                  const statusOf = (b: RecordRow) => String(b.data.status ?? '').trim();
                  const approved = boq.filter((b) => ['Approved', 'PR raised', 'PO raised'].includes(statusOf(b)));
                  return (approved.length > 0 ? approved : boq).slice().sort((a, b) => a.ref.localeCompare(b.ref)).map((b) => (
                    <option key={b.id} value={b.ref}>
                      {b.ref} · {String(b.data.description ?? '')}
                    </option>
                  ));
                })()}
              </select>
            </label>
            <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
              Add from approved indent
              <select
                className={inp}
                style={inpStyle}
                value=""
                onChange={(e) => {
                  const i = (indents ?? []).find((x) => x.ref === e.target.value);
                  if (!i) return;
                  const newRows = linesOf(i).map((l) => ({
                    source: 'indent',
                    sourceRef: i.ref,
                    itemCode: l.boqRef,
                    description: String(l.item ?? l.boqRef ?? ''),
                    specs: '',
                    uom: String(l.uom ?? ''),
                    qty: String(l.qty),
                    availableBalance: String(l.qty),
                    deliveryDate: '',
                    remarks: '',
                  }));
                  setItems([...items, ...newRows]);
                }}
              >
                <option value="">— pick an indent —</option>
                {(indents ?? [])
                  .filter((i) => String(i.data.status ?? '').trim() === 'Approved')
                  .sort((a, b) => a.ref.localeCompare(b.ref))
                  .map((i) => (
                    <option key={i.id} value={i.ref}>
                      {String(i.data.prNo ?? '').trim() || i.ref} · {String(i.data.description ?? '').trim() || 'Indent'} · {String(i.data.status)}
                    </option>
                  ))}
              </select>
            </label>
          </div>

          {items.length === 0 ? (
            <p className="my-2 text-[12px]" style={{ color: 'var(--muted)' }}>
              No items yet. Add from a BOQ item or an approved indent.
            </p>
          ) : (
            <div className="mt-2 overflow-x-auto rounded" style={{ border: '1px solid var(--line)' }}>
              <table className="w-full border-collapse text-[12px]">
                <thead style={{ background: 'var(--panel-2)' }}>
                  <tr>
                    {['Item no', 'Description', 'Unit', 'BOQ qty', 'Balance', 'Max qty', 'RFQ qty', ''].map((h, i) => (
                      <th key={i} className="px-1.5 py-1 text-[10.5px] font-semibold uppercase" style={{ border: '1px solid var(--line)', color: 'var(--muted)', letterSpacing: '.04em', textAlign: i >= 3 ? 'right' : 'left' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {items.map((it, i) => {
                    const bo = it.itemCode ? boq.find((x) => x.ref === it.itemCode) : undefined;
                    const units = bo ? lineUnits(bo) : 0;
                    // The row's own indent, live: original quantity and the
                    // outstanding (original minus what the OTHER active RFQs
                    // on this indent already ask) — the same math the save
                    // guard and the backend repeat on every write.
                    const iq = it.source === 'indent'
                      ? computeIndentQty({ indents: indents ?? [], rfqs: rfqs ?? [], prRef: it.sourceRef, selfId: existing !== 'new' ? existing.id : undefined })
                      : undefined;
                    // Balance: the un-indented BOQ balance for a BOQ row, the
                    // row's indent's original quantity for an indent row, and
                    // nothing at all for a manual row.
                    const bal = it.source === 'boq'
                      ? (bo ? Math.max(0, units - (indented.get(bo.ref) ?? 0)) : 0)
                      : it.source === 'indent'
                        ? (iq?.original.get(it.itemCode) ?? 0)
                        : 0;
                    // Max qty, the hard cap: the indent's outstanding for an
                    // indent row (uncapped — '—' — when the item is not on
                    // that indent), the plain BOQ balance for a BOQ row,
                    // nothing for a manual row.
                    const cap = it.source === 'indent'
                      ? (iq?.outstanding.get(it.itemCode) ?? null)
                      : it.source === 'boq'
                        ? bal
                        : null;
                    // BOQ qty, the original: the register's quantity (lump
                    // sums read as words), the indent's original, or '—'.
                    const boqQty = it.source === 'boq'
                      ? (bo ? (isLumpSum(bo) ? 'lump sum' : units > 0 ? qtyf(Number(bo.data.quantity) || 0) : '—') : '—')
                      : it.source === 'indent'
                        ? (iq && iq.original.get(it.itemCode) !== undefined ? qtyf(iq.original.get(it.itemCode)!) : '—')
                        : '—';
                    const qn = Number(it.qty) || 0;
                    // Over-cap flag: an indent row past its outstanding is
                    // hard; a BOQ row past its balance only warns (the old
                    // table's red rule, kept).
                    const over = cap !== null && qn > cap + 1e-9 && (it.source === 'indent' || bal > 0);
                    return (
                    <tr key={i} style={{ background: i % 2 === 0 ? 'transparent' : 'color-mix(in srgb, var(--panel-2) 40%, transparent)' }}>
                      <td className="px-1.5 py-1 text-[11.5px] font-semibold" style={{ border: '1px solid var(--line)', color: 'var(--text)' }}>{it.itemCode || '—'}</td>
                      <td className="px-1.5 py-1" style={{ border: '1px solid var(--line)' }}>
                        <input
                          className="w-full min-w-[140px] bg-transparent outline-none"
                          value={it.description}
                          placeholder="Description"
                          onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))}
                        />
                      </td>
                      <td className="px-1.5 py-1" style={{ border: '1px solid var(--line)' }}>
                        <input
                          className="w-[44px] bg-transparent outline-none"
                          value={it.uom}
                          placeholder="UOM"
                          onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, uom: e.target.value } : x)))}
                        />
                      </td>
                      <td className="num px-1.5 py-1 text-right" style={{ border: '1px solid var(--line)', color: 'var(--text)' }}>{boqQty}</td>
                      <td className="num px-1.5 py-1 text-right" style={{ border: '1px solid var(--line)', color: bal > 0 && it.source !== 'manual' ? 'var(--text)' : 'var(--muted)' }}>{it.source === 'manual' || bal === 0 ? '—' : qtyf(bal)}</td>
                      <td className="num px-1.5 py-1 text-right" style={{ border: '1px solid var(--line)', color: cap !== null ? 'var(--text)' : 'var(--muted)' }}>{cap === null ? '—' : qtyf(cap)}</td>
                      <td className="px-1.5 py-1" style={{ border: '1px solid var(--line)' }}>
                        <input
                          inputMode="decimal"
                          className="num w-[64px] rounded px-1 py-0.5 text-right"
                          style={{ border: `1px solid ${over ? 'var(--danger)' : 'var(--line)'}`, background: 'var(--panel)', color: over ? 'var(--danger)' : undefined }}
                          value={it.qty}
                          placeholder="0"
                          onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))}
                        />
                      </td>
                      <td className="px-1 py-1 text-center" style={{ border: '1px solid var(--line)' }}>
                        <button
                          type="button"
                          className="text-[12px]"
                          style={{ background: 'none', border: 'none', color: 'var(--danger)', cursor: 'pointer' }}
                          onClick={() => setItems(items.filter((_, j) => j !== i))}
                          aria-label="Remove item"
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {err ? (
        <p className="mt-2 text-[12.5px]" role="alert" style={{ color: 'var(--danger)' }}>{err}</p>
      ) : null}
    </>
  );
}
