'use client';

/**
 * DSR Requirements — Execution tab: a purchase requirement is raised against
 * a specific task / sub task of a daily site report, not the report as a
 * whole. Pick a DSR, pick one of its plan tasks (main task, sub task or any
 * deeper level — the `›` chain names the level), and the PR form opens
 * pre-filled with that task and the DSR's back-reference. PRs already
 * raised off the same DSRs are listed below each task so nothing is
 * raised twice.
 *
 * The requirement itself is the existing `purchase_requirements` register
 * (the DSR row's "Raise requirement" flow is unchanged); nothing here
 * touches quotes, comparisons or awards.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import { projects, records } from '@/lib/services';
import { Button, Chip, DataTable, Notice, PageHead, Panel } from '@/components/ui';
import { RecordForm } from '@/components/RecordForm';
import { useRowApprovals } from '@/lib/row-approvals';
import { ApprovalDetailsModal } from '@/components/ApprovalDetailsModal';
import { useScopeName } from '@/lib/active-scope';
import type { RecordRow, RecordType } from '@/lib/types';

const DSR_KEY = 'dsr_entries';
const PR_KEY = 'purchase_requirements';
const BOQ_KEY = 'boq_register';

const PR_STAGE_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  'Site requirement': 'info',
  'BOQ check': 'warn',
  'Commercial approval': 'warn',
  'PM approval': 'warn',
  'Mgmt approval': 'warn',
  'RFQ sent': 'info',
  'Quotes received': 'info',
  'PO raised': 'ok',
  'Budget check failed': 'bad',
  'BOQ not approved': 'bad',
};

interface DsrTaskRow {
  dsr: RecordRow;
  dsrIdx: number;
  taskIdx: number;
  label: string;
}

/** The task name of a plan row, its on-demand sub-task list, or the legacy
 *  level keys on older DSRs — one chain of names, empties dropped. */
function taskChain(row: Record<string, unknown>): string[] {
  const main = String(row.mainTask ?? row.task ?? '').trim();
  const subs = Array.isArray(row.subTasks)
    ? (row.subTasks as unknown[]).map((s) => String(s ?? '').trim()).filter((s) => s !== '')
    : [row.subTask, row.subTaskL2, row.subTaskL3, row.subTaskL4, row.activity]
        .map((s) => String(s ?? '').trim())
        .filter((s) => s !== '');
  return [main, ...subs].filter((s) => s !== '');
}

