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

  // One row per task; each task's already-raised PRs sit under it as
  // indented sub-rows (PR ref, item, expandable line items, stage chip).
  const { taskRows, unfiledRows, unfiledCount } = useMemo(() => {
    const rows: React.ReactNode[][] = [];
    // The screen's unfiled PRs: their own panel below, not sub-rows under
    // the task table's two columns (that reuse is what read as "bad UI").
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
    for (const label of taskLabels) {
      const all = prs;
      const prsOfTask = all.filter(
        (pr) => placed.has(pr) || String(pr.data.dsrTask ?? '').trim() === label,
      );
      prsOfTask.forEach((pr) => placed.add(pr));
      const chain = label.split(' › ');
      rows.push([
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
        // The raise action is the header's "New DSR requirement" button
        // only — per-row buttons read as one too many in the table.
        prsOfTask.length > 0 ? (
          <Chip key="prs" tone="ok">{prsOfTask.length} requirement{prsOfTask.length > 1 ? 's' : ''} raised</Chip>
        ) : (
          <Chip key="prs" tone="mute">none yet</Chip>
        ),
      ]);
      // Sub-rows: each PR raised off this DSR for this task.
      for (const pr of prsOfTask) {
        const stage = String(pr.data.stage ?? '');
        const lines = Array.isArray(pr.data.lines)
          ? ((pr.data.lines as unknown[]) as Record<string, unknown>[])
          : [];
        // Drop legacy/empty rows so "show N items" never lists blanks.
        const items = lines.filter(
          (l) => String(l.item ?? '').trim() !== '' || Number(l.qty ?? 0) > 0,
        );
        const open = openPrs.has(pr.ref);
        rows.push([
          <div key="sub" style={{ paddingLeft: 10 }}>
            <span className="num text-[11px]" style={{ color: 'var(--faint)' }}>└ {pr.ref}</span>
            <div className="text-[12px]" style={{ color: 'var(--muted)' }}>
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
            </div>
          </div>,
          stageCell(pr, stage),
        ]);
        if (open && items.length > 0) {
          for (const [i, it] of items.entries()) {
            rows.push([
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
    // Catch-all: this DSR's PRs that name no task (raised off {ref}
    // itself) would vanish from the table otherwise — they get their own
    // panel with its own columns, below the task table.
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
        <span key="r" className="num font-medium">{pr.ref}</span>,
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
  }, [taskLabels, prs, prType, openPrs, ref, dsr, loadBoqRefs, inApproval, isApproved, openDetail, detailBusy, togglePrItems]);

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
      { key: 'task', label: 'Task / sub task', align: 'left' as const },
      { key: 'prs', label: 'Raised so far', align: 'left' as const },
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
            title={`Raise against a task of ${ref}`}
            sub={
              dsrStatus
                ? `DSR status: ${dsrStatus}. Pick the task — the main task, a sub task, or any deeper level from the chain — and the requirement opens pre-filled with it.`
                : 'Pick the task — the main task, a sub task, or any deeper level from the chain — and the requirement opens pre-filled with it. PRs already raised sit under their task.'
            }
          >
            <DataTable columns={taskCols} rows={taskRows} empty="This DSR has no raisable tasks yet — use “New DSR requirement” to raise one off the DSR itself." />
          </Panel>

          {unfiledCount > 0 ? (
            <div style={{ marginTop: 14 }}>
              <Panel
                title={`Requirements not filed under a task (${unfiledCount})`}
                sub={`Raised off ${ref} itself — edit one and set its DSR task to file it under a row above.`}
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
