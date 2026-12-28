'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { projects, records } from '@/lib/services';
import { useRowApprovals } from '@/lib/row-approvals';
import { ApprovalDetailsModal } from '@/components/ApprovalDetailsModal';
import { Button, Chip, DataTable, Notice, PageHead, Panel } from '@/components/ui';
import { RecordForm } from '@/components/RecordForm';
import { useScopeName } from '@/lib/active-scope';
import type { RecordRow, RecordType } from '@/lib/types';

const DSR_KEY = 'dsr_entries';

const STATUS_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  WIP: 'mute',
  Requesting: 'warn',
  Approved: 'ok',
  Rejected: 'bad',
  'Query raised': 'info',
};

export default function EpcDsrPage() {
  const [type, setType] = useState<RecordType | null>(null);
  const [rows, setRows] = useState<RecordRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<RecordRow | null>(null);
  const [filter, setFilter] = useState('');
  const [projectId, setProjectId] = useState('');
  const scopeName = useScopeName();
  const [allProjects, setAllProjects] = useState<{ id: string; name: string }[]>([]);

  // Follow the top-bar project switcher so DSR rows and the planner task
  // dropdowns are scoped to the active project, the same way the planner
  // screen does it.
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

  // Raise-requirement tab (client): one DSR row raises the purchase
  // requirement it is linked to. The PR form opens pre-filled with the
  // report's project, its activity as the item, and the DSR's ref as the
  // back-reference.
  const [prType, setPrType] = useState<RecordType | null>(null);
  const [prOpen, setPrOpen] = useState(false);
  const [prPrefill, setPrPrefill] = useState<{ item: string; dsrRef: string; project: string | null } | null>(null);

  const { isApproved, hasChain, inApproval, openDetail, detail, setDetail, detailBusy } =
    useRowApprovals(DSR_KEY, rows);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [typeRes, page, prRes] = await Promise.all([
        records.type(DSR_KEY),
        records.list(DSR_KEY, projectId ? { projectId, limit: 300 } : { limit: 300 }),
        records.type('purchase_requirements').catch(() => null),
      ]);
      setType(typeRes);
      setPrType(prRes);
      setRows(page.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load DSR');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Show approved rows read-only, but PM can still edit approved rows
  // (the backend enforces the same exception — client log item 5).
  const planTaskLines = (r: RecordRow): string[] => {
    const lines: string[] = [];
    if (Array.isArray(r.data.planTasks)) {
      for (const row of r.data.planTasks as Array<Record<string, unknown>>) {
        const task = String(row.task ?? row.mainTask ?? '').trim();
        // New rows keep the on-demand sub-task list on `subTasks`; older rows
        // still carry the legacy level keys — read whichever is present.
        const subs = Array.isArray(row.subTasks)
          ? (row.subTasks as unknown[]).map((s) => String(s ?? '').trim()).filter((s) => s !== '')
          : [row.subTask, row.subTaskL2, row.subTaskL3, row.subTaskL4, row.activity].map((s) => String(s ?? '').trim()).filter((s) => s !== '');
        const pct = String(row.percentComplete ?? '').trim();
        const taskStr = [task, ...subs.map((s, i) => (i === 0 ? `${task ? '·' : ''}${s}` : s))].filter((s) => s !== '').join('');
        const parts = [taskStr, pct ? `${pct}%` : ''].filter((s) => s !== '');
        lines.push(parts.join(' ') || '—');
      }
    }
    // Legacy rows kept their single-pick fields.
    for (const k of ['planTask', 'subTask', 'mainTask'] as const) {
      const v = String(r.data[k] ?? '').trim();
      if (v) lines.push(v);
    }
    return lines.filter((s) => s !== '');
  };

  /** Format a stored date (ISO or date-string) for a register cell, or an
   *  em dash when empty; keeps the raw value if it is not a parseable date. */
  const fmtDay = (v: unknown): string => {
    if (v === null || v === undefined || String(v).trim() === '') return '—';
    const d = new Date(String(v));
    return Number.isNaN(d.getTime())
      ? String(v)
      : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  };

  const visible = useMemo(() => {
    if (!filter.trim()) return rows;
    const q = filter.trim().toLowerCase();
    return rows.filter((r) =>
      [r.ref, r.data.activity, r.data.item, r.data.status, ...(Array.isArray(r.data.planTasks) ? r.data.planTasks.flatMap((pt) => [String(pt.task ?? ''), String(pt.subTask ?? ''), String(pt.activity ?? ''), ...(Array.isArray(pt.subTasks) ? (pt.subTasks as unknown[]).map((s) => String(s ?? '').trim()) : [])]).filter((s) => s !== '') as string[] : [])]
        .map((v) => String(v ?? '').toLowerCase())
        .some((v) => v.includes(q)),
    );
  }, [rows, filter]);

  const listFields = useMemo(
    () =>
      (type?.fields ?? [])
        .filter((f) => f.listColumn)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [type],
  );

  const rowsData = useMemo(() => {
    if (!type) return [];
    const fields = listFields;
    return visible.map((r) => {
      const cells: React.ReactNode[] = [];
      for (const f of fields) {
        const v = r.data[f.key];
        if (f.key === 'status') {
          const s = String(v ?? '');
          cells.push(<Chip key={f.key} tone={STATUS_TONE[s] ?? 'mute'}>{s || '—'}</Chip>);
        } else if (f.key === 'images') {
          const imgs: string[] = Array.isArray(v) ? v : v ? [String(v)] : [];
          cells.push(imgs.length > 0 ? <span key={f.key} className="text-xs" style={{ color: 'var(--muted)' }}>{imgs.length} photo{imgs.length > 1 ? 's' : ''}</span> : '—');
        } else if (f.key === 'planTasks') {
          // The day's task list as its own mini-table: one row per task, with
          // main / sub / activity / quantity / % as separate columns, not a
          // run-on string. Full editing still lives in the form.
          const rows: Array<Record<string, unknown>> = Array.isArray(v)
            ? (v as Array<Record<string, unknown>>).filter((x) => x && typeof x === 'object')
            : [];
          const show = rows.slice(0, 4);
          cells.push(
            show.length > 0 ? (
              <div key={f.key} className="text-xs" style={{ color: 'var(--muted)' }}>
                {/* Hug its content instead of stretching across the wide
                    register column — that stretch is what opened the big
                    gaps between Main / Sub / Activity. */}
                <table style={{ borderCollapse: 'collapse', width: 'fit-content' }}>
                  <tbody>
                    {show.map((row, i) => {
                      const main = String(row.mainTask ?? row.task ?? '').trim();
                      // New rows: the on-demand sub-task list; older rows:
                      // their legacy level keys.
                      const subs = Array.isArray(row.subTasks)
                        ? (row.subTasks as unknown[]).map((s) => String(s ?? '').trim()).filter((s) => s !== '')
                        : [row.subTask, row.subTaskL2, row.subTaskL3, row.subTaskL4, row.activity].map((s) => String(s ?? '').trim()).filter((s) => s !== '');
                      const est = String(row.qtyEstimated ?? '').trim();
                      const actQty = String(row.qtyActual ?? '').trim();
                      const qty = [est, actQty].filter((s) => s !== '').join(' → ');
                      const pct = String(row.percentComplete ?? '').trim();
                      return (
                        <tr key={i} style={{ color: 'var(--text)' }}>
                          <td style={{ padding: '1px 8px 1px 0', whiteSpace: 'nowrap' }}>{main || '—'}</td>
                          <td style={{ padding: '1px 8px 1px 0', whiteSpace: 'nowrap' }}>{subs.length > 0 ? subs.join(' · ') : '—'}</td>
                          <td style={{ padding: '1px 8px 1px 0', whiteSpace: 'nowrap' }}>{qty || '—'}</td>
                          <td style={{ padding: '1px 0', whiteSpace: 'nowrap' }}>{pct !== '' ? `${pct}%` : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {rows.length > 4 ? <div style={{ marginTop: 2 }}>+{rows.length - 4} more</div> : null}
              </div>
            ) : '—',
          );
        } else if (f.type === 'date') {
          cells.push(<span key={f.key} className="num whitespace-nowrap">{fmtDay(v)}</span>);
        } else {
          cells.push(<span key={f.key} className="whitespace-nowrap">{String(v ?? '') || '—'}</span>);
        }
      }
      cells.push(<span key="ref" className="num">{r.ref}</span>);
      const approved = isApproved(r.ref);
      const chain = hasChain(r.ref);
      // Fixed equal width, no-wrap, centred — one line, whichever subset a
      // row shows. w-[120px] is just wide enough for "Raise requirement"
      // (the longest label) with no slack, so all three buttons stay
      // compact; the shorter ones pad out to match, not grow.
      const cls = 'small whitespace-nowrap w-[120px] justify-center';
      // Same row rule the other registers follow: while the chain is in
      // flight, or once it approves, the row shows Details — the submit
      // already sent the report into approval, and a settled report is a
      // fact to read, not to change.
      cells.push(
        <span key="actions" className="flex flex-nowrap items-center justify-end gap-1.5" style={{ minWidth: 270 }}>
          {!approved && !inApproval(r.ref) ? <Button variant="primary" className={cls} onClick={() => { setEditing(r); setFormOpen(true); }}>Edit</Button> : null}
          {approved || chain || inApproval(r.ref) ? (
            <Button variant="primary" className={cls} disabled={detailBusy} onClick={() => void openDetail(r.ref)}>Details</Button>
          ) : null}
          <Button
            variant="small"
            className={cls}
            disabled={!prType}
            onClick={() => {
              setPrPrefill({ item: String(r.data.item ?? '').trim(), dsrRef: r.ref, project: r.projectId });
              setPrOpen(true);
            }}
          >
            Raise requirement
          </Button>
        </span>,
      );
      return cells;
    });
  }, [visible, type, listFields, isApproved, hasChain, inApproval, detailBusy, setEditing, setFormOpen, openDetail]);

  const cols = useMemo(() => {
    const c = listFields.map((f) => ({ key: f.key, label: f.label, align: f.align as 'left' | 'right' | 'center' }));
    c.push({ key: 'ref', label: 'Ref', align: 'left' as const });
    c.push({ key: '_actions', label: '', align: 'right' as const });
    return c;
  }, [listFields]);

  return (
    <div>
      <PageHead
        title="Daily site reports"
        description={`${visible.length} of ${rows.length} entries`}
        actions={
          <div className="flex items-center gap-2">
            <input
              type="search"
              placeholder="Search DSR…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="h-9 rounded-md border border-[var(--line)] bg-white px-3 text-sm"
            />
            <Button variant="primary" onClick={() => { setEditing(null); setFormOpen(true); }}>New DSR</Button>
          </div>
        }
      />

      {error ? <Notice>{error}</Notice> : null}

      {loading ? (
        <div className="py-10 text-center text-[13px]" style={{ color: 'var(--muted)' }}>Loading…</div>
      ) : (
        <Panel>
          <DataTable
            dense
            columns={cols}
            rows={rowsData}
            empty="No daily site reports yet."
          />
        </Panel>
      )}

      {formOpen && type ? (
        <RecordForm
          type={type}
          record={editing}
          initialValues={editing ? undefined : { status: 'Submit for approval' }}
          initialProjectId={projectId || undefined}
          onCancel={() => { setFormOpen(false); setEditing(null); }}
          onSubmit={async (body) => {
            if (editing) {
              await records.update(DSR_KEY, editing.id, body);
            } else {
              await records.create(DSR_KEY, body);
            }
            setFormOpen(false);
            setEditing(null);
            void load();
          }}
        />
      ) : null}

      {prOpen && prType && prPrefill ? (
        <RecordForm
          type={prType}
          record={null}
          initialValues={{ item: prPrefill.item, dsrRef: prPrefill.dsrRef, raisedBy: 'Site DSR' }}
          initialProjectId={prPrefill.project ?? undefined}
          onCancel={() => { setPrOpen(false); setPrPrefill(null); }}
          onSubmit={async (body) => {
            await records.create('purchase_requirements', body);
            setPrOpen(false);
            setPrPrefill(null);
            void load();
          }}
        />
      ) : null}

      {detail ? <ApprovalDetailsModal state={detail} onClose={() => setDetail(null)} /> : null}
    </div>
  );
}
