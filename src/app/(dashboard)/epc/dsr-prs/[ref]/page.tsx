'use client';

/**
 * DSR Requirements — one DSR's own requirements screen. The DSR register's
 * "Requirements" button lands here (`/epc/dsr-prs/DSR-0033`): the DSR's
 * tasks, each with its "Raise requirement" action, and the PRs already
 * raised off this DSR, indented under their task with expandable line
 * items. The shared multi-DSR screen stays at `/epc/dsr-prs`.
 *
 * The requirement itself is the existing `purchase_requirements` register
 * (unchanged); nothing here touches quotes, comparisons or awards.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';

import { projects, records } from '@/lib/services';
import { Button, Chip, DataTable, Notice, PageHead, Panel } from '@/components/ui';
import { RecordForm } from '@/components/RecordForm';
import { useRowApprovals } from '@/lib/row-approvals';
import { ApprovalDetailsModal } from '@/components/ApprovalDetailsModal';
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

export default function DsrPrsDetailPage() {
  const params = useParams();
  const ref = String(Array.isArray(params.ref) ? params.ref[0] : (params.ref ?? '')).trim();
  const router = useRouter();

  const [dsr, setDsr] = useState<RecordRow | null>(null);
  const [prs, setPrs] = useState<RecordRow[]>([]);
  const [prType, setPrType] = useState<RecordType | null>(null);
  const [projectNames, setProjectNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Which PR sub-rows have their line items fanned out underneath.
  const [openPrs, setOpenPrs] = useState<Set<string>>(new Set());
  const togglePrItems = (r: string) =>
    setOpenPrs((s) => {
      const next = new Set(s);
      if (next.has(r)) next.delete(r);
      else next.add(r);
      return next;
    });
  // The BOQ register, so the dialog's "BOQ ref" is a select of real lines
  // rather than free text. Loaded lazily when a requirement is raised.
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

  const [prOpen, setPrOpen] = useState(false);
  // Filters over the raised-requirements table: task/sub task, status stage
  // and BOQ ref — the same distinct-words rule the register pickers use, so a
  // pick only offers a value some loaded row carries.
  const [prFilterTask, setPrFilterTask] = useState('');
  const [prFilterStage, setPrFilterStage] = useState('');
  const [prFilterBoq, setPrFilterBoq] = useState('');
  // The PR currently being edited (a sub-row's "Edit DSR requirement").
  const [prEdit, setPrEdit] = useState<RecordRow | null>(null);
  const [prPrefill, setPrPrefill] = useState<{ item: string; dsrRef: string; dsrTask: string; project: string | null } | null>(null);
  // The register's own approval rule on the PR sub-rows: chain in flight
  // or settled → Details; drafts and rework keep Edit.
  const { isApproved, inApproval, openDetail, detail, setDetail, detailBusy } =
    useRowApprovals(PR_KEY, prs);

  const load = useCallback(async () => {
    if (ref === '') return;
    setLoading(true);
    setError(null);
    try {
      const [dsrPage, prPage, prRes] = await Promise.all([
        records.list(DSR_KEY, { limit: 500 }),
        records.list(PR_KEY, { limit: 300 }),
        records.type(PR_KEY).catch(() => null),
      ]);
      setDsr(dsrPage.items.find((d) => d.ref === ref) ?? null);
      setPrs(prPage.items.filter((p) => String(p.data.dsrRef ?? '').trim() === ref));
      setPrType(prRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load requirements');
    } finally {
      setLoading(false);
    }
  }, [ref]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    void projects
      .list()
      .then((list) => {
        if (cancelled) return;
        setProjectNames(Object.fromEntries(list.map((p) => [p.id, p.name])));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // This DSR's raisable tasks: every plan-task row that names a task, plus
  // the legacy single-pick fields on older DSRs.
  const taskLabels = useMemo(() => {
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
  }, [dsr]);

  // The three filter pickers over the raised-requirements table. The offer
  // list is the distinct words already on the loaded rows, so a pick never
  // reads "0 of N" — the same rule the register pickers use.
  const prFilterOptions = useMemo(() => {
    const distinctOf = (get: (p: RecordRow) => string): string[] =>
      [...new Set(prs.map(get).map((s) => s.trim()).filter(Boolean))].sort();
    const boqShownOf = (p: RecordRow): string => {
      const graduated = Array.isArray(p.data.graduatedToBoq)
        ? (p.data.graduatedToBoq as unknown[]).map((g) => String(g)).filter(Boolean).join(', ')
        : '';
      return graduated || String(p.data.boqRef ?? '').trim();
    };
    return {
      tasks: distinctOf((p) => String(p.data.dsrTask ?? '')),
      stages: distinctOf((p) => String(p.data.stage ?? '')),
      boqs: distinctOf(boqShownOf),
    };
  }, [prs]);

  const visiblePrs = useMemo(() => {
    if (!prFilterTask && !prFilterStage && !prFilterBoq) return prs;
    return prs.filter((p) => {
      const boqShown = (() => {
        const graduated = Array.isArray(p.data.graduatedToBoq)
          ? (p.data.graduatedToBoq as unknown[]).map((g) => String(g)).filter(Boolean).join(', ')
          : '';
        return graduated || String(p.data.boqRef ?? '').trim();
      })();
      if (prFilterTask && String(p.data.dsrTask ?? '').trim() !== prFilterTask) return false;
      if (prFilterStage && String(p.data.stage ?? '').trim() !== prFilterStage) return false;
      if (prFilterBoq && boqShown !== prFilterBoq) return false;
      return true;
    });
  }, [prs, prFilterTask, prFilterStage, prFilterBoq]);

  const anyPrFilter = prFilterTask !== '' || prFilterStage !== '' || prFilterBoq !== '';

  // A flat register: one row per raised requirement — a new DSR requirement
  // adds a new record row (like BQ-0024 / BQ-0025 of the same BQ number),
  // not a nested entry under the task row. The requirement's task is shown
  // on its own row; a requirement raised off the DSR itself reads
  // "not tied to a task".
  const taskRows = useMemo(() => {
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
    // The pre-chain stage word reads "Pending" on this screen — the client's
    // label for a requirement just raised. The stored stage and every other
    // module still call it "Site requirement".
    const stageCell = (pr: RecordRow, stage: string) => (
      <div className="flex flex-wrap items-center gap-2">
        <Chip tone={PR_STAGE_TONE[stage] ?? 'mute'}>{stage === 'Site requirement' ? 'Pending' : stage || '—'}</Chip>
        {prAction(pr)}
      </div>
    );
    // prs is already filtered to this DSR on load; visiblePrs applies the
    // task / status / BOQ-ref pickers above.
    for (const pr of visiblePrs) {
      const stage = String(pr.data.stage ?? '');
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
        // it buys against. A requirement raised off this DSR with neither
        // is an indent — equipment not in the BOQ yet — and reads as one.
        <div key="boq" className="num text-[12px]" style={{ minWidth: 80, color: boqShown ? 'var(--text)' : 'var(--faint)' }}>
          {boqShown || 'Indent'}
        </div>,
        // Task cell: the task it was raised for (or that it isn't).
        <div key="task" style={{ minWidth: 220, maxWidth: 420, color: srcTask ? 'var(--text)' : 'var(--faint)' }}>
          {srcTask ? srcTask : 'not tied to a task'}
        </div>,
        stageCell(pr, stage),
      ]);
      // Detail row: each line item (description · qty · UoM) fanned out.
      if (open && items.length > 0) {
        for (const [i, it] of items.entries()) {
          rows.push([
            <span key={`d${i}`} />,
            <span key={`db${i}`} />,
            <div key={`di${i}`} style={{ paddingLeft: 14, color: 'var(--muted)' }}>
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
    return rows;
  }, [visiblePrs, prType, openPrs, loadBoqRefs, inApproval, isApproved, openDetail, detailBusy, togglePrItems]);


  const taskCols = useMemo(
    () => [
      { key: 'req', label: 'Requirement', align: 'left' as const },
      { key: 'boq', label: 'BOQ ref', align: 'left' as const },
      { key: 'task', label: 'Task / sub task', align: 'left' as const },
      { key: 'prs', label: 'Status', align: 'left' as const },
    ],
    [],
  );

  // Header-level "New requirement": opens the PR form pre-filled with this
  // DSR (first task when it has one), even when no task rows are raisable.
  const openNew = () => {
    const first = taskLabels[0];
    setPrPrefill(
      first
        ? { item: first, dsrRef: ref, dsrTask: first, project: (dsr?.projectId as string | null) ?? null }
        : { item: '', dsrRef: ref, dsrTask: '', project: (dsr?.projectId as string | null) ?? null },
    );
    setPrEdit(null);
    void loadBoqRefs();
    setPrOpen(true);
  };

  if (!ref) {
    return <Notice>No DSR selected — go back to <a href="/epc/dsr-prs" style={{ color: 'var(--accent, #2563eb)' }}>All requirements</a>.</Notice>;
  }

  const projectName = dsr?.projectId ? (projectNames[dsr.projectId] ?? dsr.projectId.slice(0, 6)) : '—';
  const dsrStatus = String(dsr?.data.status ?? '').trim();

  return (
    <div>
      <PageHead
        title={`${ref} — Requirements`}
        description={`${fmtDay(dsr?.data.date)} · ${projectName} · ${taskLabels.length} task${taskLabels.length === 1 ? '' : 's'}`}
        actions={
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <Button onClick={() => router.push('/epc/dsr-prs')}>All requirements</Button>
            <Button variant="primary" disabled={!prType} onClick={openNew}>
              New DSR requirement
            </Button>
          </div>
        }
      />

      {error ? <Notice>{error}</Notice> : null}

      {loading ? (
        <div className="py-10 text-center text-[13px]" style={{ color: 'var(--muted)' }}>Loading…</div>
      ) : !dsr ? (
        <Notice>DSR {ref} was not found. It may belong to another project or have been removed.</Notice>
      ) : (
        <>
          <Panel
            title={`Requirements raised off ${ref}`}
            sub={
              dsrStatus
                ? `DSR status: ${dsrStatus}. Each raised requirement is its own row below — a new one adds a new record, not a row under the DSR.`
                : 'Each raised requirement is its own row below — a new one adds a new record, not a row under the DSR.'
            }
          >
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '10px 14px', flexWrap: 'wrap' }}>
              <select
                value={prFilterTask}
                onChange={(e) => setPrFilterTask(e.target.value)}
                className="rounded px-2 py-1 text-[12.5px] outline-none"
                style={{ border: '1px solid var(--line)', background: 'var(--panel-2)', color: 'var(--ink)', minWidth: 200 }}
              >
                <option value="">Task / sub task — all</option>
                {prFilterOptions.tasks.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
              <select
                value={prFilterStage}
                onChange={(e) => setPrFilterStage(e.target.value)}
                className="rounded px-2 py-1 text-[12.5px] outline-none"
                style={{ border: '1px solid var(--line)', background: 'var(--panel-2)', color: 'var(--ink)', minWidth: 150 }}
              >
                <option value="">Status — all</option>
                {prFilterOptions.stages.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
              <select
                value={prFilterBoq}
                onChange={(e) => setPrFilterBoq(e.target.value)}
                className="rounded px-2 py-1 text-[12.5px] outline-none"
                style={{ border: '1px solid var(--line)', background: 'var(--panel-2)', color: 'var(--ink)', minWidth: 130 }}
              >
                <option value="">BOQ ref — all</option>
                {prFilterOptions.boqs.map((b) => (
                  <option key={b} value={b}>{b}</option>
                ))}
              </select>
              {anyPrFilter ? (
                <Button
                  variant="small"
                  onClick={() => { setPrFilterTask(''); setPrFilterStage(''); setPrFilterBoq(''); }}
                >
                  Clear filters
                </Button>
              ) : null}
              <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--faint)' }}>
                {visiblePrs.length} of {prs.length} requirement{prs.length === 1 ? '' : 's'}
              </span>
            </div>

            <DataTable columns={taskCols} rows={taskRows} empty={anyPrFilter ? 'No requirements match the selected filters.' : 'No requirements raised off this DSR yet — use “New DSR requirement” to add the first one.'} />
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
            // The task is a live picker off this DSR's task chain, not free
            // text — a saved requirement always matches a row (or is marked
            // not-tied, which the register still lists).
            dsrTask: ({ value, onChange }) => (
              <select
                value={value}
                onChange={(e) => onChange(e.target.value)}
                className="w-full rounded px-2.5 py-1.5 text-[13px]"
                style={{ border: '1px solid var(--line)', background: '#fff' }}
              >
                <option value="">
                  {taskLabels.length === 0
                    ? 'No tasks on this DSR — raise off the DSR itself'
                    : 'Not tied to a task (raise off the DSR itself)'}
                </option>
                {taskLabels.map((label) => (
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
