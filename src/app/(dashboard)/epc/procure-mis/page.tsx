'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  Chip, DataTable, HBarChart, Notice, PageHead, Panel, VitalsRail,
} from '@/components/ui';
import type { ChipTone } from '@/components/ui';
import { fmtDay, inr } from '@/components/IndentDialog';
import { L } from '@/lib/project-data';
import { records, type ProcurementMis } from '@/lib/services';
import type { RecordRow } from '@/lib/types';

/** The PR stages that read as open, the same set the backend roll-up counts. */
const OPEN_PR_STAGES = [
  'Site requirement',
  'BOQ check',
  'Commercial approval',
  'PM approval',
  'Mgmt approval',
  'RFQ sent',
  'Quotes received',
];

const PR_STAGE_TONE: Record<string, ChipTone> = {
  'Site requirement': 'info',
  'BOQ check': 'warn',
  'Commercial approval': 'warn',
  'PM approval': 'warn',
  'Mgmt approval': 'warn',
  'RFQ sent': 'info',
  'Quotes received': 'info',
};
const RFQ_STATUS_TONE: Record<string, ChipTone> = {
  'Not yet issued': 'mute',
  'RFQ issued': 'info',
  'Awaiting offers': 'warn',
  'Offers received': 'info',
  'Technical evaluation': 'warn',
  'Commercial evaluation': 'warn',
  'PO placed': 'ok',
  Awarded: 'ok',
  Closed: 'mute',
};
const PO_STATUS_TONE: Record<string, ChipTone> = {
  'Not started': 'mute',
  'In production': 'info',
  'Part received': 'info',
  'On track': 'ok',
  Delayed: 'bad',
  Delivered: 'ok',
  Closed: 'mute',
};
const PRIORITY_TONE: Record<string, ChipTone> = { High: 'bad', Medium: 'info', Low: 'mute' };

/** A PO past its promised date that has not closed is delayed on this screen. */
const poDelayed = (po: RecordRow): boolean => {
  if (['Delivered', 'Closed'].includes(String(po.data.status ?? ''))) return false;
  const promised = String(po.data.promised ?? po.data.deliveryDate ?? '').trim();
  if (promised === '') return false;
  const t = new Date(promised).getTime();
  return !Number.isNaN(t) && t < Date.now();
};

/**
 * CR-26: the procurement department view, cross project.
 *
 * One screen answering "what is procurement doing across all projects":
 * open PRs by stage, RFQs awaiting offers, POs pending approval, delayed
 * items, vendor payments pending and saving against the BOQ budget. All
 * from /records/procurement-mis — no register is duplicated here, the
 * PR/RFQ/PO screens stay the EPC module's, this is the department lens.
 */
