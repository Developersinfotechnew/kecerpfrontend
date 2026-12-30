'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { RecordForm } from '@/components/RecordForm';
import { Bar, Button, Chip, DataTable, Notice, PageHead, Panel, VitalsRail } from '@/components/ui';
import { records } from '@/lib/services';
import { L } from '@/lib/project-data';
import type { RecordRow, RecordType } from '@/lib/types';

const BUDGETS_KEY = 'cost_budgets';
const BOOKINGS_KEY = 'cost_bookings';
const CLAIMS_KEY = 'claims_register';

const STATUS_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  'On track': 'ok',
  Watch: 'warn',
  'Over budget': 'bad',
  Frozen: 'mute',
  Booked: 'ok',
  Reversed: 'mute',
  'Under review': 'warn',
};

const num = (v: unknown) => Number(v) || 0;

/** Project costing — budgets against committed and actual, all from records. */
export default function EpcCostingPage() {
  const [budgetType, setBudgetType] = useState<RecordType | null>(null);
  const [bookingType, setBookingType] = useState<RecordType | null>(null);
  const [budgets, setBudgets] = useState<RecordRow[]>([]);
  const [bookings, setBookings] = useState<RecordRow[]>([]);
  const [claims, setClaims] = useState<RecordRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<{ type: RecordType; row: RecordRow | null } | null>(null);
  // Per-panel filters. They cut the table only — the vitals rail above keeps
  // reading the whole register, so a filtered view never reshapes the totals.
  const [costStatus, setCostStatus] = useState('');
  const [costOverOnly, setCostOverOnly] = useState(false);
  const [bkCategory, setBkCategory] = useState('');
  const [bkStatus, setBkStatus] = useState('');
  const [bkAmountMin, setBkAmountMin] = useState('');
  const [bkFrom, setBkFrom] = useState('');
  const [bkTo, setBkTo] = useState('');
  const [clmDir, setClmDir] = useState('');
  const [clmSt, setClmSt] = useState('');
  const [clmOwner, setClmOwner] = useState('');
  const [clmAmountMin, setClmAmountMin] = useState('');

  const distinct = (rows: RecordRow[], fieldKey: string): string[] =>
    [...new Set(rows.map((r) => String(r.data[fieldKey] ?? '').trim()).filter(Boolean))].sort();
  const costStatuses = useMemo(() => distinct(budgets, 'status'), [budgets]);
  const bkCategories = useMemo(() => distinct(bookings, 'category'), [bookings]);
  const bkStatuses = useMemo(() => distinct(bookings, 'status'), [bookings]);
  const clmDirections = useMemo(() => distinct(claims, 'direction'), [claims]);
  const clmStatuses = useMemo(() => distinct(claims, 'status'), [claims]);
  const clmOwners = useMemo(() => distinct(claims, 'owner'), [claims]);


  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [bRes, kRes, cPage] = await Promise.all([
        Promise.all([records.type(BUDGETS_KEY), records.list(BUDGETS_KEY, { limit: 300 })]),
        Promise.all([records.type(BOOKINGS_KEY), records.list(BOOKINGS_KEY, { limit: 300 })]),
        records.list(CLAIMS_KEY, { limit: 300 }),
      ]);
      setBudgetType(bRes[0]);
      setBookingType(kRes[0]);
      setBudgets(bRes[1].items);
      setBookings(kRes[1].items);
      setClaims(cPage.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load costing records');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Actual spend comes from booked cost entries grouped by category. The budget
  // row carries its own actual figure too, so the screen prefers the bookings
  // when they exist and falls back to the stored value when none have been made.
  const totals = useMemo(() => {
    const booked = new Map<string, number>();
    for (const b of bookings) {
      const status = String(b.data.status ?? '');
      if (status === 'Reversed') continue;
      const category = String(b.data.category ?? '').trim();
      if (!category) continue;
      booked.set(category, (booked.get(category) ?? 0) + num(b.data.amount));
    }

    let budget = 0;
    let committed = 0;
    let actual = 0;
    let forecast = 0;
    let overBudget = 0;
    let bookedTotal = 0;
    const rows: {
      ref: string;
      category: string;
      budget: number;
      committed: number;
      actual: number;
      forecast: number;
      balance: number;
      utilisation: number;
      variance: number;
      status: string;
    }[] = [];

    for (const b of budgets) {
      const category = String(b.data.category ?? '');
      const bValue = num(b.data.budget);
      const cValue = num(b.data.committed);
      const kActual = booked.get(category) ?? null;
      const aValue = kActual ?? num(b.data.actual);

      const fValue = num(b.data.forecast);
      budget += bValue;
      committed += cValue;
      actual += aValue;
      forecast += fValue;
      if (aValue > bValue) overBudget += 1;

      rows.push({
        ref: b.ref,
        category,
        budget: bValue,
        committed: cValue,
        actual: aValue,
        forecast: fValue,
        balance: bValue - aValue,
        utilisation: bValue > 0 ? Math.round((aValue / bValue) * 100) : 0,
        variance: aValue - bValue,
        status: String(b.data.status ?? ''),
      });
    }

    for (const value of booked.values()) bookedTotal += value;

    return {
      budget,
      committed,
      actual,
      forecast,
      balance: budget - actual,
      committedPct: budget > 0 ? Math.round((committed / budget) * 100) : 0,
      actualPct: budget > 0 ? Math.round((actual / budget) * 100) : 0,
      marginPct: budget > 0 ? ((budget - actual) / budget) * 100 : 0,
      forecastMarginPct:
        budget > 0 && forecast > 0 ? ((budget - forecast) / budget) * 100 : null,
      openClaims: claims
        .filter((c) => !['Closed', 'Rejected'].includes(String(c.data.status)))
        .reduce((sum, c) => sum + num(c.data.amount), 0),
      overBudget,
      rows,
      bookings: bookings.filter((b) => String(b.data.status ?? '') !== 'Reversed').length,
      bookedTotal,
    };
  }, [budgets, bookings, claims]);

  // "Over budget" reads the live balance, not just the stored status word —
  // a category whose bookings blew past its budget shows even if the word is
  // still 'On track'.
  const visibleCostRows = totals.rows.filter((r) => {
    if (costStatus && r.status !== costStatus) return false;
    if (costOverOnly && r.balance >= 0) return false;
    return true;
  });
  const floorOf = (raw: string): number | null => {
    const t = raw.trim();
    if (t === '') return null;
    const n = Number(t);
    return Number.isNaN(n) ? null : n;
  };
  const bkFloor = floorOf(bkAmountMin);
  const visibleBookings = bookings.filter((b) => {
    if (bkCategory && String(b.data.category ?? '').trim() !== bkCategory) return false;
    if (bkStatus && String(b.data.status ?? '').trim() !== bkStatus) return false;
    if (bkFloor !== null && num(b.data.amount) < bkFloor) return false;
    const day = String(b.data.date ?? '').slice(0, 10);
    if (bkFrom && (!day || day < bkFrom)) return false;
    if (bkTo && (!day || day > bkTo)) return false;
    return true;
  });
  const clmFloor = floorOf(clmAmountMin);
  const visibleClaims = claims.filter((c) => {
    if (clmDir && String(c.data.direction ?? '').trim() !== clmDir) return false;
    if (clmSt && String(c.data.status ?? '').trim() !== clmSt) return false;
    if (clmOwner && String(c.data.owner ?? '').trim() !== clmOwner) return false;
    if (clmFloor !== null && num(c.data.amount) < clmFloor) return false;
    return true;
  });

  return (
    <>
      <PageHead
        title="Project costing"
        description="Budget against committed and actual cost by category, with the margin position for the project."
        actions={
          <>
            <Button onClick={() => bookingType && setForm({ type: bookingType, row: null })}>
              Book cost
            </Button>
            <Button variant="primary" onClick={() => budgetType && setForm({ type: budgetType, row: null })}>
              Add cost category
            </Button>
          </>
        }
      />

      {error ? <Notice>{error}</Notice> : null}

      <VitalsRail
        items={[
          { label: 'Budget', value: L(totals.budget), note: `${budgets.length} categories` },
          {
            label: 'Committed',
            value: L(totals.committed),
            pct: totals.committedPct,
            note: 'Against raised POs',
          },
          {
            label: 'Actual booked',
            value: L(totals.actual),
            pct: totals.actualPct,
            note: `${totals.bookings} bookings`,
          },
          { label: 'Balance', value: L(totals.balance), note: 'Budget less actual' },
          {
            label: 'Forecast (EAC)',
            value: totals.forecast > 0 ? L(totals.forecast) : '—',
            note: totals.forecastMarginPct !== null ? `Margin ${totals.forecastMarginPct.toFixed(1)}%` : 'No forecast',
          },
          {
            label: 'Margin position',
            value: `${totals.marginPct.toFixed(1)}%`,
            tone: totals.marginPct < 15 ? ('warn' as const) : undefined,
            note: totals.overBudget > 0 ? `${totals.overBudget} over budget` : 'Within budget',
          },
          {
            label: 'Open claims',
            value: L(totals.openClaims),
            tone: totals.openClaims > 0 ? ('warn' as const) : undefined,
            note: 'Excluding closed and rejected',
          },
        ]}
      />

      <div className="mt-[18px]" />

      <Panel
        title="Cost by category"
        sub={loading ? 'Loading' : `₹ in lakh · ${visibleCostRows.length} categor${visibleCostRows.length === 1 ? 'y' : 'ies'}`}
        bodyless
      >
        <div className="mb-3 flex flex-wrap gap-2">
          <select
            value={costStatus}
            onChange={(e) => setCostStatus(e.target.value)}
            className="rounded px-2.5 py-2 text-[13px] outline-none"
            style={{ background: 'var(--panel-2)', border: '1px solid var(--line)', color: 'var(--ink)' }}
          >
            <option value="">All statuses</option>
            {costStatuses.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <label
            className="flex items-center gap-2 rounded px-2.5 py-2 text-[13px]"
            style={{ background: 'var(--panel-2)', border: '1px solid var(--line)', color: 'var(--ink)' }}
          >
            <input
              type="checkbox"
              checked={costOverOnly}
              onChange={(e) => setCostOverOnly(e.target.checked)}
            />
            Over budget only
          </label>
        </div>
        <DataTable
          columns={[
            { key: 'c', label: 'Category' },
            { key: 'b', label: 'Budget', align: 'right' },
            { key: 'cm', label: 'Committed', align: 'right' },
            { key: 'a', label: 'Actual', align: 'right' },
            { key: 'fc', label: 'Forecast', align: 'right' },
            { key: 'bal', label: 'Balance', align: 'right' },
            { key: 'u', label: 'Utilisation' },
            { key: 'v', label: 'Variance', align: 'right' },
            { key: 's', label: 'Status', align: 'right' },
            { key: 'edit', label: '' },
          ]}
          rows={
            visibleCostRows.length === 0
              ? [[(costStatus || costOverOnly) ? 'No categories match this filter.' : loading ? 'Loading budgets…' : 'No cost categories yet. Use Add cost category.']]
              : visibleCostRows.map((r): React.ReactNode[] => {
                  const over = r.balance < 0;
                  return [
                    r.category,
                    <span key="b" className="num">{L(r.budget)}</span>,
                    <span key="cm" className="num">{L(r.committed)}</span>,
                    <span key="a" className="num">{L(r.actual)}</span>,
                    <span key="fc" className="num" style={{ color: r.forecast > 0 && r.forecast > r.budget ? 'var(--red)' : 'var(--muted)' }}>
                      {r.forecast > 0 ? L(r.forecast) : '—'}
                    </span>,
                    <span key="bal" className="num" style={over ? { color: 'var(--red)' } : undefined}>
                      {L(r.balance)}
                    </span>,
                    <Bar
                      key="u"
                      pct={Math.min(100, r.utilisation)}
                      tone={over ? 'bad' : r.utilisation >= 90 ? 'warn' : undefined}
                    />,
                    <span key="v" className="num" style={r.variance > 0 ? { color: 'var(--red)' } : undefined}>
                      {r.variance > 0 ? `+${L(r.variance)}` : L(r.variance)}
                    </span>,
                    <Chip key="s" tone={STATUS_TONE[r.status] ?? 'mute'}>{r.status}</Chip>,
                    <Button key="edit" onClick={() => setForm({ type: budgetType!, row: budgets.find((b) => b.ref === r.ref)! })}>
                      Edit
                    </Button>,
                  ];
                })
          }
        />
      </Panel>

      <div className="mt-[18px]" />

      <Panel
        title="Cost bookings"
        sub={loading ? 'Loading' : `${visibleBookings.length} booked · ${L(visibleBookings.reduce((s, b) => s + num(b.data.amount), 0))}`}
        bodyless
      >
        <div className="mb-3 flex flex-wrap gap-2">
          <select
            value={bkCategory}
            onChange={(e) => setBkCategory(e.target.value)}
            className="rounded px-2.5 py-2 text-[13px] outline-none"
            style={{ background: 'var(--panel-2)', border: '1px solid var(--line)', color: 'var(--ink)' }}
          >
            <option value="">All categories</option>
            {bkCategories.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          <select
            value={bkStatus}
            onChange={(e) => setBkStatus(e.target.value)}
            className="rounded px-2.5 py-2 text-[13px] outline-none"
            style={{ background: 'var(--panel-2)', border: '1px solid var(--line)', color: 'var(--ink)' }}
          >
            <option value="">All statuses</option>
            {bkStatuses.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <input
            type="number"
            min="0"
            value={bkAmountMin}
            onChange={(e) => setBkAmountMin(e.target.value)}
            placeholder="Amount ₹L (at least)"
            className="rounded px-2.5 py-2 text-[13px] outline-none"
            style={{ background: 'var(--panel-2)', border: '1px solid var(--line)', color: 'var(--ink)' }}
          />
          <input
            type="date"
            value={bkFrom}
            onChange={(e) => setBkFrom(e.target.value)}
            aria-label="Booked on (from)"
            className="rounded px-2.5 py-2 text-[13px] outline-none"
            style={{ background: 'var(--panel-2)', border: '1px solid var(--line)', color: 'var(--ink)' }}
          />
          <input
            type="date"
            value={bkTo}
            onChange={(e) => setBkTo(e.target.value)}
            aria-label="Booked on (to)"
            className="rounded px-2.5 py-2 text-[13px] outline-none"
            style={{ background: 'var(--panel-2)', border: '1px solid var(--line)', color: 'var(--ink)' }}
          />
        </div>
        <DataTable
          columns={[
            { key: 'd', label: 'Date' },
            { key: 'r', label: 'Reference' },
            { key: 'c', label: 'Category' },
            { key: 'de', label: 'Description' },
            { key: 'a', label: 'Amount (₹L)', align: 'right' },
            { key: 's', label: 'Status', align: 'right' },
            { key: 'edit', label: '' },
          ]}
          rows={
            visibleBookings.length === 0
              ? [[(bkCategory || bkStatus || bkAmountMin.trim() || bkFrom || bkTo) ? 'No bookings match this filter.' : loading ? 'Loading bookings…' : 'No cost bookings yet. Use Book cost.']]
              : visibleBookings.map((b): React.ReactNode[] => {
                  const status = String(b.data.status ?? '');
                  return [
                    <Code key="d">{formatDay(b.data.date)}</Code>,
                    <Code key="r">{b.ref}</Code>,
                    String(b.data.category ?? ''),
                    String(b.data.description ?? ''),
                    <span key="a" className="num">{L(num(b.data.amount))}</span>,
                    <Chip key="s" tone={STATUS_TONE[status] ?? 'mute'}>{status}</Chip>,
                    <Button key="edit" onClick={() => setForm({ type: bookingType!, row: b })}>
                      Edit
                    </Button>,
                  ];
                })
          }
        />
      </Panel>

      <div className="mt-[18px]" />

      <Panel
        title="Claims"
        sub={loading ? 'Loading' : `${visibleClaims.length} claims · open ${L(totals.openClaims)}`}
        bodyless
      >
        <div className="mb-3 flex flex-wrap gap-2">
          <select
            value={clmDir}
            onChange={(e) => setClmDir(e.target.value)}
            className="rounded px-2.5 py-2 text-[13px] outline-none"
            style={{ background: 'var(--panel-2)', border: '1px solid var(--line)', color: 'var(--ink)' }}
          >
            <option value="">All directions</option>
            {clmDirections.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
          <select
            value={clmSt}
            onChange={(e) => setClmSt(e.target.value)}
            className="rounded px-2.5 py-2 text-[13px] outline-none"
            style={{ background: 'var(--panel-2)', border: '1px solid var(--line)', color: 'var(--ink)' }}
          >
            <option value="">All statuses</option>
            {clmStatuses.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <select
            value={clmOwner}
            onChange={(e) => setClmOwner(e.target.value)}
            className="rounded px-2.5 py-2 text-[13px] outline-none"
            style={{ background: 'var(--panel-2)', border: '1px solid var(--line)', color: 'var(--ink)' }}
          >
            <option value="">All owners</option>
            {clmOwners.map((o) => (
              <option key={o} value={o}>{o}</option>
            ))}
          </select>
          <input
            type="number"
            min="0"
            value={clmAmountMin}
            onChange={(e) => setClmAmountMin(e.target.value)}
            placeholder="Amount ₹L (at least)"
            className="rounded px-2.5 py-2 text-[13px] outline-none"
            style={{ background: 'var(--panel-2)', border: '1px solid var(--line)', color: 'var(--ink)' }}
          />
        </div>
        <DataTable
          columns={[
            { key: 'ref', label: 'Reference' },
            { key: 'desc', label: 'Claim' },
            { key: 'dir', label: 'Direction' },
            { key: 'cat', label: 'Category' },
            { key: 'amt', label: 'Amount (₹L)', align: 'right' },
            { key: 'owner', label: 'Owner' },
            { key: 'due', label: 'Due' },
            { key: 'status', label: 'Status', align: 'right' },
          ]}
          rows={
            visibleClaims.length === 0
              ? [[(clmDir || clmSt || clmOwner || clmAmountMin.trim()) ? 'No claims match this filter.' : loading ? 'Loading claims…' : 'No claims recorded. Open the Claims register under Commercial.']]
              : visibleClaims.map((c): React.ReactNode[] => {
                  const status = String(c.data.status ?? '');
                  const open = !['Closed', 'Rejected'].includes(status);
                  return [
                    <Code key="ref">{c.ref}</Code>,
                    <span key="desc" className="text-[12.5px]">{String(c.data.description ?? '')}</span>,
                    <Chip key="dir" tone={c.data.direction === 'Vendor claim' ? 'info' : 'warn'}>
                      {String(c.data.direction ?? '')}
                    </Chip>,
                    <span key="cat" className="text-[12.5px]" style={{ color: 'var(--muted)' }}>
                      {String(c.data.category ?? '') || '—'}
                    </span>,
                    <span key="amt" className="num">{L(num(c.data.amount))}</span>,
                    <span key="o" className="text-[12.5px]">{String(c.data.owner ?? '')}</span>,
                    <Code key="due">{formatDay(c.data.dueDate)}</Code>,
                    <Chip key="status" tone={open ? 'warn' : 'mute'}>{status}</Chip>,
                  ];
                })
          }
        />
      </Panel>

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
