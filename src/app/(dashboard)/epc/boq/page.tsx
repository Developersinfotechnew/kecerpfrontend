'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { RecordForm } from '@/components/RecordForm';
import { ImportExcelModal } from '@/components/ImportExcelModal';
import { useRowApprovals } from '@/lib/row-approvals';
import { ApprovalDetailsModal } from '@/components/ApprovalDetailsModal';
import { NewBoqModal } from '@/components/NewBoqModal';
import { Button, Chip, DataTable, Notice, PageHead, Panel, VitalsRail } from '@/components/ui';
import { deriveBoqLine, lineRate, round2 } from '@/lib/boq-price';
import { projects, records } from '@/lib/services';
import type { ProjectOption } from '@/lib/services';
import type { RecordRow, RecordType } from '@/lib/types';

/** BOQ register key. The fields come from record.seed.ts, not from this file. */
const BOQ_KEY = 'boq_register';

const STATUS_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  'Pending approval': 'warn',
  Approved: 'ok',
  'PR raised': 'info',
  'PO raised': 'info',
  'Partially received': 'info',
  Received: 'ok',
  Superseded: 'mute',
};

/** BOQ and estimation — every total below is computed from stored rows. */
export default function EpcBoqPage() {
  const [type, setType] = useState<RecordType | null>(null);
  const [rows, setRows] = useState<RecordRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [newBoqOpen, setNewBoqOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  // Approval rule: a BOQ line in its chain, or an approved one, shows
  // Details only — the submit already sent the line into approval, and the
  // backend freezes approved rows. Drafts and rework words keep Edit so
  // the raiser can fix and resubmit.
  const { isApproved, hasChain, inApproval, openDetail, detail, setDetail, detailBusy } = useRowApprovals(
    BOQ_KEY,
    rows,
  );
  const [editing, setEditing] = useState<RecordRow | null>(null);
  const [filter, setFilter] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [typeRes, page] = await Promise.all([
        records.type(BOQ_KEY),
        records.list(BOQ_KEY, { limit: 500 }),
      ]);
      setType(typeRes);
      setRows(page.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the BOQ');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = useMemo(() => {
    if (!filter.trim()) {
      // Unfiltered: documents first (by BOQ number), lines of one document
      // together; unnumbered import lines sink to the end.
      return [...rows].sort((a, b) => {
        const an = String(a.data.boqNo ?? '').trim() || '\uFFFF';
        const bn = String(b.data.boqNo ?? '').trim() || '\uFFFF';
        return an === bn
          ? String(a.ref).localeCompare(String(b.ref), undefined, { numeric: true })
          : an.localeCompare(bn);
      });
    }
    const q = filter.trim().toLowerCase();
    return rows.filter((r) =>
      [r.ref, r.data.boqNo, r.data.description, r.data.trade, r.data.vendor, r.data.status]
        .map((v) => String(v ?? '').toLowerCase())
        .some((v) => v.includes(q)),
    );
  }, [rows, filter]);

  // Rollups. Each one sums the stored rows, so they move when the data moves.
  const totals = useMemo(() => {
    let value = 0;
    let ordered = 0;
    let approved = 0;
    let pending = 0;
    let overQty = 0;
    let amountMismatch = 0;

    for (const r of rows) {
      const qty = Number(r.data.quantity) || 0;
      const amount = Number(r.data.amount) || 0;
      const status = String(r.data.status ?? '');
      const orderedQty = Number(r.data.orderedQty) || 0;

      value += amount;
      if (status === 'Approved' || status === 'PR raised' || status === 'PO raised') {
        approved += amount;
      }
      if (status === 'Pending approval') pending += 1;
      if (qty > 0 && orderedQty > qty) overQty += 1;
      // Amount check (client log): qty × rate must equal the carried
      // amount. Rate is ₹, amount is ₹L, so the expected amount is
      // qty × rate ÷ 100000; a gap past ₹1000 flags the line.
      //
      // A line with no bid quantity has nothing to check against: the
      // carried amount is the whole line, and the rate is derived from it
      // (boq-price.ts), so qty × rate can only restate the amount. Such a
      // line is not a mismatch — flagging it made every amount-only import
      // read as broken.
      if (amount > 0 && qty > 0) {
        const expected = (qty * lineRate(r)) / 100_000;
        if (Math.abs(amount - expected) > 0.01) amountMismatch += 1;
      }
    }

    return {
      value,
      approved,
      orderedPct: value > 0 ? Math.round((approved / value) * 100) : 0,
      pending,
      overQty,
      amountMismatch,
      lines: rows.length,
    };
  }, [rows]);

  const pctText = (qty: number, orderedQty: number) => {
    if (!qty) return '—';
    return `${Math.min(100, Math.round((orderedQty / qty) * 100))}%`;
  };

  const money = (n: number) =>
    n.toLocaleString('en-IN', { maximumFractionDigits: 0 });

  return (
    <>
      <PageHead
        title="BOQ & estimation"
        description="The approved BOQ is the reference for every purchase requirement and every unit of material consumed on site. Revisions are versioned and re-approved."
        actions={
          <>
            <Button onClick={() => setImportOpen(true)}>Import from Excel</Button>
            <Button>Revision history</Button>
            <Button
              variant="primary"
              onClick={() => setNewBoqOpen(true)}
            >
              New BOQ
            </Button>
            {/* The full single-item form: Revision, WBS ref, DSR, Attachment
                and every other line field — the path for a line typed field
                by field rather than as part of a multi-item document. */}
            <Button
              onClick={() => {
                setEditing(null);
                setFormOpen(true);
              }}
            >
              Add item
            </Button>
          </>
        }
      />

      {error ? <Notice>{error}</Notice> : null}

      <VitalsRail
        items={[
          {
            label: 'BOQ value',
            value: `₹${money(totals.value)}L`,
            note: `${totals.lines} line items`,
          },
          {
            label: 'Approved value',
            value: `₹${money(totals.approved)}L`,
            unit: `${totals.orderedPct}%`,
            pct: totals.orderedPct,
          },
          {
            label: 'Pending approval',
            value: String(totals.pending),
            note: 'blocked from procurement',
            tone: totals.pending > 0 ? ('warn' as const) : undefined,
          },
          {
            label: 'Over BOQ qty',
            value: String(totals.overQty),
            note: 'ordered beyond the BOQ quantity',
            tone: totals.overQty > 0 ? ('bad' as const) : undefined,
          },
          {
            label: 'Amount check',
            value: String(totals.amountMismatch),
            note: 'line(s) where amount ≠ qty × rate',
            tone: totals.amountMismatch > 0 ? ('bad' as const) : undefined,
          },
        ]}
      />

      <div className="mt-[18px]" />

      <Panel
        title="BOQ line items"
        sub={loading ? 'Loading' : `Showing ${visible.length} of ${rows.length}`}
        bodyless
      >
        <div className="p-3">
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Search code, description, trade or vendor…"
            className="w-full rounded px-2.5 py-2 text-[13px] outline-none sm:w-80"
            style={{
              background: 'var(--panel-2)',
              border: '1px solid var(--line)',
              color: 'var(--ink)',
            }}
          />
        </div>

        <DataTable
          columns={[
            { key: 'ref', label: 'Code' },
            { key: 'no', label: 'BOQ no' },
            { key: 'd', label: 'Description' },
            { key: 'dsr', label: 'DSR' },
            { key: 'u', label: 'Unit' },
            { key: 'q', label: 'BOQ qty', align: 'right' },
            { key: 'o', label: 'Ordered', align: 'right' },
            { key: 's', label: 'Status', align: 'right' },
            { key: 'edit', label: '' },
          ]}
          rows={
            visible.length === 0
              ? [
                  [
                    loading
                      ? 'Loading BOQ items…'
                      : 'No BOQ items yet. Use New BOQ to add a document with its items.',
                  ],
                ]
              : visible.map((r): React.ReactNode[] => {
                  const qty = Number(r.data.quantity) || 0;
                  // The rate is derived when the row carries none (an
                  // amount-only import), and a lump-sum line prices at its
                  // whole amount for its single unit — so the column never
                  // reads ₹0 for a line the register prices.
                  const rate = lineRate(r);
                  const amount = Number(r.data.amount) || 0;
                  const orderedQty = Number(r.data.orderedQty) || 0;
                  const status = String(r.data.status ?? 'Pending approval');
                  // Expected amount in ₹L; a gap past ₹1000 marks the line.
                  // No bid quantity means nothing to check against.
                  const expectedAmount = (qty * rate) / 100_000;
                  const amountOff = amount > 0 && qty > 0 && Math.abs(amount - expectedAmount) > 0.01;
                  return [
                    <span key="ref" className="num text-[12px]" style={{ color: 'var(--muted)' }}>
                      {r.ref}
                    </span>,
                    <span key="no">{String(r.data.boqNo ?? '') || '—'}</span>,
                    String(r.data.description ?? ''),
                    <span key="dsr" style={{ color: 'var(--muted)' }}>
                      {String(r.data.dsrRef ?? '') || '—'}
                    </span>,
                    String(r.data.unit ?? ''),
                    <span key="q" className="num">{qty > 0 ? qty.toLocaleString('en-IN') : '—'}</span>,
                    <span key="o" className="num">{pctText(qty, orderedQty)}</span>,
                    <Chip key="s" tone={STATUS_TONE[status] ?? 'mute'}>{status}</Chip>,
                    <span key="edit" className="flex items-center justify-end gap-2">
                      {isApproved(r.ref) || inApproval(r.ref) ? null : (
                        <Button
                          variant="primary"
                          className="min-w-[90px] justify-center"
                          onClick={() => {
                            setEditing(r);
                            setFormOpen(true);
                          }}
                        >
                          Edit
                        </Button>
                      )}
                      {isApproved(r.ref) || hasChain(r.ref) || inApproval(r.ref) ? (
                        <Button
                          variant="primary"
                          className="min-w-[90px] justify-center"
                          disabled={detailBusy}
                          onClick={() => void openDetail(r.ref)}
                        >
                          Details
                        </Button>
                      ) : null}
                    </span>,
                  ];
                })
          }
        />
      </Panel>

      {newBoqOpen && type ? (
        <NewBoqModal
          type={type}
          onCreated={() => { setNewBoqOpen(false); void load(); }}
          onClose={() => setNewBoqOpen(false)}
        />
      ) : null}

      {formOpen && type ? (
        <RecordForm
          type={type}
          record={editing}
          // Objection 4: qty × rate fills the amount, and a qty typed on an
          // amount-only line derives its rate — the price is never typed.
          // Rate is not even offered as an input while creating a line: it
          // is derived from amount (and qty) via deriveBoqLine and priced on
          // the indent desk. Editing keeps the full field set, so a derived
          // rate can still be inspected and corrected there.
          // Ordered qty / Vendor / PO reference are kept on this register
          // screen: it is the BOQ management surface where later-stage
          // values are tracked. The indent/PR desk hides them instead.
          deriveFrom={deriveBoqLine}
          excludeFields={editing ? [] : ['rate']}
          onCancel={() => setFormOpen(false)}
          onSubmit={async (body) => {
            if (editing) {
              await records.update(BOQ_KEY, editing.id, body);
            } else {
              await records.create(BOQ_KEY, body);
            }
            setFormOpen(false);
            void load();
          }}
        />
      ) : null}

      {importOpen && type ? (
        <ImportExcelModal
          type={type}
          // Objection 4, at the source: a sheet that carries Amount but no
          // Rate imports a line whose money never calculates. Derive the rate
          // from amount ÷ qty on the way in.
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

      {detail ? <ApprovalDetailsModal state={detail} onClose={() => setDetail(null)} /> : null}
    </>
  );
}
