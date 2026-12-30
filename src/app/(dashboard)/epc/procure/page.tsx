'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';

import { RecordForm } from '@/components/RecordForm';
import { useRowApprovals } from '@/lib/row-approvals';
import { ApprovalDetailsModal } from '@/components/ApprovalDetailsModal';
import { Bar, Button, Chip, DataTable, Flow, Notice, PageHead, Panel } from '@/components/ui';
import { toast } from '@/components/toast';
import { records, vendorScores, type VendorScoreResult } from '@/lib/services';
import type { RecordRow, RecordType } from '@/lib/types';

const PR_KEY = 'purchase_requirements';
const PO_KEY = 'purchase_orders';

const PRIO_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  High: 'bad',
  Medium: 'warn',
  Low: 'mute',
};
/**
 * The priority a queue item or row is missing on. Records created before the
 * priority field existed have no value; treat the absence as Medium so the
 * chip never renders blank and the column stays aligned.
 */
const PRIO_DEFAULT = 'Medium';

const PR_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  'Site requirement': 'mute',
  'BOQ check': 'mute',
  'Commercial approval': 'warn',
  'PM approval': 'warn',
  'Mgmt approval': 'warn',
  'RFQ sent': 'info',
  'Quotes received': 'info',
  'PO raised': 'ok',
  'Budget check failed': 'bad',
  'BOQ not approved': 'bad',
};

const PO_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  'Not started': 'mute',
  'In production': 'info',
  'Part received': 'info',
  'On track': 'ok',
  Delayed: 'bad',
  Delivered: 'ok',
  Closed: 'mute',
};

/**
 * The vendor's side of an issued order: did the vendor receive it, review it,
 * accept it or reject it. Tracked by the procurement desk on the
 * acknowledgement tab — a word on the PO row, not a new register.
 */
const VENDOR_ACK_WORDS = ['Not notified', 'Received', 'Reviewed', 'Accepted', 'Rejected'] as const;
const VENDOR_ACK_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  'Not notified': 'mute',
  Received: 'info',
  Reviewed: 'warn',
  Accepted: 'ok',
  Rejected: 'bad',
};

/** Expediting log words: the delivery's live state against the promise. */
const EXP_WORDS = ['On track', 'Dispatched', 'Delayed', 'Escalated', 'Delivered', 'Closed'];
const EXP_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  'On track': 'ok',
  Dispatched: 'info',
  Delayed: 'warn',
  Escalated: 'bad',
  Delivered: 'ok',
  Closed: 'mute',
};

const money = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 0 });

