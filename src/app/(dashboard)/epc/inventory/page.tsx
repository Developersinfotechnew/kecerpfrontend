'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { RecordForm } from '@/components/RecordForm';
import { Bar, Button, Chip, DataTable, Notice, PageHead, Panel, VitalsRail } from '@/components/ui';
import { ApprovalDetailsModal } from '@/components/ApprovalDetailsModal';
import { approvals, records } from '@/lib/services';
import type { RecordApprovalState, RecordApprovalSummary } from '@/lib/services';
import { IN_APPROVAL_STATUS_WORDS } from '@/lib/row-approvals';
import { L } from '@/lib/project-data';
import type { RecordRow, RecordType } from '@/lib/types';

const STOCK_KEY = 'inventory_stock';
const GRN_KEY = 'goods_receipts';
const PO_KEY = 'raise_po';
// A PO is "open" until it is closed or rejected. Anything else still has
// goods that can be received against it, so it shows in the open-PO panel.
// "Waiting for approvals" is raise_po's in-flight word; "Under approval"
// stays so rows stamped before the rename still count as open.
const OPEN_PO_STATUS = new Set(['Draft', 'Under approval', 'Waiting for approvals', 'Approved', 'Released']);

const STOCK_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  'In stock': 'ok',
  'Low stock': 'warn',
  'Out of stock': 'bad',
  'On order': 'info',
};

const GRN_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  'Pending inspection': 'warn',
  Accepted: 'ok',
  'Part accepted': 'info',
  Rejected: 'bad',
};

const num = (v: unknown) => Number(v) || 0;

