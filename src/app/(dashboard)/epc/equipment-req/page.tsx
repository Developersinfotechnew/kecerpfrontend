'use client';

/**
 * Equipment Req — Execution tab: equipment the site engineer found he needs
 * that is **not in the approved BOQ**. It is raised here as an **indent /
 * PR**, not as a DSR requirement: the form shows the indent/PR shape — item,
 * priority, required-by, raised-by and its item lines — with no BOQ ref, no
 * DSR / task and no value, because there is no BQ line to buy against.
 *
 * It is a distinct screen from DSR Requirements (which buys against an
 * existing BQ line and graduates the requirement into the BOQ register) and
 * from the Indents / PR desk row (which tracks indents against the BOQ
 * balance). Under the hood it is a `purchase_requirements` record with no
 * `boqRef`, so the backend routes it down the full procurement chain
 * (site engineer → PM → Procurement / Mgmt) and on through RFQ → PO — the
 * "same next process of procurement that is already there".
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import { projects, records } from '@/lib/services';
import { Button, Chip, DataTable, Notice, PageHead, Panel } from '@/components/ui';
import { RecordForm } from '@/components/RecordForm';
import { useRowApprovals } from '@/lib/row-approvals';
import { ApprovalDetailsModal } from '@/components/ApprovalDetailsModal';
import { useScopeName } from '@/lib/active-scope';
import type { RecordRow, RecordType } from '@/lib/types';

const PR_KEY = 'purchase_requirements';

// The DSR / BOQ-specific fields are what make a row read as "a DSR
// requirement". An indent / equipment PR has none of them, so they are
// hidden on this screen and the register reads as the indent/PR it is.
const HIDDEN_INDENT_FIELDS = ['discipline', 'dsrRef', 'dsrTask', 'boqRef', 'quantity', 'value', 'budgetCheck'];

const PR_STAGE_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  'Site requirement': 'info',
  'Commercial approval': 'warn',
  'PM approval': 'warn',
  'Mgmt approval': 'warn',
  Approved: 'ok',
  'RFQ sent': 'info',
  'Quotes received': 'info',
  'PO raised': 'ok',
  'Budget check failed': 'bad',
};

function fmtDay(v: unknown): string {
  if (v === null || v === undefined || String(v).trim() === '') return '—';
  const d = new Date(String(v));
  return Number.isNaN(d.getTime())
    ? String(v)
    : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export default function EquipmentReqPage() {
  const [prType, setPrType] = useState<RecordType | null>(null);
  const [prs, setPrs] = useState<RecordRow[]>([]);
  // Which indent's line items are fanned out underneath its row.
  const [openPrs, setOpenPrs] = useState<Set<string>>(new Set());
  const togglePrItems = (ref: string) =>
    setOpenPrs((s) => {
      const next = new Set(s);
      if (next.has(ref)) next.delete(ref);
      else next.add(ref);
      return next;
    });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [projectId, setProjectId] = useState('');
  const scopeName = useScopeName();
  const [allProjects, setAllProjects] = useState<{ id: string; name: string }[]>([]);

  // Follow the top-bar project switcher, the same way the DSR screen does.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const list = await projects.list();
        if (cancelled) return;
        setAllProjects(list.map((p) => ({ id: p.id, name: p.name })));
        if (scopeName) {
          const match = list.find((p) => p.name === scopeName);
          if (match && match.id !== projectId) setProjectId(match.id);
        }
      } catch {
        /* no projects yet */
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeName]);

  // New indent, opened from the header button.
  const [prOpen, setPrOpen] = useState(false);
  // The indent currently being edited (a row's "Edit equipment requirement").
  const [prEdit, setPrEdit] = useState<RecordRow | null>(null);
  const { isApproved, openDetail, detail, setDetail, detailBusy } = useRowApprovals(PR_KEY, prs);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [prPage, prRes] = await Promise.all([
        records.list(PR_KEY, projectId ? { projectId, limit: 300 } : { limit: 300 }),
        records.type(PR_KEY).catch(() => null),
      ]);
      setPrs(prPage.items);
      setPrType(prRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load equipment requirements');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  // An indent / equipment requirement: a PR with no BQ line behind it (no
  // boqRef, and not yet graduated into one). Those are this register.
  const equipmentPrs = useMemo(
    () =>
      prs.filter((pr) => {
        const boq = String(pr.data.boqRef ?? '').trim();
        const graduated = Array.isArray(pr.data.graduatedToBoq) && (pr.data.graduatedToBoq as unknown[]).length > 0;
        return boq === '' && !graduated;
      }),
    [prs],
  );

  // Register rows: one per equipment requirement (indent), its priority,
  // need-by date, live stage and its item lines.
  const rows = useMemo(() => {
    const out: React.ReactNode[][] = [];
    // Before approval the row keeps Edit; once approved only Details.
    const prAction = (pr: RecordRow) =>
      isApproved(pr.ref) ? (
        <Button
          variant="primary"
          className="px-[9px] py-1 text-[12px]"
          disabled={detailBusy}
          onClick={() => void openDetail(pr.ref)}
        >
          Details
        </Button>
      ) : (
        <Button
          variant="small"
          onClick={() => {
            setPrOpen(false);
            setPrEdit(pr);
          }}
        >
          Edit equipment requirement
        </Button>
      );
    const stageCell = (pr: RecordRow, stage: string) => (
      <div className="flex flex-wrap items-center gap-2">
        <Chip tone={PR_STAGE_TONE[stage] ?? 'mute'}>{stage || 'Pending'}</Chip>
        {prAction(pr)}
      </div>
    );

    for (const pr of equipmentPrs) {
      const lines = Array.isArray(pr.data.lines)
        ? ((pr.data.lines as unknown[]) as Record<string, unknown>[])
        : [];
      const items = lines.filter(
        (l) => String(l.item ?? '').trim() !== '' || Number(l.qty ?? 0) > 0,
      );
      const open = openPrs.has(pr.ref);
      const stage = String(pr.data.stage ?? '');
      const priority = String(pr.data.priority ?? '').trim();
      const needBy = pr.data.requiredBy;
      out.push([
        <div key="req" style={{ minWidth: 160 }}>
          <div>{String(pr.data.item ?? '') || '—'}</div>
          <div className="num text-[12px]" style={{ color: 'var(--muted)' }}>
            {pr.ref}
            {items.length > 0 ? (
              <button
                type="button"
                onClick={() => togglePrItems(pr.ref)}
                className="ml-1 underline underline-offset-2"
                style={{ color: 'var(--faint)' }}
              >
                {open ? 'hide' : 'show'} {items.length} line item{items.length > 1 ? 's' : ''}
              </button>
            ) : null}
          </div>
        </div>,
        <div key="pr" style={{ minWidth: 80, color: priority ? 'var(--text)' : 'var(--faint)' }}>
          {priority || '—'}
        </div>,
        <div key="rb" className="num text-[12px]" style={{ minWidth: 90, color: needBy ? 'var(--text)' : 'var(--faint)' }}>
          {needBy ? fmtDay(needBy) : '—'}
        </div>,
        stageCell(pr, stage),
      ]);
      if (open && items.length > 0) {
        for (const [i, it] of items.entries()) {
          out.push([
            <div key={`di${i}`} style={{ paddingLeft: 14, color: 'var(--muted)' }}>
              <span style={{ color: 'var(--faint)' }}>·</span> {String(it.item ?? '')}
              <span style={{ color: 'var(--faint)' }}>
                {' '}· {String(it.qty ?? '')}
                {String(it.uom ?? '').trim() ? ` ${String(it.uom).trim()}` : ''}
              </span>
            </div>,
            <span key={`dp${i}`} />,
            <span key={`dr${i}`} />,
            <span key={`ds${i}`} />,
          ]);
        }
      }
    }
    return out;
  }, [equipmentPrs, openPrs, isApproved, openDetail, detailBusy, togglePrItems]);

  const cols = useMemo(
    () => [
      { key: 'req', label: 'Equipment / item', align: 'left' as const },
      { key: 'pr', label: 'Priority', align: 'left' as const },
      { key: 'rb', label: 'Required by', align: 'left' as const },
      { key: 'prs', label: 'Status', align: 'left' as const },
    ],
    [],
  );

  return (
    <div>
      <PageHead
        title="Equipment Req"
        description={`${equipmentPrs.length} equipment requirement${equipmentPrs.length === 1 ? '' : 's'} not yet in the BOQ — raised as indent / PR, on the full procurement chain`}
        actions={
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="h-9 rounded-md border border-[var(--line)] bg-white px-3 text-sm"
              style={{ minWidth: 220 }}
              aria-label="Filter by project"
            >
              <option value="">All projects</option>
              {allProjects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <Button
              variant="primary"
              disabled={!prType}
              onClick={() => {
                setPrEdit(null);
                setPrOpen(true);
              }}
            >
              New equipment requirement
            </Button>
          </div>
        }
      />

      {error ? <Notice>{error}</Notice> : null}

      {loading ? (
        <div className="py-10 text-center text-[13px]" style={{ color: 'var(--muted)' }}>Loading…</div>
      ) : (
        <Panel title="Equipment requirements (indents / PR)">
          <DataTable
            columns={cols}
            rows={rows}
            empty={
              'No equipment requirement is raised yet — use “New equipment requirement” to add the first one. This is for equipment not yet in the BOQ; items bought against a BQ line live under DSR Requirements.'
            }
          />
        </Panel>
      )}

      {prOpen && prType ? (
        <RecordForm
          type={prType}
          record={null}
          initialValues={{}}
          initialProjectId={projectId || undefined}
          // The indent/PR shape: no DSR, task, BOQ ref, quantity or value —
          // an item not in the BOQ has no BQ line to attach to, so it is a
          // plain requirement on its own line items.
          excludeFields={HIDDEN_INDENT_FIELDS}
          onCancel={() => setPrOpen(false)}
          onSubmit={async (body) => {
            await records.create(PR_KEY, body);
            setPrOpen(false);
            void load();
          }}
        />
      ) : null}

      {detail ? <ApprovalDetailsModal state={detail} onClose={() => setDetail(null)} /> : null}

      {prEdit && prType ? (
        <RecordForm
          type={prType}
          record={prEdit}
          excludeFields={HIDDEN_INDENT_FIELDS}
          onCancel={() => setPrEdit(null)}
          onSubmit={async (body) => {
            await records.update(PR_KEY, prEdit.id, body);
            setPrEdit(null);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}