/** Purchase and procurement — requirements and orders, both read from records. */
export default function EpcProcurePage() {
  const router = useRouter();
  const [prType, setPrType] = useState<RecordType | null>(null);
  const [poType, setPoType] = useState<RecordType | null>(null);
  const [prs, setPrs] = useState<RecordRow[]>([]);
  const [pos, setPos] = useState<RecordRow[]>([]);
  // Approval rule: a PR / PO in its chain, or an approved one, shows
  // Details only — the submit already sent the row into approval, and the
  // backend freezes approved rows for all users. Drafts and rework words
  // keep Edit so the raiser can fix and resubmit.
  const { isApproved: prApproved, hasChain: prChain, inApproval: prInApproval, openDetail: prOpen, detail: prDetail, setDetail: setPrDetail, detailBusy: prBusy } = useRowApprovals(PR_KEY, prs);
  const { isApproved: poApproved, hasChain: poChain, inApproval: poInApproval, openDetail: poOpen, detail: poDetail, setDetail: setPoDetail, detailBusy: poBusy } = useRowApprovals(PO_KEY, pos);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<{ type: RecordType; row: RecordRow | null } | null>(null);
  const [scores, setScores] = useState<VendorScoreResult | null>(null);
  const [scoring, setScoring] = useState(false);
  // The vendor-acknowledgement tab on the PO panel: a per-row editor that saves
  // the vendor's side of the order back onto the PO itself. An 'Accepted' save
  // also opens the PO's delivery row in the expediting log (server-side).
  const [poTab, setPoTab] = useState<'orders' | 'ack'>('orders');
  const [ackBusy, setAckBusy] = useState<string | null>(null);
  const [exps, setExps] = useState<RecordRow[]>([]);
  const [expBusy, setExpBusy] = useState<string | null>(null);
  const saveAck = useCallback(
    async (
      row: RecordRow,
      patch: { vendorAck: string; vendorAckOn: string; vendorAckNote: string },
    ) => {
      setAckBusy(row.id);
      try {
        await records.update(PO_KEY, row.id, { data: patch });
        toast('Vendor acknowledgement updated', 'ok');
        setPos((prev) =>
          prev.map((p) => (p.id === row.id ? { ...p, data: { ...p.data, ...patch } } : p)),
        );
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

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [[prTypeRes, prPage], [poTypeRes, poPage], expPage] = await Promise.all([
        Promise.all([records.type(PR_KEY), records.list(PR_KEY, { limit: 300 })]),
        Promise.all([records.type(PO_KEY), records.list(PO_KEY, { limit: 300 })]),
        records.list('expediting_logs', { limit: 300 }),
      ]);
      setPrType(prTypeRes);
      setPoType(poTypeRes);
      setPrs(prPage.items);
      setPos(poPage.items);
      setExps(expPage.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load procurement records');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Counts drive the stage flow. The requirement furthest along decides how far
  // down the line the current cycle has reached.
  const stats = useMemo(() => {
    let awaitingApproval = 0;
    let blocked = 0;
    let openPoValue = 0;
    let delayed = 0;

    for (const pr of prs) {
      const stage = String(pr.data.stage ?? '');
      if (stage === 'Commercial approval' || stage === 'PM approval' || stage === 'Mgmt approval') awaitingApproval += 1;
      if (stage === 'Budget check failed' || stage === 'BOQ not approved') blocked += 1;
    }

    for (const po of pos) {
      const status = String(po.data.status ?? '');
      if (status !== 'Delivered' && status !== 'Closed') {
        openPoValue += Number(po.data.value) || 0;
      }
      if (status === 'Delayed') delayed += 1;
    }

    return { awaitingApproval, blocked, openPoValue, delayed };
  }, [prs, pos]);

  /* The stage flow, live from the two registers: the furthest stage any PR or
     PO has actually reached decides which step reads "now", never a hardcoded
     position. Steps before it are done, after it are to-do. */
  const flowSteps = useMemo(() => {
    const reached = new Set<string>();
    for (const pr of prs) reached.add(String(pr.data.stage ?? ''));
    for (const po of pos) {
      const s = String(po.data.status ?? '');
      if (s !== 'Not started') reached.add('PO raised');
      if (['Delivered', 'Closed'].includes(s)) reached.add('Delivered');
    }
    // Each flow step and the register stage that means it has been reached.
    // The furthest stage any row has hit decides the "now" step; every step
    // before it reads done, every step after it reads to-do.
    const order: Array<{ label: string; marker: string | null }> = [
      { label: 'Site requirement', marker: 'Site requirement' },
      { label: 'BOQ & budget check', marker: 'BOQ check' },
      { label: 'PM approval', marker: 'PM approval' },
      { label: 'Management approval', marker: 'Mgmt approval' },
      { label: 'RFQ to vendors', marker: 'RFQ sent' },
      { label: 'Quote comparison', marker: 'Quotes received' },
      { label: 'Purchase order', marker: 'PO raised' },
      { label: 'Delivery & GRN', marker: 'Delivered' },
    ];
    // The furthest step whose marker has been reached, else 0 (nothing yet).
    let last = -1;
    order.forEach((s, i) => {
      if (s.marker && reached.has(s.marker)) last = i;
    });
    return order.map((s, i) => ({
      label: s.label,
      state: i < last ? ('done' as const) : i === last ? ('now' as const) : ('todo' as const),
    }));
  }, [prs, pos]);

  return (
    <>
      <PageHead
        title="Purchase & procurement"
        description="Site requirement is validated against the approved BOQ and remaining budget before it can move to quotation and order."
        actions={
          <>
            {/* The comparison screen is the Comparative statement module:
                it carries the quote grid, the technical / commercial
                evaluations and the award. The button just jumps to it. */}
            <Button onClick={() => router.push('/epc/comparative')}>
              Compare quotations
            </Button>
            <Button
              disabled={scoring}
              onClick={async () => {
                setScoring(true);
                try {
                  const result = await vendorScores.compute();
                  setScores(result);
                  toast(
                    result.scored.length > 0
                      ? `Scored ${result.scored.length} vendor${result.scored.length === 1 ? '' : 's'} from delivery history.`
                      : 'No vendor delivery history to score yet.',
                    result.scored.length > 0 ? 'ok' : 'warn',
                  );
                } catch (err) {
                  toast(err instanceof Error ? err.message : 'Vendor scoring failed', 'warn');
                } finally {
                  setScoring(false);
                }
              }}
            >
              {scoring ? 'Scoring…' : 'Score vendors'}
            </Button>
            <Button
              variant="primary"
              onClick={() => prType && setForm({ type: prType, row: null })}
            >
              Raise purchase requirement
            </Button>
          </>
        }
      />

      {error ? <Notice>{error}</Notice> : null}

      <Panel
        title="How a requirement becomes an order"
        sub="Live from the PR and PO registers — the furthest stage anything has reached is the 'now' step"
      >
        <Flow steps={flowSteps} />
      </Panel>

      <div className="mt-[18px]" />

      <Vitals
        prs={prs.length}
        pos={pos.length}
        awaitingApproval={stats.awaitingApproval}
        openPoValue={stats.openPoValue}
        delayed={stats.delayed}
      />

      <div className="mt-[18px]" />

      <Panel
        title="Purchase requirements"
        sub={loading ? 'Loading' : `${prs.length} raised · ${stats.awaitingApproval} awaiting approval`}
        bodyless
      >
        <DataTable
          columns={[
            { key: 'pr', label: 'PR No.' },
            { key: 'p', label: 'Priority' },
            { key: 'i', label: 'Item' },
            { key: 'b', label: 'BOQ ref' },
            { key: 'q', label: 'Qty' },
            { key: 'r', label: 'Required by' },
            { key: 'v', label: 'Value', align: 'right' },
            { key: 's', label: 'Stage', align: 'right' },
            { key: 'edit', label: '' },
          ]}
          rows={
            prs.length === 0
              ? [
                  [
                    loading
                      ? 'Loading requirements…'
                      : 'No purchase requirements yet. Use Raise purchase requirement.',
                  ],
                ]
              : prs.map((r): React.ReactNode[] => {
                  const stage = String(r.data.stage ?? '');
                  const priority = r.data.priority ? String(r.data.priority) : PRIO_DEFAULT;
                  return [
                    <Code key="pr">{r.ref}</Code>,
                    <Chip key="p" tone={PRIO_TONE[priority] ?? 'mute'}>{priority}</Chip>,
                    String(r.data.item ?? ''),
                    r.data.boqRef ? <Code key="b">{String(r.data.boqRef)}</Code> : '—',
                    String(r.data.quantity ?? ''),
                    formatDay(r.data.requiredBy),
                    <span key="v" className="num">{`₹${money(Number(r.data.value) || 0)}L`}</span>,
                    <Chip key="s" tone={PR_TONE[stage] ?? 'mute'}>{stage}</Chip>,
                    <span key="edit" className="flex items-center justify-end gap-2">
                      {prApproved(r.ref) || prInApproval(r.ref) ? null : (
                        <Button variant="primary" className="min-w-[90px] justify-center" onClick={() => setForm({ type: prType!, row: r })}>
                          Edit
                        </Button>
                      )}
                      {prApproved(r.ref) || prChain(r.ref) || prInApproval(r.ref) ? (
                        <Button variant="primary" className="min-w-[90px] justify-center" disabled={prBusy} onClick={() => void prOpen(r.ref)}>
                          Details
                        </Button>
                      ) : null}
                    </span>,
                  ];
                })
          }
        />
      </Panel>

      <div className="mt-[18px]" />

      <Panel
        title="Open purchase orders"
        sub={loading ? 'Loading' : `${pos.length} orders · ${stats.delayed} delayed`}
        bodyless
        actions={
          poType ? (
            <Button onClick={() => setForm({ type: poType, row: null })}>Raise purchase order</Button>
          ) : undefined
        }
      >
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
              { key: 'po', label: 'PO No.' },
              { key: 'v', label: 'Vendor' },
              { key: 'i', label: 'Item' },
              { key: 'val', label: 'PO value', align: 'right' },
              { key: 'ack', label: 'Acknowledgement' },
              { key: 'acksave', label: 'Vendor ack', align: 'right' },
            ]}
            rows={
              pos.length === 0
                ? [[loading ? 'Loading orders…' : 'No purchase orders yet.']]
                : pos.map((r): React.ReactNode[] => (
                    [
                      <Code key="po">{r.ref}</Code>,
                      String(r.data.vendor ?? ''),
                      String(r.data.item ?? ''),
                      <span key="val" className="num">{`₹${money(Number(r.data.value) || 0)}L`}</span>,
                      <AckEditor
                        key={`ack-${r.data.vendorAck ?? 'Not notified'}-${r.data.vendorAckOn ?? ''}-${r.data.vendorAckNote ?? ''}`}
                        value={String(r.data.vendorAck ?? 'Not notified')}
                        on={String(r.data.vendorAckOn ?? '')}
                        note={String(r.data.vendorAckNote ?? '')}
                        busy={ackBusy === r.id}
                        onSave={(patch) => void saveAck(r, patch)}
                      />,
                      <Chip
                        key="tone"
                        tone={VENDOR_ACK_TONE[String(r.data.vendorAck ?? 'Not notified')] ?? 'mute'}
                      >
                        {String(r.data.vendorAck ?? 'Not notified')}
                      </Chip>,
                    ]
                  ))
            }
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
                  { key: 'po', label: 'PO No.' },
                  { key: 'i', label: 'Item' },
                  { key: 'promised', label: 'Promised' },
                  { key: 'expd', label: 'Expected' },
                  { key: 'stat', label: 'Status', align: 'right' },
                ]}
                rows={exps.map((e): React.ReactNode[] => {
                  const st = String(e.data.status ?? 'On track');
                  return [
                    <Code key="po">{String(e.data.poRef ?? e.ref)}</Code>,
                    String(e.data.item ?? ''),
                    formatDay(e.data.promisedDate),
                    formatDay(e.data.expectedDate),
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
              />
            </div>
          ) : null}
          </>
        ) : (
        <DataTable
          columns={[
            { key: 'po', label: 'PO No.' },
            { key: 'v', label: 'Vendor' },
            { key: 'i', label: 'Item' },
            { key: 'val', label: 'PO value', align: 'right' },
            { key: 'p', label: 'Promised' },
            { key: 'r', label: 'Received' },
            { key: 's', label: 'Status', align: 'right' },
            { key: 'edit', label: '' },
          ]}
          rows={
            pos.length === 0
              ? [[loading ? 'Loading orders…' : 'No purchase orders yet.']]
              : pos.map((r): React.ReactNode[] => {
                  const status = String(r.data.status ?? '');
                  const pct = Math.min(100, Math.max(0, Math.round(Number(r.data.receivedPct) || 0)));
                  return [
                    <Code key="po">{r.ref}</Code>,
                    String(r.data.vendor ?? ''),
                    String(r.data.item ?? ''),
                    <span key="val" className="num">{`₹${money(Number(r.data.value) || 0)}L`}</span>,
                    formatDay(r.data.promised),
                    <Bar key="b" pct={pct} tone={status === 'Delayed' ? 'warn' : undefined} />,
                    <Chip key="s" tone={PO_TONE[status] ?? 'mute'}>{status}</Chip>,
                    <span key="edit" className="flex items-center justify-end gap-2">
                      {poApproved(r.ref) || poInApproval(r.ref) ? null : (
                        <Button variant="primary" className="min-w-[90px] justify-center" onClick={() => setForm({ type: poType!, row: r })}>
                          Edit
                        </Button>
                      )}
                      {poApproved(r.ref) || poChain(r.ref) || poInApproval(r.ref) ? (
                        <Button variant="primary" className="min-w-[90px] justify-center" disabled={poBusy} onClick={() => void poOpen(r.ref)}>
                          Details
                        </Button>
                      ) : null}
                    </span>,
                  ];
                })
          }
        />
        )}
      </Panel>

      {scores && scores.scored.length > 0 ? (
        <>
          <div className="mt-[18px]" />
          <Panel
            title="Vendor performance"
            sub={`Auto-scored from GRN/PO data · ${scores.scored.length} vendors · ${scores.noHistory.length} with no delivery history`}
            bodyless
          >
            <DataTable
              columns={[
                { key: 'v', label: 'Vendor' },
                { key: 'qual', label: 'Quality %', align: 'right' },
                { key: 'ontime', label: 'On-time %', align: 'right' },
                { key: 'fulfil', label: 'Fulfilment %', align: 'right' },
                { key: 'comp', label: 'Compliance %', align: 'right' },
                { key: 'score', label: 'Overall', align: 'right' },
                { key: 'grade', label: 'Rating band', align: 'right' },
              ]}
              rows={scores.scored.map((r) => [
                r.vendor,
                <span key="q" className="num">{r.qualityScore}%</span>,
                <span key="o" className="num">{r.onTimeDeliveryPct}%</span>,
                <span key="f" className="num">{r.orderFulfilment}%</span>,
                <span key="c" className="num">{r.complianceScore}%</span>,
                <span key="sc" className="num">{r.overallScore}</span>,
                <Chip
                  key="g"
                  tone={
                    r.grade === 'Excellent' ? 'ok' : r.grade === 'Good'
                      ? 'info' : r.grade === 'Average' ? 'warn'
                      : r.grade === 'Poor' ? 'bad' : 'bad'
                  }
                >
                  {r.grade} · {r.classification}
                </Chip>,
              ])}
            />
            {scores.noHistory.length > 0 ? (
              <div
                className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-[12px]"
                style={{ borderTop: '1px solid var(--line-2)', color: 'var(--muted)', background: 'var(--panel-2)' }}
              >
                <span className="font-medium" style={{ color: 'var(--ink)' }}>No delivery history yet:</span>
                {scores.noHistory.map((v) => (
                  <Chip key={v} tone="mute">{v}</Chip>
                ))}
              </div>
            ) : null}
          </Panel>
        </>
      ) : null}

      {form ? (
        <RecordForm
          type={form.type}
          record={form.row}
          onCancel={() => setForm(null)}
          onSubmit={async (body) => {
            const key = form.type.key;
            if (form.row) {
              await records.update(key, form.row.id, body);
            } else {
              await records.create(key, body);
            }
            setForm(null);
            void load();
          }}
        />
      ) : null}
      {prDetail ? <ApprovalDetailsModal state={prDetail} onClose={() => setPrDetail(null)} /> : null}
      {poDetail ? <ApprovalDetailsModal state={poDetail} onClose={() => setPoDetail(null)} /> : null}
    </>
  );
}

