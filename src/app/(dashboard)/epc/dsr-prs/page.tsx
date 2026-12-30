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
  // A DSR requirement that cleared its sign-off chain and graduated into the
  // BOQ register: terminal word, green, like every approved register row.
  Approved: 'ok',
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

/** A DSR's raisable task labels: its plan-task rows (the › chain), falling
 *  back to the legacy single-pick fields on older rows. */
function taskLabelsOf(dsr: RecordRow | null | undefined): string[] {
  const out: string[] = [];
  if (!dsr) return out;
  const plan: Array<Record<string, unknown>> = Array.isArray(dsr.data.planTasks)
    ? (dsr.data.planTasks as Array<Record<string, unknown>>).filter((x) => x && typeof x === 'object')
    : [];
  plan.forEach((row) => {
    const chain = taskChain(row);
    if (chain.length > 0) out.push(chain.join(' › '));
  });
  if (plan.length === 0) {
    const legacy = [dsr.data.planTask, dsr.data.subTask, dsr.data.mainTask]
      .map((v) => String(v ?? '').trim())
      .filter((s) => s !== '');
    if (legacy.length > 0) out.push(legacy.join(' › '));
  }
  return out;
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
  // The create form's picked DSR (screen-level, so the dsrRef select override
  // can feed the linked dsrTask task picker — the override's args carry only
  // its own field's value).
  const [formDsrRef, setFormDsrRef] = useState('');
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

  // The BQ-line codes carried by the picked BOQ number (BQ-0028-style refs):
  // a requirement ties to the number when it bought against one of its lines
  // or graduated into one of them.
  const boqBqRefs = useMemo(() => {
    if (!boqNoFilter) return null;
    return new Set(
      boqRows
        .filter((r) => String(r.data.boqNo ?? '').trim() === boqNoFilter)
        .map((r) => r.ref)
        .filter(Boolean),
    );
  }, [boqNoFilter, boqRows]);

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

  // DSR rows by ref, for a requirement's own source-DSR cell.
  const dsrByRef = useMemo(() => {
    const m = new Map<string, RecordRow>();
    for (const d of filteredDsrs) m.set(d.ref, d);
    return m;
  }, [filteredDsrs]);

  // A pure flat register — the DSR requirement list reads exactly like the
  // BQ register: one row per requirement record, even when two records
  // belong to the same DSR (BQ-0024 and BQ-0025 both sit under BQ-0012
  // and are still two rows, two records; the same here). No DSR task row
  // and no nesting: a new DSR requirement creates its own record row, and
  // the task it was raised for is a column on that row.
  const dsrTaskRows = useMemo(() => {
    const rows: React.ReactNode[][] = [];
    // Before approval the row keeps Edit; once approved only Details —
    // an approved requirement is settled, no more editing.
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
            void loadBoqRefs();
          }}
        >
          Edit DSR requirement
        </Button>
      );
    // The screen's requirements: every PR filed against a DSR on screen.
    // Un-filed PRs (no dsrRef) still show while no DSR filter is set.
    const dsrRefs = new Set(filteredDsrs.map((d) => d.ref));
    const showUnfiled = dsrFilter.trim() === '' && boqNoFilter.trim() === '';
    const all = prs.filter((pr) => {
      const d = String(pr.data.dsrRef ?? '').trim();
      // Indents (equipment reqs: no DSR and no BQ line behind them) live on
      // the Equipment Req screen and, once approved, in the commercial
      // indent desk — they are not DSR requirements, so the register never
      // lists them. A row that reached this screen has a DSR or a BQ line.
      if (d === '' && String(pr.data.boqRef ?? '').trim() === '') return false;
      if (!(d === '' ? showUnfiled : dsrRefs.has(d))) return false;
      // The BOQ picker joins on the requirement's own BQ lines — the line it
      // bought against or the lines it graduated into — not on the DSR the
      // BOQ points at, so "BOQ: PR-0019" shows exactly this number's PRs.
      if (boqBqRefs) {
        const tied = [
          String(pr.data.boqRef ?? '').trim(),
          ...(Array.isArray(pr.data.graduatedToBoq)
            ? (pr.data.graduatedToBoq as unknown[]).map((g) => String(g)).filter(Boolean)
            : []),
        ];
        if (!tied.some((ref) => boqBqRefs.has(ref))) return false;
      }
      return true;
    });
    for (const pr of all) {
      const stage = String(pr.data.stage ?? '');
      const srcRef = String(pr.data.dsrRef ?? '').trim();
      const srcDsr = srcRef ? (dsrByRef.get(srcRef) ?? null) : null;
      const srcTask = String(pr.data.dsrTask ?? '').trim();
      const lines = Array.isArray(pr.data.lines)
        ? ((pr.data.lines as unknown[]) as Record<string, unknown>[])
        : [];
      // Drop legacy/empty rows so "show N items" never lists blanks.
      const items = lines.filter(
        (l) => String(l.item ?? '').trim() !== '' || Number(l.qty ?? 0) > 0,
      );
      const open = openPrs.has(pr.ref);
      const boqRef = String(pr.data.boqRef ?? '').trim();
      // A cleared DSR requirement shows the BQ lines it graduated into —
      // the backend stamps graduatedToBoq on the PR when its chain clears.
      const graduated = Array.isArray(pr.data.graduatedToBoq)
        ? (pr.data.graduatedToBoq as unknown[]).map((g) => String(g)).filter(Boolean).join(', ')
        : '';
      const boqShown = graduated || boqRef;
      rows.push([
        // Requirement cell: the item (the register's title field) on top,
        // its PR ref small underneath, the line-item toggle.
        <div key="req" style={{ minWidth: 130 }}>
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
        // BOQ cell: the BQ lines it graduated into, else the source BOQ ref
        // it buys against. A DSR-raised requirement with neither is an
        // indent — equipment not in the BOQ yet — and reads as one.
        <div key="boq" className="num text-[12px]" style={{ minWidth: 80, color: boqShown ? 'var(--text)' : 'var(--faint)' }}>
          {boqShown || (srcRef ? 'Indent' : '—')}
        </div>,
        // From-DSR cell: the DSR record it was raised off, its day
        // underneath.
        <div key="dsr" style={{ minWidth: 90, color: 'var(--muted)' }}>
          <span style={{ color: 'var(--text)' }}>{srcRef || 'no DSR set'}</span>
          {srcDsr ? ` · ${fmtDay(srcDsr.data.date)}` : ''}
        </div>,
        // Task cell: the task it was raised for (or that it isn't).
        <div
          key="task"
          style={{ minWidth: 180, maxWidth: 320, color: srcTask ? 'var(--text)' : 'var(--faint)' }}
        >
          {srcTask || '—'}
        </div>,
        // Status in its own column (the client's register look — the Indent
        // Desk's Indents / PR table), the chip only, no action.
        <div key="st" style={{ minWidth: 120 }}>
          <Chip tone={PR_STAGE_TONE[stage] ?? 'mute'}>{stage === 'Site requirement' ? 'Pending' : stage || '—'}</Chip>
        </div>,
        // The register's action on this record, its own right-hand column.
        prAction(pr),
      ]);
      // Detail row: each line item (description · qty · UoM) fanned out.
      if (open && items.length > 0) {
        for (const [i, it] of items.entries()) {
          rows.push([
            <span key={`d${i}`} />,
            <span key={`db${i}`} />,
            <span key={`dd${i}`} />,
            <div key={`di${i}`} style={{ paddingLeft: 14, color: 'var(--muted)' }}>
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
    return rows;
  }, [prs, dsrByRef, filteredDsrs, dsrFilter, boqNoFilter, boqBqRefs, prType, loadBoqRefs, openPrs, inApproval, isApproved, openDetail, detailBusy, setPrEdit, togglePrItems]);

  const taskCols = useMemo(
    () => [
      { key: 'req', label: 'Requirement', align: 'left' as const },
      { key: 'boq', label: 'BOQ ref', align: 'left' as const },
      { key: 'dsr', label: 'From DSR', align: 'left' as const },
      { key: 'task', label: 'Task / sub task', align: 'left' as const },
      { key: 'st', label: 'Status', align: 'left' as const },
      // The action column is empty-headed and right-aligned, like the
      // Indent Desk's Indents / PR table (its `a` column).
      { key: 'act', label: '', align: 'right' as const },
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
                setFormDsrRef(firstTask?.dsr.ref ?? '');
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
          <Panel title="DSR requirement register">
            <DataTable
              columns={taskCols}
              rows={dsrTaskRows}
              empty={
                boqNoFilter
                  ? `No requirement is tied to BOQ ${boqNoFilter} — it has bought against, or graduated into, none of that number's BQ lines.`
                  : 'No DSR requirements yet — use “New DSR requirement” to add the first one.'
              }
            />
          </Panel>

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
          excludeFields={['quantity', 'value']}
          initialProjectId={prPrefill.project ?? undefined}
          fieldOverrides={{
            // The requirement files under a DSR row in the one table above:
            // the DSR is picked, never typed (the table joins on dsrRef).
            dsrRef: ({ value, onChange }) => (
              <select
                value={value}
                onChange={(e) => {
                  const next = e.target.value;
                  setFormDsrRef(next);
                  onChange(next);
                }}
                className="w-full rounded px-2.5 py-1.5 text-[13px]"
                style={{ border: '1px solid var(--line)', background: '#fff' }}
              >
                <option value="">Select a DSR…</option>
                {[...new Set(dsrs.map((d) => d.ref))].map((ref) => (
                  <option key={ref} value={ref}>{ref}</option>
                ))}
              </select>
            ),
            // The task is a live picker off the picked DSR's task chain —
            // picking a DSR re-seeds it, so a saved requirement always
            // carries a real task (or is marked not-tied, which the Task
            // column shows in plain).
            dsrTask: ({ value, onChange }) => (
              <select
                value={value}
                onChange={(e) => onChange(e.target.value)}
                className="w-full rounded px-2.5 py-1.5 text-[13px]"
                style={{ border: '1px solid var(--line)', background: '#fff' }}
              >
                <option value="">
                  {formDsrRef === ''
                    ? 'Pick a DSR first…'
                    : 'Not tied to a task (lists under the DSR row)'}
                </option>
                {taskLabelsOf(dsrs.find((d) => d.ref === formDsrRef)).map((label) => (
                  <option key={label} value={label}>{label}</option>
                ))}
              </select>
            ),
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
                <option value="">{boqRefs.length === 0 ? 'No BOQ lines yet' : 'No BOQ line — raise as indent'}</option>
                {boqRefs.map((b) => (
                  <option key={b.ref} value={b.ref}>{b.ref} — {b.desc}</option>
                ))}
              </select>
            ),
          }}
          onCancel={() => { setPrOpen(false); setPrPrefill(null); }}
          onSubmit={async (body) => {
            // The requirement must file under a DSR — its own record row in
            // the register above — not be saved as an orphan with no DSR.
            if (!String((body.data as Record<string, unknown> | undefined)?.dsrRef ?? '').trim()) {
              throw new Error('Pick a DSR before saving — the requirement files under that DSR as its own record row.');
            }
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
          excludeFields={['quantity', 'value']}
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