function fmtDay(v: unknown): string {
  if (v === null || v === undefined || String(v).trim() === '') return '—';
  const d = new Date(String(v));
  return Number.isNaN(d.getTime())
    ? String(v)
    : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export default function DsrPrsPage() {
  const [prType, setPrType] = useState<RecordType | null>(null);
  // The BOQ register, listed globally (BQ refs are global codes): a DSR row
  // belongs to a BOQ number when some BOQ item points at it via dsrRef.
  const [boqRows, setBoqRows] = useState<RecordRow[]>([]);
  const [dsrs, setDsrs] = useState<RecordRow[]>([]);
  const [prs, setPrs] = useState<RecordRow[]>([]);
  // Which PR sub-rows have their line items fanned out underneath.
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
  // Filter the raisable-task list to one BOQ number: a DSR belongs to a
  // number while some BOQ item of that number points at it (dsrRef).
  // Reset when the project changes — the join options are per-project.
  const [boqNoFilter, setBoqNoFilter] = useState('');
  // Deep-link target: ?dsr=DSR-0033 (from the DSR register's "Requirements"
  // button) narrows the screen to that DSR's tasks.
  const [dsrFilter, setDsrFilter] = useState('');
  useEffect(() => {
    const m = new URLSearchParams(window.location.search).get('dsr');
    if (m) setDsrFilter(m);
  }, []);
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

  // PR form: opens pre-filled with the picked task chain, its DSR ref and
  // the project, like the DSR row's own raise flow.
  const [prOpen, setPrOpen] = useState(false);
  // The PR currently being edited (a sub-row's "Edit DSR requirement").
  const [prEdit, setPrEdit] = useState<RecordRow | null>(null);
  const [prPrefill, setPrPrefill] = useState<{ item: string; dsrRef: string; dsrTask: string; project: string | null } | null>(null);
  // The register's own approval rule on the PR sub-rows: while the chain is
  // open or settled the row shows Details only; drafts and rework keep Edit.
  const { isApproved, inApproval, openDetail, detail, setDetail, detailBusy } =
    useRowApprovals(PR_KEY, prs);
  // The BOQ register, so the dialog's "BOQ ref" is a select of real lines
  // rather than free text. Listed globally, the same way the BQ screen lists
  // it (BQ refs are globally unique BQ-#### codes the RFQ/PO screens join
  // on). Loaded lazily when a requirement is raised.
  const [boqRefs, setBoqRefs] = useState<{ ref: string; desc: string }[]>([]);

  const loadBoqRefs = useCallback(async () => {
    try {
      const page = await records.list(BOQ_KEY, { limit: 500 });
      const seen = new Set<string>();
      setBoqRefs(
        page.items
          .map((r) => ({ ref: r.ref, desc: String(r.data.description ?? r.ref).trim() }))
          .filter((x) => x.ref && !seen.has(x.ref) && (seen.add(x.ref), true)),
      );
    } catch {
      setBoqRefs([]);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [dsrPage, prPage, prRes] = await Promise.all([
        records.list(DSR_KEY, projectId ? { projectId, limit: 300 } : { limit: 300 }),
        records.list(PR_KEY, projectId ? { projectId, limit: 300 } : { limit: 300 }),
        records.type(PR_KEY).catch(() => null),
      ]);
      setDsrs(dsrPage.items);
      setPrs(prPage.items);
      setPrType(prRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load requirements');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  // The BOQ register, listed globally — BQ refs are global codes and items
  // point at DSRs via dsrRef, so the filter join never scopes by project.
  useEffect(() => {
    void records
      .list(BOQ_KEY, { limit: 500 })
      .then((page) => setBoqRows(page.items))
      .catch(() => setBoqRows([]));
  }, []);

  // The distinct BOQ numbers this screen's DSRs are referenced from: a DSR
  // belongs to a number while some BOQ item of that number carries its ref.
  const boqNoOptions = useMemo(() => {
    const dsrRefs = new Set(dsrs.map((d) => d.ref));
    const seen = new Set<string>();
    for (const r of boqRows) {
      if (!dsrRefs.has(String(r.data.dsrRef ?? '').trim())) continue;
      const no = String(r.data.boqNo ?? '').trim();
      if (no !== '') seen.add(no);
    }
    return [...seen];
  }, [boqRows, dsrs]);

  // The filtered task list: one DSR ref (the deep link) and/or one BOQ
  // number narrow the screen's DSRs; the tasks under them follow.
  const filteredDsrs = useMemo(() => {
    let out = dsrs;
    if (dsrFilter) out = out.filter((d) => d.ref === dsrFilter.trim());
    if (boqNoFilter) {
      const set = new Set(
        boqRows
          .filter((r) => String(r.data.boqNo ?? '').trim() === boqNoFilter)
          .map((r) => String(r.data.dsrRef ?? '').trim()),
      );
      out = out.filter((d) => set.has(d.ref));
    }
    return out;
  }, [dsrs, boqRows, boqNoFilter, dsrFilter]);

  // One row per raisable task: every plan-task row on a DSR that names a
  // task, plus the legacy single-pick fields on older DSRs.
  const tasks = useMemo(() => {
    const out: DsrTaskRow[] = [];
    filteredDsrs.forEach((dsr, dsrIdx) => {
      const plan: Array<Record<string, unknown>> = Array.isArray(dsr.data.planTasks)
        ? (dsr.data.planTasks as Array<Record<string, unknown>>).filter((x) => x && typeof x === 'object')
        : [];
      plan.forEach((row, taskIdx) => {
        const chain = taskChain(row);
        if (chain.length > 0) {
          out.push({ dsr, dsrIdx, taskIdx, label: chain.join(' › ') });
        }
      });
      // Legacy DSRs kept their single-pick fields (the same keys the DSR
      // screen reads); make those raisable too.
      if (plan.length === 0) {
        const legacy = [dsr.data.planTask, dsr.data.subTask, dsr.data.mainTask]
          .map((v) => String(v ?? '').trim())
          .filter((s) => s !== '');
        if (legacy.length > 0) {
          out.push({ dsr, dsrIdx, taskIdx: -1, label: legacy.join(' › ') });
        }
      }
    });
    return out;
  }, [filteredDsrs]);

  // PRs already raised off the DSRs on this screen, so a task with open
  // requirements reads at a glance instead of being raised again.
  const prsByDsr = useMemo(() => {
    const refs = new Set(tasks.map((t) => t.dsr.ref));
    const map = new Map<string, RecordRow[]>();
    for (const pr of prs) {
      const ref = String(pr.data.dsrRef ?? '').trim();
      if (!refs.has(ref)) continue;
      const list = map.get(ref) ?? [];
      list.push(pr);
      map.set(ref, list);
    }
    return map;
  }, [tasks, prs]);

  // One table, not two: under each raisable task its already-raised PRs sit
  // as indented sub-rows (the PR's item, its line-item count and its stage),
  // so "what was raised off this task, and where is it" reads in place.
  const { taskRows: dsrTaskRows, unfiledRows, unfiledCount } = useMemo(() => {
    const rows: React.ReactNode[][] = [];
    // The screen's unfiled PRs: their own panel below, not sub-rows under
    // the task table's three columns (that reuse is what read as "bad UI").
    const unRows: React.ReactNode[][] = [];
    const placed = new Set<RecordRow>();
    // One stage + action builder for task sub-rows and the unfiled panel:
    // the register's own rule (Edit while draft / rework, Details once the
    // chain is live or settled). Task sub-rows keep the button beside the
    // chip; the unfiled panel gives the button its own column.
    const prAction = (pr: RecordRow) =>
      inApproval(pr.ref) || isApproved(pr.ref) ? (
        <Button variant="small" disabled={detailBusy} onClick={() => void openDetail(pr.ref)}>
          Details
        </Button>
      ) : (
        <Button
          variant="small"
          onClick={() => {
            setPrOpen(false);
            setPrEdit(pr);
            void loadBoqRefs();
          }}
        >
          Edit DSR requirement
        </Button>
      );
    const stageCell = (pr: RecordRow, stage: string) => (
      <div className="flex flex-wrap items-center gap-2">
        <Chip tone={PR_STAGE_TONE[stage] ?? 'mute'}>{stage || '—'}</Chip>
        {prAction(pr)}
      </div>
    );
    for (const t of tasks) {
      const chain = t.label.split(' › ');
      // This task's own PRs: raised against the same chain label. The first
      // task of the DSR also carries any PR whose task label no longer
      // matches (renamed tasks, legacy rows without dsrTask).
      const allOfDsr = prsByDsr.get(t.dsr.ref) ?? [];
      const prsOfTask = allOfDsr.filter(
        (pr) => placed.has(pr) || String(pr.data.dsrTask ?? '').trim() === t.label,
      );
      prsOfTask.forEach((pr) => placed.add(pr));
      rows.push([
        // DSR cell: the ref, its day underneath — one identity block.
        <div key="dsr" style={{ minWidth: 90 }}>
          <span className="num font-medium">{t.dsr.ref}</span>
          <div className="num text-[11px]" style={{ color: 'var(--muted)' }}>{fmtDay(t.dsr.data.date)}</div>
        </div>,
        // The level chain: the main task in ink, each sub task under it.
        <div key="task" style={{ minWidth: 220, maxWidth: 420 }}>
          <span className="font-medium">{chain[0]}</span>
          {chain.slice(1).map((seg, i) => (
            <div key={i} className="flex items-center gap-1.5" style={{ paddingLeft: 10 + i * 12 }}>
              <span style={{ color: 'var(--faint)' }}>└</span>
              <span style={{ color: 'var(--text)' }}>{seg}</span>
            </div>
          ))}
          <div className="text-[10.5px]" style={{ color: 'var(--faint)' }}>
            {chain.length} level{chain.length > 1 ? 's' : ''} deep
          </div>
        </div>,
        // The raise action is the header's "New DSR requirement" button only
        // — per-row buttons read as one too many in the table.
        prsOfTask.length > 0 ? (
          <Chip key="prs" tone="ok">{prsOfTask.length} PR{prsOfTask.length > 1 ? 's' : ''} raised</Chip>
        ) : (
          <Chip key="prs" tone="mute">none yet</Chip>
        ),
      ]);
      // Sub-rows: each PR already raised off this DSR, indented under the
      // task it was raised for. The PR's own line items (cement, TMT,
      // shuttering…) ride on its `lines` table, so the count reads at a
      // glance; the head item is the legacy single-line field.
      for (const pr of prsOfTask) {
        const stage = String(pr.data.stage ?? '');
        const lines = Array.isArray(pr.data.lines)
          ? ((pr.data.lines as unknown[]) as Record<string, unknown>[])
          : [];
        // Drop legacy/empty rows so "show 2 items" never lists blanks.
        const items = lines.filter(
          (l) => String(l.item ?? '').trim() !== '' || Number(l.qty ?? 0) > 0,
        );
        const open = openPrs.has(pr.ref);
        rows.push([
          <span key="ref" className="num text-[11px]" style={{ color: 'var(--faint)', paddingLeft: 10 }}>
            └ {pr.ref}
          </span>,
          <div key="item" style={{ paddingLeft: 10, color: 'var(--muted)' }}>
            {String(pr.data.item ?? '') || '—'}
            {items.length > 0 ? (
              <button
                type="button"
                onClick={() => togglePrItems(pr.ref)}
                className="ml-2 text-[11px] underline underline-offset-2"
                style={{ color: 'var(--faint)' }}
              >
                {open ? 'hide' : 'show'} {items.length} line item{items.length > 1 ? 's' : ''}
              </button>
            ) : null}
          </div>,
          stageCell(pr, stage),
        ]);
        // Detail row: each line item (description · qty · UoM) fanned out.
        if (open && items.length > 0) {
          for (const [i, it] of items.entries()) {
            rows.push([
              <span key={`d${i}`} />,
              <div key={`di${i}`} style={{ paddingLeft: 30, color: 'var(--muted)' }}>
                <span style={{ color: 'var(--faint)' }}>·</span> {String(it.item ?? '')}
                <span style={{ color: 'var(--faint)' }}>
                  {' '}· {String(it.qty ?? '')}
                  {String(it.uom ?? '').trim() ? ` ${String(it.uom).trim()}` : ''}
                </span>
              </div>,
              <span key={`ds${i}`} />,
            ]);
          }
        }
      }
    }
    // Catch-all: a PR raised via the header button carries no task label
    // (or its DSR isn't on this screen) and would vanish from the table
    // otherwise — it gets its own panel with its own columns, below the
    // task table, instead of reusing the task table's three columns.
    const unfiled = prs.filter((pr) => !placed.has(pr));
    for (const pr of unfiled) {
      const stage = String(pr.data.stage ?? '');
      const lines = Array.isArray(pr.data.lines)
        ? ((pr.data.lines as unknown[]) as Record<string, unknown>[])
        : [];
      const items = lines.filter(
        (l) => String(l.item ?? '').trim() !== '' || Number(l.qty ?? 0) > 0,
      );
      const open = openPrs.has(pr.ref);
      unRows.push([
        <div key="r" className="num">
          {pr.ref}
          <div className="text-[11px]" style={{ color: 'var(--faint)' }}>
            {String(pr.data.dsrRef ?? '').trim() ? `from ${String(pr.data.dsrRef).trim()}` : 'no DSR set'}
          </div>
        </div>,
        <div key="i" style={{ color: 'var(--muted)' }}>
          {String(pr.data.item ?? '') || '—'}
          {items.length > 0 ? (
            <button
              type="button"
              onClick={() => togglePrItems(pr.ref)}
              className="ml-2 text-[11px] underline underline-offset-2"
              style={{ color: 'var(--faint)' }}
            >
              {open ? 'hide' : 'show'} {items.length} line item{items.length > 1 ? 's' : ''}
            </button>
          ) : null}
        </div>,
        <Chip key="s" tone={PR_STAGE_TONE[stage] ?? 'mute'}>{stage || '—'}</Chip>,
        prAction(pr),
      ]);
      if (open && items.length > 0) {
        for (const [i, it] of items.entries()) {
          unRows.push([
            <span key={`d${i}`} />,
            <div key={`di${i}`} style={{ paddingLeft: 10, color: 'var(--muted)' }}>
              <span style={{ color: 'var(--faint)' }}>·</span> {String(it.item ?? '')}
              <span style={{ color: 'var(--faint)' }}>
                {' '}· {String(it.qty ?? '')}
                {String(it.uom ?? '').trim() ? ` ${String(it.uom).trim()}` : ''}
              </span>
            </div>,
            <span key={`ds${i}`} />,
            <span key={`da${i}`} />,
          ]);
        }
      }
    }
    return { taskRows: rows, unfiledRows: unRows, unfiledCount: unfiled.length };
  }, [tasks, prsByDsr, prs, prType, loadBoqRefs, openPrs, inApproval, isApproved, openDetail, detailBusy, setPrEdit, togglePrItems]);

  const unfiledCols = useMemo(
    () => [
      { key: 'ref', label: 'Ref', align: 'left' as const },
      { key: 'item', label: 'Item', align: 'left' as const },
      { key: 'stage', label: 'Stage', align: 'left' as const },
      { key: 'act', label: '', align: 'left' as const },
    ],
    [],
  );

  const taskCols = useMemo(
    () => [
      { key: 'dsr', label: 'DSR', align: 'left' as const },
      { key: 'task', label: 'Task / sub task', align: 'left' as const },
      { key: 'prs', label: 'Raised so far', align: 'left' as const },
    ],
    [],
  );

  return (
    <div>
      <PageHead
        title="DSR Requirements"
        description={`${tasks.length} raisable task${tasks.length === 1 ? '' : 's'} across ${dsrs.length} DSR${dsrs.length === 1 ? '' : 's'}`}
        actions={
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <select
              value={boqNoFilter}
              onChange={(e) => setBoqNoFilter(e.target.value)}
              className="h-9 rounded-md border border-[var(--line)] bg-white px-3 text-sm"
              style={{ minWidth: 180 }}
              aria-label="Filter by BOQ number"
            >
              <option value="">All BOQs</option>
              {boqNoOptions.map((no) => (
                <option key={no} value={no}>BOQ: {no}</option>
              ))}
            </select>
            <select
              value={dsrFilter}
              onChange={(e) => setDsrFilter(e.target.value)}
              className="h-9 rounded-md border border-[var(--line)] bg-white px-3 text-sm"
              style={{ minWidth: 140 }}
              aria-label="Filter by DSR"
            >
              <option value="">All DSRs</option>
              {[...new Set(dsrs.map((d) => d.ref))].map((ref) => (
                <option key={ref} value={ref}>{ref}</option>
              ))}
            </select>
            <select
              value={projectId}
              onChange={(e) => {
                setProjectId(e.target.value);
                setBoqNoFilter('');
                setDsrFilter('');
              }}
              className="h-9 rounded-md border border-[var(--line)] bg-white px-3 text-sm"
              style={{ minWidth: 260 }}
            >
              <option value="">All projects</option>
              {allProjects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            {/* Header-level raise: works even when a DSR filter is set (no
                task rows left on screen). Prefills from the filtered DSR's
                first task when one is picked. */}
            <Button
              variant="primary"
              disabled={!prType}
              onClick={() => {
                const d = dsrFilter.trim() !== '' ? dsrs.find((x) => x.ref === dsrFilter.trim()) : null;
                const firstTask = d ? tasks.find((t) => t.dsr.ref === d.ref) : null;
                setPrPrefill(
                  firstTask
                    ? { item: firstTask.label, dsrRef: firstTask.dsr.ref, dsrTask: firstTask.label, project: firstTask.dsr.projectId }
                    : { item: '', dsrRef: '', dsrTask: '', project: projectId || null },
                );
                setPrEdit(null);
                void loadBoqRefs();
                setPrOpen(true);
              }}
            >
              New DSR requirement
            </Button>
          </div>
        }
      />

      {error ? <Notice>{error}</Notice> : null}

      {loading ? (
        <div className="py-10 text-center text-[13px]" style={{ color: 'var(--muted)' }}>Loading…</div>
      ) : (
        <>
          {/* No `dense`: a dense table has no width so it hugs its content —
              four columns that is ~half the screen. Full width is what the
              row of task / sub task reads against. */}
          <Panel title="Raise against a task or sub task" sub="Pick the DSR, pick its task — the main task, a sub task, or any deeper level from the chain — and the requirement opens pre-filled with it. PRs already raised for a task sit under it.">
            <DataTable columns={taskCols} rows={dsrTaskRows} empty="No daily site reports with tasks yet for this project." />
          </Panel>

          {unfiledCount > 0 ? (
            <div style={{ marginTop: 14 }}>
              <Panel
                title={`Requirements not filed under a task (${unfiledCount})`}
                sub="Raised via “New DSR requirement” without a task, or off a DSR not on this screen. Edit one and set its DSR task to file it under a row above."
              >
                <DataTable columns={unfiledCols} rows={unfiledRows} />
              </Panel>
            </div>
          ) : null}
        </>
      )}

      {prOpen && prType && prPrefill ? (
        <RecordForm
          type={prType}
          record={null}
          initialValues={{
            item: prPrefill.item,
            dsrRef: prPrefill.dsrRef,
            dsrTask: prPrefill.dsrTask,
            raisedBy: 'Site DSR',
          }}
          initialProjectId={prPrefill.project ?? undefined}
          fieldOverrides={{
            // Select-only: the BOQ ref must point at a real line on this
            // project's approved BOQ, so the field stores the BQ ref code
            // that the RFQ / PO screens later join on. Not free text.
            boqRef: ({ value, onChange }) => (
              <select
                value={value}
                onChange={(e) => onChange(e.target.value)}
                className="w-full rounded px-2.5 py-1.5 text-[13px]"
                style={{ border: '1px solid var(--line)', background: '#fff' }}
              >
                <option value="">{boqRefs.length === 0 ? 'No BOQ lines yet' : 'Select a BOQ ref…'}</option>
                {boqRefs.map((b) => (
                  <option key={b.ref} value={b.ref}>{b.ref} — {b.desc}</option>
                ))}
              </select>
            ),
          }}
          onCancel={() => { setPrOpen(false); setPrPrefill(null); }}
          onSubmit={async (body) => {
            await records.create(PR_KEY, body);
            setPrOpen(false);
            setPrPrefill(null);
            void load();
          }}
        />
      ) : null}

      {/* The raised PR, edited in place: its item, refs, stage and its
          line items (the `lines` table) all ride through unchanged. */}
      {detail ? <ApprovalDetailsModal state={detail} onClose={() => setDetail(null)} /> : null}

      {prEdit && prType ? (
        <RecordForm
          type={prType}
          record={prEdit}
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