function Code({ children }: { children: React.ReactNode }) {
  return (
    <span className="num text-[12px]" style={{ color: 'var(--muted)' }}>
      {children}
    </span>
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
    color: 'var(--ink)',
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
      <Button variant="primary" disabled={busy || !dirty} onClick={() => onSave({ vendorAck: ack, vendorAckOn: ackOn, vendorAckNote: ackNote })}>
        {busy ? 'Saving…' : 'Save'}
      </Button>
    </div>
  );
}

/** Vitals rail for the procurement cycle, all computed from stored rows. */
function Vitals({
  prs,
  pos,
  awaitingApproval,
  openPoValue,
  delayed,
}: {
  prs: number;
  pos: number;
  awaitingApproval: number;
  openPoValue: number;
  delayed: number;
}) {
  const items = [
    { label: 'Purchase requirements', value: String(prs), note: 'raised' },
    {
      label: 'Awaiting approval',
      value: String(awaitingApproval),
      note: 'PM or management',
      tone: awaitingApproval > 0 ? ('warn' as const) : undefined,
    },
    { label: 'Purchase orders', value: String(pos), note: 'raised' },
    { label: 'Open PO value', value: `₹${money(openPoValue)}L`, note: 'not yet delivered' },
    {
      label: 'Delayed orders',
      value: String(delayed),
      note: 'past promised date',
      tone: delayed > 0 ? ('bad' as const) : undefined,
    },
  ];

  return (
    <div
      className="no-print grid grid-cols-2 gap-4 px-6 py-3.5 lg:grid-cols-5 lg:gap-0"
      style={{ background: 'var(--panel)', borderBottom: '1px solid var(--line)' }}
    >
      {items.map((it, i) => (
        <div
          key={i}
          className="lg:px-5 lg:border-r"
          style={{ borderColor: 'var(--line-2)' }}
        >
          <div className="mb-[5px] text-[11.5px]" style={{ color: 'var(--muted)' }}>
            {it.label}
          </div>
          <div
            className="num flex items-baseline gap-[7px] text-[19px] font-semibold tracking-tight"
            style={{ color: it.tone === 'bad' ? 'var(--red)' : it.tone === 'warn' ? 'var(--amber)' : undefined }}
          >
            {it.value}
          </div>
          <div className="mt-[3px] text-[11.5px]" style={{ color: 'var(--muted)' }}>
            {it.note}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Renders a stored date as 12 Sep 2026, or an em dash when absent. */
function formatDay(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}