export default function ProcureMisPage() {
  const [mis, setMis] = useState<ProcurementMis | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setMis(await records.procurementMis());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load procurement dashboard');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /* The live registers behind the vitals, so the dashboard carries the full
     picture — every open PR, RFQ, PO and indent in one scroll, not just the
     counts. Listed globally (no project scope) the same way the roll-up is. */
  const [prs, setPrs] = useState<RecordRow[]>([]);
  const [rfqs, setRfqs] = useState<RecordRow[]>([]);
  const [pos, setPos] = useState<RecordRow[]>([]);
  const [indents, setIndents] = useState<RecordRow[]>([]);
  useEffect(() => {
    void Promise.all([
      records.list('purchase_requirements', { limit: 500 }),
      records.list('rfq_registers', { limit: 500 }),
      records.list('purchase_orders', { limit: 500 }),
      records.list('boq_indents', { limit: 500 }),
    ])
      .then(([pr, rfq, po, ind]) => {
        setPrs(pr.items);
        setRfqs(rfq.items);
        setPos(po.items);
        setIndents(ind.items);
      })
      .catch(() => {
        /* the vitals still render; the lists stay empty on a failure */
      });
  }, []);

  /* Only the open requisitions make it to the table: the same stage set the
     roll-up counts, so the screen and the vitals agree. */
  const openPrs = useMemo(
    () =>
      prs
        .filter((p) => OPEN_PR_STAGES.includes(String(p.data.stage ?? '')))
        .sort((a, b) => String(a.data.stage ?? '').localeCompare(String(b.data.stage ?? ''))),
    [prs],
  );

  const openRfqs = useMemo(
    () =>
      rfqs.filter((r) =>
        ['Not yet issued', 'RFQ issued', 'Awaiting offers', 'Offers received', 'Technical evaluation', 'Commercial evaluation'].includes(
          String(r.data.status ?? ''),
        ),
      ),
    [rfqs],
  );

  const openPos = useMemo(
    () => pos.filter((p) => !['Delivered', 'Closed'].includes(String(p.data.status ?? ''))),
    [pos],
  );

  const openIndents = useMemo(
    () => indents.filter((p) => String(p.data.status ?? '') !== 'Rejected'),
    [indents],
  );

  const openPrTotal = mis
    ? mis.openPrsByStage.reduce((s, r) => s + r.count, 0)
    : 0;

  const prBars = useMemo(() => {
    if (!mis) return [];
    return mis.openPrsByStage
      .filter((r) => r.count > 0)
      .map((r) => ({ label: r.stage, value: r.count, tone: 'info' as const }));
  }, [mis]);

  if (loading) {
    return <PageHead title="Procurement department" description="Loading department view…" />;
  }
  if (error || !mis) {
    return (
      <>
        <PageHead title="Procurement department" description="Cross project procurement view" />
        <Notice>{error ?? 'No data available.'}</Notice>
      </>
    );
  }

  return (
    <>
      <PageHead
        title="Procurement department"
        description={`${mis.scopeLabel} · live roll-up across all procurement registers`}
      />

      <Panel
        title="Department vitals"
        sub={mis.scopeLabel}
        bodyless
      >
        <VitalsRail
          items={[
            { label: 'Open PRs', value: String(openPrTotal), tone: openPrTotal > 0 ? 'warn' : 'ok' },
            { label: 'PR / Indent raised', value: String(mis.indentRaised), note: `${mis.indentAwaiting} awaiting · est ${L(mis.indentEstValueL)}`, tone: mis.indentAwaiting > 0 ? 'warn' : undefined },
            { label: 'RFQs awaiting', value: String(mis.rfqAwaitingOffers), tone: mis.rfqAwaitingOffers > 0 ? 'warn' : 'ok' },
            { label: 'Offers received', value: String(mis.offersReceived ?? 0), tone: 'ok' },
            { label: 'POs pending approval', value: String(mis.poPendingApproval), tone: mis.poPendingApproval > 0 ? 'warn' : 'ok' },
            { label: 'Delayed items', value: String(mis.delayedItems), tone: mis.delayedItems > 0 ? 'bad' : 'ok', note: `Oldest ${mis.delayedOldestDays}d` },
          ]}
        />
      </Panel>

      <div className="grid gap-3 lg:grid-cols-2">
        <Panel
          title="Open PRs by stage"
          sub="Where the requisitions are sitting"
        >
          {prBars.length === 0 ? (
            <p className="m-0 text-[13px]" style={{ color: 'var(--muted)' }}>No open PRs.</p>
          ) : (
            <HBarChart items={prBars} unit="" />
          )}
        </Panel>

        <Panel
          title="Vendor position"
          sub="PO-derived, not yet a payments register"
          bodyless
        >
          <DataTable
            columns={[
              { key: 'k', label: 'Measure' },
              { key: 'v', label: 'Value', align: 'right' },
            ]}
            rows={[
              [
                <span key="k" className="font-semibold">Vendor payments pending</span>,
                <span key="v" className="num">{L(mis.vendorPaymentsPending)}</span>,
              ],
              [
                <span key="k" className="font-semibold">PO value placed</span>,
                <span key="v" className="num">{L(mis.poPlaced)}</span>,
              ],
              [
                <span key="k" className="font-semibold">Approved BOQ budget</span>,
                <span key="v" className="num">{L(mis.boqBudget)}</span>,
              ],
              [
                <span key="k" className="font-semibold">Saving vs BOQ</span>,
                <span
                  key="v"
                  className="num"
                  style={{
                    color:
                      mis.savingVsBoq < 0
                        ? 'var(--red)'
                        : mis.savingVsBoq > 0
                          ? 'var(--ok)'
                          : undefined,
                  }}
                >
                  {mis.savingVsBoq >= 0 ? '+' : ''}
                  {L(mis.savingVsBoq)}
                </span>,
              ],
            ]}
          />
        </Panel>
      </div>

      {/* The live registers behind the vitals: every open requisition,
          RFQ, PO and indent in one scroll — the full procurement picture. */}
      <Panel
        title={`Open PRs (${openPrs.length})`}
        sub="Requisitions still in the approval chain or before the PO is placed"
        bodyless
      >
        <div className="overflow-x-auto">
          <DataTable
            dense
            columns={[
              { key: 'no', label: 'Ref' },
              { key: 'item', label: 'Item' },
              { key: 'stage', label: 'Stage' },
              { key: 'prio', label: 'Priority' },
              { key: 'boq', label: 'BOQ ref' },
              { key: 'qty', label: 'Qty', align: 'right' },
              { key: 'value', label: 'Value (₹L)', align: 'right' },
              { key: 'due', label: 'Required by' },
              { key: 'raised', label: 'Raised from DSR' },
            ]}
            rows={
              openPrs.length === 0
                ? [[ 'No open PRs.' ]]
                : openPrs.map((p) => {
                    const stage = String(p.data.stage ?? '');
                    const prio = String(p.data.priority ?? '');
                    return [
                      <span key="no" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{p.ref}</span>,
                      <span key="item" style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={String(p.data.item ?? '')}>{String(p.data.item ?? '')}</span>,
                      <Chip key="stage" tone={PR_STAGE_TONE[stage] ?? 'mute'}>{stage || '—'}</Chip>,
                      <Chip key="prio" tone={PRIORITY_TONE[prio] ?? 'mute'}>{prio || '—'}</Chip>,
                      <span key="boq" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{String(p.data.boqRef ?? '') || '—'}</span>,
                      <span key="qty" className="num">{String(p.data.quantity ?? '') || '—'}</span>,
                      <span key="value" className="num">{p.data.value ? inr(Number(p.data.value)) : '—'}</span>,
                      fmtDay(p.data.requiredBy),
                      <span key="raised" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{String(p.data.dsrRef ?? '') || '—'}</span>,
                    ];
                  })
            }
          />
        </div>
      </Panel>

      <div className="grid gap-3 lg:grid-cols-2">
        <Panel
          title={`Open RFQs (${openRfqs.length})`}
          sub="Issued, awaiting offers or in evaluation"
          bodyless
        >
          <div className="overflow-x-auto">
            <DataTable
              dense
              columns={[
                { key: 'no', label: 'Ref' },
                { key: 'item', label: 'RFQ no' },
                { key: 'st', label: 'Status' },
                { key: 'vend', label: 'Vendors invited' },
                { key: 'off', label: 'Offers received' },
                { key: 'due', label: 'Quotation due' },
              ]}
              rows={
                openRfqs.length === 0
                  ? [['No open RFQs.']]
                  : openRfqs.map((r) => {
                      const st = String(r.data.status ?? '');
                      return [
                        <span key="no" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{r.ref}</span>,
                        <span key="item">{String(r.data.item ?? '') || '—'}</span>,
                        <Chip key="st" tone={RFQ_STATUS_TONE[st] ?? 'mute'}>{st || '—'}</Chip>,
                        <span key="vend" className="num">{String(r.data.vendorsInvited ?? '') || '—'}</span>,
                        <span key="off" className="num">{String(r.data.offersReceived ?? '') || '—'}</span>,
                        fmtDay(r.data.dueDate),
                      ];
                    })
              }
            />
          </div>
        </Panel>

        <Panel
          title={`Open indents / PRs (${openIndents.length})`}
          sub="Site indents raised against the approved BOQ, not yet withdrawn"
          bodyless
        >
          <div className="overflow-x-auto">
            <DataTable
              dense
              columns={[
                { key: 'no', label: 'Ref' },
                { key: 'pr', label: 'PR no' },
                { key: 'st', label: 'Status' },
                { key: 'by', label: 'Raised by' },
                { key: 'site', label: 'Delivery site' },
                { key: 'est', label: 'Est. value (₹L)', align: 'right' },
              ]}
              rows={
                openIndents.length === 0
                  ? [['No open indents.']]
                  : openIndents.map((p) => {
                      const st = String(p.data.status ?? '');
                      return [
                        <span key="no" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{p.ref}</span>,
                        <span key="pr" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{String(p.data.prNo ?? '') || p.ref}</span>,
                        <Chip key="st" tone={st === 'Rejected' ? 'bad' : st === 'Draft' ? 'mute' : 'info'}>{st || '—'}</Chip>,
                        <span key="by">{String(p.data.raisedBy ?? '') || '—'}</span>,
                        <span key="site">{String(p.data.deliverySite ?? '') || '—'}</span>,
                        <span key="est" className="num">{Number(p.data.estValue) > 0 ? inr(Number(p.data.estValue) / 100000) : '—'}</span>,
                      ];
                    })
              }
            />
          </div>
        </Panel>
      </div>

      <Panel
        title={`Open POs (${openPos.length})`}
        sub="Placed orders still in production, transit or delayed"
        bodyless
      >
        <div className="overflow-x-auto">
          <DataTable
            dense
            columns={[
              { key: 'no', label: 'Ref' },
              { key: 'vend', label: 'Vendor' },
              { key: 'item', label: 'Item' },
              { key: 'st', label: 'Status' },
              { key: 'delay', label: 'Delayed' },
              { key: 'prom', label: 'Promised' },
              { key: 'qty', label: 'Qty', align: 'right' },
              { key: 'val', label: 'Value (₹L)', align: 'right' },
            ]}
            rows={
              openPos.length === 0
                ? [['No open POs.']]
                : openPos.map((p) => {
                    const st = String(p.data.status ?? '');
                    return [
                      <span key="no" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{p.ref}</span>,
                      <span key="vend">{String(p.data.vendor ?? '') || '—'}</span>,
                      <span key="item" style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={String(p.data.item ?? '')}>{String(p.data.item ?? '')}</span>,
                      <Chip key="st" tone={PO_STATUS_TONE[st] ?? 'mute'}>{st || '—'}</Chip>,
                      <span key="delay" style={{ color: poDelayed(p) ? 'var(--red)' : 'var(--faint)' }}>{poDelayed(p) ? 'Overdue' : ''}</span>,
                      fmtDay(p.data.promised ?? p.data.deliveryDate),
                      <span key="qty" className="num">{String(p.data.qty ?? '') || '—'}</span>,
                      <span key="val" className="num">{p.data.value ? inr(Number(p.data.value)) : '—'}</span>,
                    ];
                  })
            }
          />
        </div>
      </Panel>
    </>
  );
}
