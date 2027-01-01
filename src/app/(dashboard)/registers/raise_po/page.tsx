'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { PageHead, Panel, DataTable, Button, Chip, Notice } from '@/components/ui';
import { toast } from '@/components/toast';
import { records } from '@/lib/services';
import type { RecordRow } from '@/lib/types';
import { useSession } from '@/app/session';
import { openPrintReport } from '@/lib/print-report';

const STATUS_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  'Not started': 'mute',
  'In production': 'info',
  'Part received': 'info',
  'On track': 'ok',
  Delayed: 'bad',
  Delivered: 'ok',
  Closed: 'mute',
};

/**
 * The vendor's side of a raised order: did the vendor receive it, review it,
 * accept it or reject it. Tracked on the acknowledgement tab — a word, a day
 * and a note on the PO row, not a new register.
 */
const VENDOR_ACK_WORDS = ['Not notified', 'Received', 'Reviewed', 'Accepted', 'Rejected'] as const;
const VENDOR_ACK_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  'Not notified': 'mute',
  Received: 'info',
  Reviewed: 'warn',
  Accepted: 'ok',
  Rejected: 'bad',
};

/**
 * Expediting log words: the delivery's live state against the promise. The
 * register's own status field owns the options — this tone map just colours
 * the chip.
 */
const EXP_WORDS = ['On track', 'Dispatched', 'Delayed', 'Escalated', 'Delivered', 'Closed'];
const EXP_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  'On track': 'ok',
  Dispatched: 'info',
  Delayed: 'warn',
  Escalated: 'bad',
  Delivered: 'ok',
  Closed: 'mute',
};

const SERVICE_LINES = ['EPC', 'PMC', 'EPTP', 'O&M'];
const DISCIPLINES = ['Process', 'Civil', 'Mechanical', 'Electrical', 'Instrumentation', 'Commissioning'];