/** Store stock — balance and value derived from received, issued, returned. */
export default function EpcInventoryPage() {
  const [stockType, setStockType] = useState<RecordType | null>(null);
  const [grnType, setGrnType] = useState<RecordType | null>(null);
  const [stock, setStock] = useState<RecordRow[]>([]);
  const [grns, setGrns] = useState<RecordRow[]>([]);
  const [openPos, setOpenPos] = useState<RecordRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The form's type + row (null for create) + optional prefill values. The
  // prefill is how "Receive against PO" opens a GRN already filled with the
  // PO's vendor and reference instead of a blank form.
  const [form, setForm] = useState<{ type: RecordType; row: RecordRow | null; prefill?: Record<string, unknown> } | null>(null);
  // The live approval chain per GRN. A receipt whose chain is open shows
  // "Waiting"; approval shows "Approved" and the row locks to Details only;
  // a rejection shows "Rejected". The inspection status above is kept; this
  // is the separate dynamic approval state the buttons key off.
  const [grnStates, setGrnStates] = useState<Record<string, RecordApprovalSummary>>({});
  const [detail, setDetail] = useState<RecordApprovalState | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);

  const grnRefs = useMemo(() => grns.map((g) => g.ref), [grns]);
  useEffect(() => {
    if (grnRefs.length === 0) {
      setGrnStates({});
      return;
    }
    let cancelled = false;
    approvals
      .recordStates(GRN_KEY, grnRefs)
      .then((s) => {
        if (!cancelled) setGrnStates(s ?? {});
      })
      .catch(() => {
        if (!cancelled) setGrnStates({});
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grnRefs.join(',')]);

  const openGrnDetail = useCallback(async (ref: string) => {
    setDetailBusy(true);
    try {
      setDetail(await approvals.recordState(GRN_KEY, ref));
    } finally {
      setDetailBusy(false);
    }
  }, []);

  /** The dynamic approval word: Waiting while the chain is open, then its
   *  terminal outcome. A chainless row has no approval state to show. */
  const grnApprovalWord = (ref: string): { label: string; tone: 'ok' | 'warn' | 'bad' | 'info' | 'mute' } => {
    const st = grnStates[ref];
    if (!st) return { label: '—', tone: 'mute' };
    if (st.status === 'approved') return { label: 'Approved', tone: 'ok' };
    if (st.status === 'rejected') return { label: 'Rejected', tone: 'bad' };
    if (st.awaitingUser) return { label: 'Returned', tone: 'warn' };
    return { label: 'Waiting', tone: 'warn' };
  };

  /** While the GRN's chain is in flight the row is not editable: the raise
   *  already sent it into approval. Returned rows keep their Edit so the
   *  store keeper can fix and resubmit. */
  const grnInApproval = (ref: string, statusWord: string): boolean => {
    const st = grnStates[ref];
    if (st && st.status === 'pending' && !st.awaitingUser) return true;
    return IN_APPROVAL_STATUS_WORDS.has(statusWord);
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [poPage, [sType, sPage], [gType, gPage]] = await Promise.all([
        records.list(PO_KEY, { limit: 300 }).catch(() => ({ items: [] as RecordRow[] })),
        Promise.all([records.type(STOCK_KEY), records.list(STOCK_KEY, { limit: 300 })]),
        Promise.all([records.type(GRN_KEY), records.list(GRN_KEY, { limit: 300 })]),
      ]);
      setStockType(sType);
      setGrnType(gType);
      setStock(sPage.items);
      setGrns(gPage.items);
      setOpenPos(poPage.items.filter((r) => OPEN_PO_STATUS.has(String(r.data.status ?? ''))));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load stock records');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Balance is received plus returned less issued. Stock value multiplies that
  // by the stored rate, so a line with no rate contributes nothing and is
  // worth flagging rather than guessing a price.
  const roll = useMemo(() => {
    let stockValue = 0;
    let lowStock = 0;
    let outOfStock = 0;
    const rows = stock.map((r): React.ReactNode[] => {
      const received = num(r.data.received);
      const issued = num(r.data.issued);
      const returned = num(r.data.returned);
      const rate = num(r.data.rate);
      const minStock = num(r.data.minStock);
      const balance = Math.max(0, received + returned - issued);
      const value = balance * rate;
      const status = String(r.data.status ?? '');

      if (rate > 0) stockValue += value;
      if (minStock > 0 && balance <= minStock) lowStock += 1;
      if (balance === 0) outOfStock += 1;

      return [
        String(r.data.item ?? ''),
        String(r.data.unit ?? '—'),
        <span key="r" className="num">{received.toLocaleString('en-IN')}</span>,
        <span key="i" className="num">{issued.toLocaleString('en-IN')}</span>,
        <span key="re" className="num">{returned > 0 ? returned.toLocaleString('en-IN') : '—'}</span>,
        <span key="b" className="num">{balance.toLocaleString('en-IN')}</span>,
        <span key="v" className="num">{rate > 0 ? L(value / 100000) : '—'}</span>,
        <Chip key="s" tone={STOCK_TONE[status] ?? 'mute'}>{status}</Chip>,
        <Button key="edit" variant="primary" className="min-w-[90px] justify-center" onClick={() => setForm({ type: stockType!, row: r })}>
          Edit
        </Button>,
      ];
    });

    return {
      rows,
      stockValue,
      lowStock,
      outOfStock,
      pendingGrns: grns.filter((g) => String(g.data.status ?? '') === 'Pending inspection').length,
      acceptedGrns: grns.filter((g) => String(g.data.status ?? '') === 'Accepted').length,
    };
  }, [stock, grns, stockType]);

  return (
    <>
      <PageHead
        title="Inventory"
        description="Stock on hand, goods received on site, and movement against the minimum stock line."
        actions={
          // Client CR: GRN creation lives on the Goods Receipts index
          // (/registers/goods_receipts, "Add entry"), not here. This page
          // keeps the GRN view / detail / edit — not the raise.
          <>
            <Button variant="primary" onClick={() => stockType && setForm({ type: stockType, row: null })}>
              Add stock item
            </Button>
          </>
        }
      />

      {error ? <Notice>{error}</Notice> : null}

      <VitalsRail
        items={[
          { label: 'Stock lines', value: String(stock.length), note: 'In the store' },
          { label: 'Stock value', value: L(roll.stockValue / 100000), note: 'Balance × rate' },
          {
            label: 'Below min stock',
            value: String(roll.lowStock),
            note: 'Reorder needed',
            tone: roll.lowStock > 0 ? ('warn' as const) : undefined,
          },
          {
            label: 'Out of stock',
            value: String(roll.outOfStock),
            note: 'Zero balance',
            tone: roll.outOfStock > 0 ? ('bad' as const) : undefined,
          },
          { label: 'GRNs', value: String(grns.length), note: `${roll.pendingGrns} pending inspection` },
        ]}
      />

      <div className="mt-[18px]" />

      <Panel
        title="Stock on hand"
        sub={loading ? 'Loading' : `${stock.length} items · ₹ in lakh`}
        bodyless
      >
        <DataTable
          columns={[
            { key: 'i', label: 'Item' },
            { key: 'u', label: 'Unit' },
            { key: 'r', label: 'Received', align: 'right' },
            { key: 'is', label: 'Issued', align: 'right' },
            { key: 're', label: 'Returned', align: 'right' },
            { key: 'b', label: 'Balance', align: 'right' },
            { key: 'v', label: 'Value (₹L)', align: 'right' },
            { key: 's', label: 'Status', align: 'right' },
            { key: 'edit', label: '' },
          ]}
          rows={
            roll.rows.length === 0
              ? [[loading ? 'Loading stock…' : 'No stock items yet. Use Add stock item.']]
              : roll.rows
          }
        />
      </Panel>

      <div className="mt-[18px]" />

      <Panel
        title="Open POs — receive against"
        sub={loading ? 'Loading' : `${openPos.length} PO(s) open`}
        bodyless
      >
        <DataTable
          columns={[
            { key: 'p', label: 'PO no.' },
            { key: 'v', label: 'Vendor' },
            { key: 'val', label: 'Value (₹L)', align: 'right' },
            { key: 'pr', label: 'Promised' },
            { key: 's', label: 'Status', align: 'right' },
            { key: 'a', label: '', align: 'right' },
          ]}
          rows={
            openPos.length === 0
              ? [[loading ? 'Loading open POs…' : 'No open POs. Receive against a PO once it is raised.']]
              : openPos.map((po): React.ReactNode[] => {
                  const status = String(po.data.status ?? '');
                  return [
                    <Code key="p">{String(po.data.poNo ?? po.ref)}</Code>,
                    String(po.data.vendor ?? '—'),
                    <span key="val" className="num">{num(po.data.value).toLocaleString('en-IN')}</span>,
                    formatDay(po.data.promised),
                    <Chip key="s" tone={status === 'Released' ? 'ok' : 'info'}>{status}</Chip>,
                    <Button
                      key="a"
                      variant="small"
                      onClick={() =>
                        grnType &&
                        setForm({
                          type: grnType,
                          row: null,
                          prefill: {
                            vendor: po.data.vendor,
                            poRef: String(po.data.poNo ?? po.ref),
                          },
                        })
                      }
                    >
                      Receive
                    </Button>,
                  ];
                })
          }
        />
      </Panel>

      <div className="mt-[18px]" />

      <Panel
        title="Goods receipts"
        sub={loading ? 'Loading' : `${grns.length} GRNs · ${roll.pendingGrns} pending`}
        bodyless
      >
        <DataTable
          columns={[
            { key: 'g', label: 'GRN' },
            { key: 'v', label: 'Vendor' },
            { key: 'i', label: 'Item' },
            { key: 'q', label: 'Qty', align: 'right' },
            { key: 'd', label: 'Date' },
            { key: 's', label: 'Status', align: 'right' },
            { key: 'a', label: 'Approval', align: 'right' },
            { key: 'act', label: '', align: 'right' },
          ]}
          rows={
            grns.length === 0
              ? [[loading ? 'Loading GRNs…' : 'No goods receipts yet. Raise them on the Goods Receipts index.']]
              : grns.map((g): React.ReactNode[] => {
                  const status = String(g.data.status ?? '');
                  const ap = grnApprovalWord(g.ref);
                  // The GRN chain opened on its raise, so the row is already
                  // in approval: the live Waiting state, or its own
                  // in-flight stamp. The Edit hides while it moves; it
                  // comes back on a Returned row (fix and resubmit) and on
                  // settled rows it is gone for good.
                  const inFlight = grnInApproval(g.ref, status);
                  const decided = ap.label === 'Approved' || ap.label === 'Rejected';
                  return [
                    <Code key="g">{g.ref}</Code>,
                    String(g.data.vendor ?? ''),
                    String(g.data.item ?? ''),
                    <span key="q" className="num">{num(g.data.quantity).toLocaleString('en-IN')}</span>,
                    formatDay(g.data.receivedOn),
                    <Chip key="s" tone={GRN_TONE[status] ?? 'mute'}>{status}</Chip>,
                    <Chip key="a" tone={ap.tone}>{ap.label}</Chip>,
                    <span key="act" className="flex justify-end gap-2">
                      {/* Edit until the chain moves; Details once it is in
                          flight or has decided. A Returned row keeps its
                          Edit: fix the receipt and resubmit from the
                          approvals screen. The backend freezes an approved
                          receipt the same way. */}
                      {decided || inFlight ? (
                        <Button
                          variant="primary"
                          className="min-w-[90px] justify-center"
                          disabled={detailBusy}
                          onClick={() => void openGrnDetail(g.ref)}
                        >
                          Details
                        </Button>
                      ) : (
                        <Button variant="primary" className="min-w-[90px] justify-center" onClick={() => setForm({ type: grnType!, row: g })}>
                          Edit
                        </Button>
                      )}
                    </span>,
                  ];
                })
          }
        />
      </Panel>

      {form ? (
        <RecordForm
          type={form.type}
          record={form.row}
          initialValues={form.prefill}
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

      {detail ? (
        <ApprovalDetailsModal state={detail} onClose={() => setDetail(null)} />
      ) : null}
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

function formatDay(value: unknown): string {
  if (!value) return '—';
  const d = new Date(String(value));
  return Number.isNaN(d.getTime())
    ? String(value)
    : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}
