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
  const [dsrs, setDsrs] = useState<RecordRow[]>([]);
  const [prs, setPrs] = useState<RecordRow[]>([]);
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

  // PR form: opens pre-filled with the picked task chain, its DSR ref and
  // the project, like the DSR row's own raise flow.
  const [prOpen, setPrOpen] = useState(false);
  const [prPrefill, setPrPrefill] = useState<{ item: string; dsrRef: string; dsrTask: string; project: string | null } | null>(null);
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

  // One row per raisable task: every plan-task row on a DSR that names a
  // task, plus the legacy single-pick fields on older DSRs.
  const tasks = useMemo(() => {
    const out: DsrTaskRow[] = [];
    dsrs.forEach((dsr, dsrIdx) => {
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
  }, [dsrs]);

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

  const dsrTaskRows = useMemo(
    () =>
      tasks.map((t) => {
        const chain = t.label.split(' › ');
        const prCount = prsByDsr.get(t.dsr.ref)?.length ?? 0;
        const cells: React.ReactNode[] = [
          // DSR cell: the ref, its day underneath — one identity block, not
          // two thin columns.
          <div key="dsr" style={{ minWidth: 90 }}>
            <span className="num font-medium">{t.dsr.ref}</span>
            <div className="num text-[11px]" style={{ color: 'var(--muted)' }}>{fmtDay(t.dsr.data.date)}</div>
          </div>,
          // The level chain: the main task in ink, each sub task under it —
          // so "which level is this requirement for?" reads at a glance.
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
          prCount > 0 ? (
            <Chip key="prs" tone="ok">{prCount} PR{prCount > 1 ? 's' : ''} raised</Chip>
          ) : (
            <Chip key="prs" tone="mute">none yet</Chip>
          ),
        ];
        const pick = () => {
          setPrPrefill({
            item: t.label,
            dsrRef: t.dsr.ref,
            dsrTask: t.label,
            project: t.dsr.projectId,
          });
          void loadBoqRefs();
          setPrOpen(true);
        };
        cells.push(
          <Button
            key="act"
            variant="primary"
            className="!px-[11px] !py-[5px] !text-[12px] whitespace-nowrap"
            disabled={!prType}
            onClick={pick}
          >
            Raise requirement
          </Button>,
        );
        return cells;
      }),
    [tasks, prsByDsr, prType, loadBoqRefs],
  );

  const taskCols = useMemo(
    () => [
      { key: 'dsr', label: 'DSR', align: 'left' as const },
      { key: 'task', label: 'Task / sub task', align: 'left' as const },
      { key: 'prs', label: 'Raised so far', align: 'left' as const },
      { key: '_actions', label: '', align: 'right' as const },
    ],
    [],
  );

  // The PR table below: what already exists off this screen's DSRs.
  const prRows = useMemo(() => {
    const refs = new Set(tasks.map((t) => t.dsr.ref));
    return prs
      .filter((pr) => refs.has(String(pr.data.dsrRef ?? '').trim()))
      .map((pr) => {
        const stage = String(pr.data.stage ?? '');
        const cells: React.ReactNode[] = [
          <span key="ref" className="num">{pr.ref}</span>,
          <span key="item">{String(pr.data.item ?? '') || '—'}</span>,
          <span key="task" style={{ color: 'var(--muted)' }}>{String(pr.data.dsrTask ?? '') || '—'}</span>,
          <span key="from" className="num">{String(pr.data.dsrRef ?? '') || '—'}</span>,
          <span key="prio">{String(pr.data.priority ?? '') || '—'}</span>,
          <Chip key="stage" tone={PR_STAGE_TONE[stage] ?? 'mute'}>{stage || '—'}</Chip>,
        ];
        return cells;
      });
  }, [prs, tasks]);

  const prCols = useMemo(
    () => [
      { key: 'ref', label: 'Ref', align: 'left' as const },
      { key: 'item', label: 'Item', align: 'left' as const },
      { key: 'task', label: 'Task / sub task', align: 'left' as const },
      { key: 'from', label: 'Raised from DSR', align: 'left' as const },
      { key: 'prio', label: 'Priority', align: 'left' as const },
      { key: 'stage', label: 'Stage', align: 'left' as const },
    ],
    [],
  );

  return (
    <div>
      <PageHead
        title="DSR Requirements"
        description={`${tasks.length} raisable task${tasks.length === 1 ? '' : 's'} across ${dsrs.length} DSR${dsrs.length === 1 ? '' : 's'}`}
        actions={
          <select
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            className="h-9 rounded-md border border-[var(--line)] bg-white px-3 text-sm"
            style={{ minWidth: 260 }}
          >
            <option value="">All projects</option>
            {allProjects.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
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
          <Panel title="Raise against a task or sub task" sub="Pick the DSR, pick its task — the main task, a sub task, or any deeper level from the chain — and the requirement opens pre-filled with it.">
            <DataTable columns={taskCols} rows={dsrTaskRows} empty="No daily site reports with tasks yet for this project." />
          </Panel>

          {prRows.length > 0 ? (
            <div style={{ marginTop: 14 }}>
              <Panel title={`Requirements raised from these DSRs (${prRows.length})`} sub="Already-raised PRs, same screen as the DSR's own raise flow — the task column shows which task each one was raised for.">
                <DataTable dense columns={prCols} rows={prRows} />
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
    </div>
  );
}