export default function RaisePoPage() {
  const { can } = useSession();
  const mayCreate = can('procurement:create');

  const [pos, setPos] = useState<RecordRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  /* The manual PO panel: the native prompt() chain was the ugliest surface on
     the screen. A small inline form instead — vendor picked off the vendor
     master, not typed, so the PO joins the vendor registers properly. */
  const [manual, setManual] = useState(false);
  const [mVendor, setMVendor] = useState('');
  const [mItem, setMItem] = useState('');
  const [mValue, setMValue] = useState('');
  const [mLine, setMLine] = useState('EPC');
  const [mDisc, setMDisc] = useState('Process');
  const [vendors, setVendors] = useState<string[]>([]);
  const [creatingManual, setCreatingManual] = useState(false);
  /* Set when the form is editing an existing pre-approval PO instead of
     creating a fresh one; the save goes back onto that record. */
  const [editing, setEditing] = useState<RecordRow | null>(null);

  // The delivery tail that follows an accepted PO: the expediting rows this
  // screen's acknowledgements open. Loaded alongside the POs so the ack tab
  // can show a PO's delivery state next to its vendor's word.
  const [exps, setExps] = useState<RecordRow[]>([]);
  const [expBusy, setExpBusy] = useState<string | null>(null);
  const saveExp = useCallback(async (row: RecordRow, status: string) => {
    setExpBusy(row.id);
    try {
      await records.update('expediting_logs', row.id, { data: { status } });
      toast(`Expediting ${row.ref} marked ${status}.`, 'ok');
      setExps((prev) => prev.map((e) => (e.id === row.id ? { ...e, data: { ...e.data, status } } : e)));
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not update expediting status', 'warn');
    } finally {
      setExpBusy(null);
    }
  }, []);

  // The acknowledgement tab: a per-row editor that saves the vendor's side of
  // the order back onto the PO itself.
  const [poTab, setPoTab] = useState<'orders' | 'ack'>('orders');
  const [ackBusy, setAckBusy] = useState<string | null>(null);
  const saveAck = useCallback(
    async (row: RecordRow, patch: { vendorAck: string; vendorAckOn: string; vendorAckNote: string }) => {
      setAckBusy(row.id);
      try {
        await records.update('purchase_orders', row.id, { data: patch });
        toast('Vendor acknowledgement updated.', 'ok');
        setPos((prev) => prev.map((p) => (p.id === row.id ? { ...p, data: { ...p.data, ...patch } } : p)));
        // An 'Accepted' save may have opened (and stamped) this PO's
        // expediting row server-side, so pull the delivery register fresh.
        records.list('expediting_logs', { limit: 500 }).then((r) => setExps(r.items)).catch(() => {});
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Could not save acknowledgement', 'warn');
      } finally {
        setAckBusy(null);
      }
    },
    [],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [r, e] = await Promise.all([
        records.list('purchase_orders', { limit: 500 }),
        records.list('expediting_logs', { limit: 500 }),
      ]);
      setPos(r.items);
      setExps(e.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load purchase orders');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onCreateFromAwards = useCallback(async () => {
    setCreating(true);
    try {
      // Load RFQs and their awards to find unlinked ones
      const [rfqList, awardList] = await Promise.all([
        records.list('rfq_registers', { limit: 500 }),
        records.list('award_lines', { limit: 500 }),
      ]);

      const rfqs = rfqList.items;
      const awards = awardList.items;

      // Find awards that don't have a PO yet
      const missing = awards.filter((a) => !String(a.data.poRef ?? '').trim());

      if (missing.length === 0) {
        toast('Every awarded item already has a PO reference.', 'warn');
        return;
      }

      let created = 0;
      for (const award of missing) {
        const rate = Number(award.data.awardedRate ?? 0);
        const qty = Number(award.data.qty ?? 0);
        const vendor = String(award.data.vendor ?? '').trim();
        const item = String(award.data.item ?? '').trim() || String(award.data.boqRef ?? '');
        if (!vendor || !(rate > 0) || !item) continue;

        try {
          const po = await records.create('purchase_orders', {
            data: {
              vendor,
              item,
              serviceLine: 'EPC',
              discipline: 'Process',
              value: Math.round((rate * qty) / 100_000 * 100) / 100,
              prRef: String(award.data.prRef ?? ''),
              rfqRef: String(award.data.rfqRef ?? ''),
              awardRef: award.ref,
              status: 'Not started',
            },
          });
          // Link the award back to the new PO
          await records.update('comparative_awards', award.id, { data: { poRef: po.ref } });
          created++;
        } catch {
          // skip individual failures
        }
      }

      await load();
      toast(`Created ${created} PO(s) from ${missing.length} awarded item(s).`, 'ok', 8000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not create POs', 'warn');
    } finally {
      setCreating(false);
    }
  }, [load]);

  // The vendor master's names, so the manual PO's vendor is picked, not typed.
  useEffect(() => {
    void records
      .list('vendor_master', { limit: 300 })
      .then((r) => setVendors(r.items.map((v) => String(v.data.vendor ?? v.ref)).filter(Boolean)))
      .catch(() => setVendors([]));
  }, []);

  const onCreateManual = useCallback(async () => {
    if (!mVendor.trim() || !mItem.trim()) return;
    setCreatingManual(true);
    try {
      // Editing an existing pre-approval PO saves back onto that record;
      // otherwise it is a fresh manual PO.
      if (editing) {
        await records.update('purchase_orders', editing.id, {
          data: {
            vendor: mVendor.trim(),
            item: mItem.trim(),
            serviceLine: mLine,
            discipline: mDisc,
            value: Number(mValue) || 0,
          },
        });
        toast(`PO ${editing.ref} updated.`, 'ok');
      } else {
        const po = await records.create('purchase_orders', {
          data: {
            vendor: mVendor.trim(),
            item: mItem.trim(),
            serviceLine: mLine,
            discipline: mDisc,
            value: Number(mValue) || 0,
            status: 'Not started',
          },
        });
        toast(`PO ${po.ref} created.`, 'ok');
      }
      setManual(false);
      setEditing(null);
      setMVendor('');
      setMItem('');
      setMValue('');
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : editing ? 'Could not update PO' : 'Could not create PO', 'warn');
    } finally {
      setCreatingManual(false);
    }
  }, [mVendor, mItem, mValue, mLine, mDisc, load, editing]);

  /* A PO is editable only while it is still pre-approval (a draft waiting to
     be raised / still in the approval chain). Once it reads as approved — or
     has moved into delivery — it is locked: no edit, no delete, only a PDF. */
  const PRE_APPROVAL = new Set(['', 'Draft', 'Pending approval', 'Not started', 'Rejected', 'Returned', 'Query raised']);
  const isLocked = (r: RecordRow) => !PRE_APPROVAL.has(String(r.data.status ?? 'Draft'));

  /* The approved PO as a printable A4 order — the browser's "Save as PDF" is
     the download (same machinery as every other print here, no new library). */
  const onDownloadPdf = useCallback((r: RecordRow) => {
    const d = r.data;
    const str = (v: unknown) => String(v ?? '').trim();
    const val = Number(d.value ?? 0);
    openPrintReport({
      title: 'Purchase Order',
      fileTitle: r.ref,
      sub: `${str(d.item) || r.ref} — ${str(d.vendor) || 'no vendor'}`,
      meta: [
        `PO no: ${r.ref}`,
        `Vendor: ${str(d.vendor) || '—'}`,
        `Status: ${str(d.status) || '—'}`,
        `Service line: ${str(d.serviceLine) || '—'}`,
        `Discipline: ${str(d.discipline) || '—'}`,
        `Value: ₹${val.toLocaleString('en-IN', { maximumFractionDigits: 2 })} L`,
      ],
      tables: [
        {
          title: 'Order',
          head: ['Item', 'Quantity', 'Value (₹L)', 'PR ref', 'Award ref'],
          aligns: ['left', 'right', 'right', 'left', 'left'],
          rows: [
            [
              str(d.item) || '—',
              str(d.qty) || '—',
              str(d.value) || '0',
              str(d.prRef) || '—',
              str(d.awardRef) || '—',
            ],
          ],
        },
      ],
      notes: str(d.terms) || undefined,
      signatures: ['Prepared by', 'Approved by', 'Vendor signature & seal'],
    });
  }, []);

  /* Pre-approval edit: open the manual form re-seeded from the row, saving
     back onto the same record instead of creating a new one. */
  const onEdit = useCallback((r: RecordRow) => {
    setEditing(r);
    setMVendor(String(r.data.vendor ?? ''));
    setMItem(String(r.data.item ?? ''));
    setMValue(String(r.data.value ?? ''));
    setMLine(String(r.data.serviceLine ?? 'EPC'));
    setMDisc(String(r.data.discipline ?? 'Process'));
    setManual(true);
  }, []);

  const onStatus = useCallback(async (r: RecordRow, status: string) => {
    try {
      await records.update('purchase_orders', r.id, { data: { status } });
      await load();
    } catch {
      toast('Could not update status.', 'warn');
    }
  }, [load]);

  const rows = useMemo(() => {
    if (pos.length === 0) return [[]];
    return pos.map((p) => {
      const s = String(p.data.status ?? 'Not started');
      return [
        <span key="ref" className="text-[12px]" style={{ color: 'var(--muted)' }}>{p.ref}</span>,
        String(p.data.item ?? ''),
        String(p.data.vendor ?? ''),
        String(p.data.serviceLine ?? ''),
        String(p.data.discipline ?? ''),
        <span key="val">₹{Number(p.data.value ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}</span>,
        String(p.data.prRef ?? '') || '—',
        String(p.data.awardRef ?? '') || '—',
        <Chip key="status" tone={STATUS_TONE[s] ?? 'mute'}>{s}</Chip>,
        <span key="actions" className="flex items-center gap-2">
          <select
            value={s}
            onChange={(e) => onStatus(p, e.target.value)}
            className="rounded px-1.5 py-1 text-[12px]"
            style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
          >
            {Object.keys(STATUS_TONE).map((w) => (
              <option key={w} value={w}>{w}</option>
            ))}
          </select>
          {/* Pre-approval rows can be edited; an approved / in-delivery PO is
              locked to its PDF — it can no longer be edited or deleted. */}
          {isLocked(p) ? (
            <Button variant="primary" onClick={() => onDownloadPdf(p)}>PDF</Button>
          ) : (
            <Button variant="primary" onClick={() => onEdit(p)}>Edit</Button>
          )}
        </span>,
      ];
    });
  }, [pos, onStatus, isLocked, onDownloadPdf, onEdit]);

  return (
    <>
      <PageHead
        title="Purchase orders"
        description="Orders raised from approved RFQ awards. Each awarded line can generate a PO."
      />

      {error ? <Notice>{error}</Notice> : null}
      {loading ? (
        <div className="py-6 text-center text-[13px]" style={{ color: 'var(--muted)' }}>Loading…</div>
      ) : (
        <Panel
          title="Purchase orders"
          sub={`${pos.length} raised`}
          bodyless
          actions={
            <div className="flex flex-wrap gap-2">
              {mayCreate ? (
                <>
                  <Button variant="primary" onClick={onCreateFromAwards} disabled={creating}>
                    {creating ? 'Creating…' : 'Create POs from awards'}
                  </Button>
                  <Button onClick={() => setManual((v) => !v)}>{manual ? 'Hide manual form' : 'Create PO manually'}</Button>
                </>
              ) : null}
            </div>
          }
        >
          {manual ? (
            <div
              className="grid gap-2.5 p-3"
              style={{
                gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                borderBottom: '1px solid var(--line)',
                background: 'var(--panel-2)',
              }}
            >
              <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
                Vendor
                <select
                  value={mVendor}
                  onChange={(e) => setMVendor(e.target.value)}
                  className="mt-1 w-full rounded px-2 py-[6px] text-[13px] outline-none"
                  style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
                >
                  <option value="">— select a vendor —</option>
                  {vendors.map((v) => (
                    <option key={v} value={v}>{v}</option>
                  ))}
                </select>
              </label>
              <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
                Item / description
                <input
                  value={mItem}
                  onChange={(e) => setMItem(e.target.value)}
                  className="mt-1 w-full rounded px-2 py-[6px] text-[13px] outline-none"
                  style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
                />
              </label>
              <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
                Value (₹L)
                <input
                  type="number"
                  min="0"
                  value={mValue}
                  onChange={(e) => setMValue(e.target.value)}
                  className="mt-1 w-full rounded px-2 py-[6px] text-[13px] outline-none"
                  style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
                />
              </label>
              <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
                Service line
                <select
                  value={mLine}
                  onChange={(e) => setMLine(e.target.value)}
                  className="mt-1 w-full rounded px-2 py-[6px] text-[13px] outline-none"
                  style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
                >
                  {SERVICE_LINES.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </label>
              <label className="text-[12px]" style={{ color: 'var(--muted)' }}>
                Discipline
                <select
                  value={mDisc}
                  onChange={(e) => setMDisc(e.target.value)}
                  className="mt-1 w-full rounded px-2 py-[6px] text-[13px] outline-none"
                  style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
                >
                  {DISCIPLINES.map((d) => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
              </label>
              <div className="flex items-end gap-2">
                <Button
                  variant="primary"
                  disabled={creatingManual || !mVendor.trim() || !mItem.trim()}
                  onClick={() => void onCreateManual()}
                >
                  {creatingManual ? 'Saving…' : editing ? `Save ${editing.ref}` : 'Create PO'}
                </Button>
                {editing ? (
                  <Button variant="small" onClick={() => { setEditing(null); setManual(false); }}>
                    Cancel
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          {/* Tab bar: the orders register and the vendor-acknowledgement desk.
              Same underlined-tab pattern the RFQ desk uses. */}
          <div
            className="mt-[10px] flex gap-1 px-4"
            style={{ borderBottom: '1px solid var(--line)' }}
            role="tablist"
          >
            {(
              [
                ['orders', 'Purchase orders'],
                ['ack', 'Vendor acknowledgement'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                role="tab"
                aria-selected={poTab === k}
                onClick={() => setPoTab(k)}
                className="whitespace-nowrap px-3.5 py-2 text-[13px] font-medium"
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: poTab === k ? 'var(--accent)' : 'var(--muted)',
                  borderBottom: poTab === k ? '2px solid var(--accent)' : '2px solid transparent',
                  marginBottom: '-1px',
                  cursor: 'pointer',
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {poTab === 'ack' ? (
          <>
            <DataTable
              columns={[
                { key: 'ref', label: 'PO' },
                { key: 'item', label: 'Item' },
                { key: 'vendor', label: 'Vendor' },
                { key: 'val', label: 'Value (₹L)', align: 'right' },
                { key: 'ack', label: 'Acknowledgement' },
                { key: 'save', label: 'Vendor ack', align: 'right' },
              ]}
              rows={
                pos.length === 0
                  ? [[loading ? 'Loading…' : 'No purchase orders yet.']]
                  : pos.map((p): React.ReactNode[] => [
                      <span key="ref" className="text-[12px]" style={{ color: 'var(--muted)' }}>{p.ref}</span>,
                      String(p.data.item ?? ''),
                      String(p.data.vendor ?? ''),
                      <span key="val">₹{Number(p.data.value ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}</span>,
                      <AckEditor
                        key={`ack-${p.data.vendorAck ?? 'Not notified'}-${p.data.vendorAckOn ?? ''}-${p.data.vendorAckNote ?? ''}`}
                        value={String(p.data.vendorAck ?? 'Not notified')}
                        on={String(p.data.vendorAckOn ?? '')}
                        note={String(p.data.vendorAckNote ?? '')}
                        busy={ackBusy === p.id}
                        onSave={(patch) => void saveAck(p, patch)}
                      />,
                      <Chip key="acktone" tone={VENDOR_ACK_TONE[String(p.data.vendorAck ?? 'Not notified')] ?? 'mute'}>
                        {String(p.data.vendorAck ?? 'Not notified')}
                      </Chip>,
                    ])
              }
              empty="No purchase orders yet."
            />

            {/* The accepted deliveries: one expediting row per PO, opened the
                moment its acknowledgement saved 'Accepted'. The full tracker
                lives in the Expediting log register; this is the desk view. */}
            {exps.length > 0 ? (
              <div style={{ borderTop: '1px solid var(--line)' }}>
                <div
                  className="px-4 py-2 text-[12px] font-semibold"
                  style={{ color: 'var(--muted)', borderBottom: '1px solid var(--line)' }}
                >
                  Accepted deliveries · expediting
                </div>
                <DataTable
                  columns={[
                    { key: 'po', label: 'PO' },
                    { key: 'item', label: 'Item' },
                    { key: 'promised', label: 'Promised' },
                    { key: 'expd', label: 'Expected' },
                    { key: 'stat', label: 'Status', align: 'right' },
                  ]}
                  rows={exps.map((e): React.ReactNode[] => {
                    const st = String(e.data.status ?? 'On track');
                    return [
                      <span key="po" className="text-[12px]" style={{ color: 'var(--muted)' }}>{String(e.data.poRef ?? e.ref)}</span>,
                      String(e.data.item ?? ''),
                      String(e.data.promisedDate ?? '') || '—',
                      String(e.data.expectedDate ?? '') || '—',
                      <span key="stat" className="flex items-center justify-end gap-2">
                        <select
                          value={st}
                          onChange={(ev) => void saveExp(e, ev.target.value)}
                          disabled={expBusy === e.id}
                          className="rounded px-1.5 py-1 text-[12px]"
                          style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
                        >
                          {EXP_WORDS.map((w) => (
                            <option key={w} value={w}>{w}</option>
                          ))}
                        </select>
                        <Chip tone={EXP_TONE[st] ?? 'mute'}>{st}</Chip>
                      </span>,
                    ];
                  })}
                  empty="No deliveries in expediting yet — save a PO's acknowledgement as Accepted to open its row."
                />
              </div>
            ) : null}
          </>
          ) : (
            <DataTable
              columns={[
                { key: 'ref', label: 'PO' },
                { key: 'item', label: 'Item' },
                { key: 'vendor', label: 'Vendor' },
                { key: 'line', label: 'Service line' },
                { key: 'disc', label: 'Discipline' },
                { key: 'val', label: 'Value (₹L)', align: 'right' },
                { key: 'pr', label: 'PR ref' },
                { key: 'aw', label: 'Award ref' },
                { key: 'status', label: 'Status' },
                { key: 'a', label: '' },
              ]}
              rows={rows}
              empty="No purchase orders yet."
            />
          )}
        </Panel>
      )}
    </>
  );
}

/**
 * The acknowledgement editor on a PO row: the status word, the day it was
 * reached and a free-text note, saved back onto the PO. Drafts are local to
 * the row; Save is the only thing that touches the record.
 */
function AckEditor({
  value,
  on,
  note,
  busy,
  onSave,
}: {
  value: string;
  on: string;
  note: string;
  busy: boolean;
  onSave: (patch: { vendorAck: string; vendorAckOn: string; vendorAckNote: string }) => void;
}) {
  const [ack, setAck] = useState(value);
  const [ackOn, setAckOn] = useState(on);
  const [ackNote, setAckNote] = useState(note);
  const dirty = ack !== value || ackOn !== on || ackNote !== note;
  const inputStyle: React.CSSProperties = {
    border: '1px solid var(--line)',
    background: 'var(--panel)',
    color: 'var(--text)',
    borderRadius: 6,
    fontSize: 12,
    padding: '4px 8px',
    outline: 'none',
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        value={ack}
        aria-label="Vendor acknowledgement status"
        onChange={(e) => setAck(e.target.value)}
        style={inputStyle}
      >
        {VENDOR_ACK_WORDS.map((w) => (
          <option key={w} value={w}>{w}</option>
        ))}
      </select>
      <input
        type="date"
        value={ackOn}
        aria-label="Acknowledgement date"
        onChange={(e) => setAckOn(e.target.value)}
        style={inputStyle}
      />
      <input
        type="text"
        value={ackNote}
        placeholder="Note (optional)"
        aria-label="Acknowledgement note"
        onChange={(e) => setAckNote(e.target.value)}
        style={{ ...inputStyle, width: 160 }}
      />
      <Button variant="small" disabled={busy || !dirty} onClick={() => onSave({ vendorAck: ack, vendorAckOn: ackOn, vendorAckNote: ackNote })}>
        {busy ? 'Saving…' : 'Save'}
      </Button>
    </div>
  );
}
