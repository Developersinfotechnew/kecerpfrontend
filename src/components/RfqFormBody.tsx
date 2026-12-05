'use client';

import { useMemo, useState, type CSSProperties } from 'react';

import { inr, linesOf, qtyf } from '@/components/IndentDialog';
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
export function RfqFormBody({
  existing,
  boq,
  indented,
  item, setItem,
  prRef, setPrRef,
  dueDate, setDueDate,
  vendorsInvited, setVendorsInvited,
  remarks, setRemarks,
  status, setStatus,
  lines, setLines,
  filter, setFilter,
  nSel, total,
  err,
}: {
  existing: RecordRow | 'new';
  boq: RecordRow[];
  indented: Map<string, number>;
  item: string; setItem: (v: string) => void;
  prRef: string; setPrRef: (v: string) => void;
  dueDate: string; setDueDate: (v: string) => void;
  vendorsInvited: string; setVendorsInvited: (v: string) => void;
  remarks: string; setRemarks: (v: string) => void;
  status: string; setStatus: (v: string) => void;
  lines: Record<string, string>;
  setLines: (v: Record<string, string>) => void;
  filter: string; setFilter: (v: string) => void;
  /** Live counts over every line, so a filter can never hide a typed qty. */
  nSel: number;
  total: number;
  err: string;
}) {
  const inp = 'mt-1 w-full rounded px-2.5 py-[6px] text-[13px] outline-none';
  const inpStyle: CSSProperties = { border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' };

  // Same balance rule as the indent dialog: the RFQ asks quotes for what is
  // still un-indented. Editing an existing RFQ gives its own lines back.
  const myOwn = (() => {
    const m = new Map<string, number>();
    for (const l of existing !== 'new' ? linesOf(existing) : []) m.set(l.boqRef, l.qty);
    return m;
  })();
  const balanceOf = (b: RecordRow): number =>
    lineUnits(b) - (indented.get(b.ref) ?? 0) + (myOwn.get(b.ref) ?? 0);

  // Type-ahead picking: the filter box doubles as the picker. While it is
  // focused and has text, a dropdown lists the matching BOQ items; picking
  // one adds it to the RFQ at its live balance (a lump sum that still has
  // its unit adds at 1). The table below always shows the same matches, so
  // the picked quantity stays visible and editable.
  const [pickOpen, setPickOpen] = useState(false);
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
    // Default the line to what is still un-indented: the RFQ asks quotes
    // for the balance. A line with no balance left still adds at 1 so the
    // operator can say something explicit in the cell.
    const bal = lineUnits(b) - (indented.get(b.ref) ?? 0) + (myOwn.get(b.ref) ?? 0);
    setLines({ ...lines, [b.ref]: String(bal > 0 ? bal : 1) });
    setPickOpen(false);
  }

  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          RFQ number
          <input className={inp} style={inpStyle} value={item} onChange={(e) => setItem(e.target.value)} placeholder="RF-2026-001" />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Approved BOQ item
          <select
            className={inp}
            style={inpStyle}
            value=""
            onChange={(e) => {
              const ref = e.target.value;
              if (!ref) return;
              const b = boq.find((x) => x.ref === ref);
              if (!b) return;
              const bal = lineUnits(b) - (indented.get(b.ref) ?? 0) + (myOwn.get(b.ref) ?? 0);
              setLines({ ...lines, [b.ref]: String(bal > 0 ? bal : 1) });
              setFilter('');
              setPickOpen(false);
            }}
          >
            <option value="">— select an approved BOQ item —</option>
            {boq
              .filter((b) => {
                const s = String(b.data.status ?? '').trim();
                // Only items that are approved or already committed.
                return ['Approved', 'PR raised', 'PO raised'].includes(s);
              })
              .sort((a, b) => a.ref.localeCompare(b.ref))
              .map((b) => (
                <option key={b.id} value={b.ref}>
                  {b.ref} · {String(b.data.description ?? '')} · bal {lineUnits(b) - (indented.get(b.ref) ?? 0) + (myOwn.get(b.ref) ?? 0)}
                </option>
              ))}
          </select>
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          PR / indent reference
          <input className={inp} style={inpStyle} value={prRef} onChange={(e) => setPrRef(e.target.value)} />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Quotation due
          <input type="date" className={inp} style={inpStyle} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Vendors invited
          <input type="number" min={0} className={inp} style={inpStyle} value={vendorsInvited} onChange={(e) => setVendorsInvited(e.target.value)} />
        </label>
        <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
          Status
          <select className={inp} style={inpStyle} value={status} onChange={(e) => setStatus(e.target.value)}>
            {['Not yet issued', 'RFQ issued', 'Awaiting offers', 'Offers received', 'Technical evaluation', 'Commercial evaluation', 'PO placed', 'Closed'].map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </label>
        <label className="text-[12px] sm:col-span-2" style={{ color: 'var(--muted)' }}>
          Remarks
          <textarea className={inp} style={inpStyle} rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
        </label>
      </div>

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
          {nSel} item{nSel === 1 ? '' : 's'} · value ₹{inr(total)}
        </span>
      </div>

      <div className="mt-2 max-h-[38vh] overflow-auto rounded" style={{ border: '1px solid var(--line)' }}>
        <table className="w-full border-collapse text-[12.5px]">
          <thead style={{ background: 'var(--panel-2)' }}>
            <tr>
              {['Item no', 'Description', 'BOQ qty', 'Balance', 'Rate', 'RFQ qty', 'Est. amount'].map((h, i) => (
                <th
                  key={i}
                  className="px-2 py-1 text-[11px] font-semibold"
                  style={{
                    border: '1px solid var(--line)',
                    color: 'var(--muted)',
                    textAlign: i >= 2 ? 'right' : 'left',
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
                const rate = lineRate(b);
                const v = lines[b.ref] ?? '';
                const over = units > 0 && Number(v) > bal + 1e-9;
                return (
                  <tr key={b.id}>
                    <td className="num px-2 py-1.5" style={{ border: '1px solid var(--line)', color: 'var(--muted)' }}>{b.ref}</td>
                    <td className="px-2 py-1.5" style={{ border: '1px solid var(--line)' }}>{String(b.data.description ?? '')}</td>
                    <td className="num px-2 py-1.5 text-right" style={{ border: '1px solid var(--line)' }}>
                      {isLumpSum(b) ? 'lump sum' : units > 0 ? qtyf(Number(b.data.quantity) || 0) : '—'}
                    </td>
                    <td className="num px-2 py-1.5 text-right" style={{ border: '1px solid var(--line)', color: units > 0 && bal < 0 ? 'var(--danger)' : undefined }}>
                      {units > 0 ? qtyf(bal) : '—'}
                    </td>
                    <td className="num px-2 py-1.5 text-right" style={{ border: '1px solid var(--line)', color: rate <= 0 ? 'var(--warn)' : undefined }}>
                      {rate > 0 ? `₹${inr(rate)}` : 'no rate'}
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
                    <td className="num px-2 py-1.5 text-right" style={{ border: '1px solid var(--line)' }}>
                      {Number(v) > 0 ? inr(Number(v) * rate) : '—'}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <p className="mt-2 min-h-[16px] text-[12.5px]" style={{ color: err ? 'var(--danger)' : 'var(--muted)' }}>
        {err || 'Save needs an RFQ number and at least one item with a quantity above zero. Quantities above the balance are shown in red; the RFQ can still go out for what is left.'}
      </p>
    </>
  );
}
