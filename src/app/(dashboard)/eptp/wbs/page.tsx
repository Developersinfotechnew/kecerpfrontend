'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { Button, DataTable, Gantt, GanttLegend, Notice, PageHead, Panel } from '@/components/ui';
import { useProjectData } from '@/lib/project-data';
import { records } from '@/lib/services';
import type { RecordRow } from '@/lib/types';

const WBS_KEY = 'wbs_register';

/** The register's level options, in display order. */
const LEVELS = ['Project', 'Phase', 'Discipline / Area', 'Work Package', 'Activity', 'Task'];

const DAY = 86_400_000;
const num = (v: unknown) => Number(v) || 0;

/** One Gantt bar; mirrors the Gantt component's rows element. */
interface GanttBar {
  label: string;
  sub?: string;
  startPct: number;
  widthPct: number;
  tone?: 'ok' | 'warn' | 'bad' | 'mute' | 'crit';
  critical?: boolean;
  progress?: number;
}

const parseDay = (v: unknown): number | null => {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const t = new Date(String(v)).getTime();
  return Number.isNaN(t) ? null : t;
};

/** WBS, schedule and critical path — every bar read off the WBS register. */
export default function EptpWbsPage() {
  const { current: p } = useProjectData();
  const [rows, setRows] = useState<RecordRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The Gantt is drawn from current dates (actual/forecast); the button
  // switches it to the baseline dates so slippage is visible as bar shift.
  const [baselineView, setBaselineView] = useState(false);
  // A master schedule is the tier-1 nodes, not 1,000 tasks. Default to the
  // register's L1 level (Phase); the picker offers every level present, plus
  // "All levels" for the whole tree.
  const [ganttLevel, setGanttLevel] = useState('Phase');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const pid = p?.id;
      const page = await records.list(WBS_KEY, { projectId: pid, limit: 1000 });
      setRows(page.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load WBS rows');
    } finally {
      setLoading(false);
    }
  }, [p?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Level breakdown from the live rows: which levels exist, how many nodes,
  // and a sample description so the table is data, not the spec's example.
  const levelRows = useMemo(() => {
    const byLevel = new Map<string, RecordRow[]>();
    for (const r of rows) {
      const lvl = String(r.data.level ?? 'Activity');
      const list = byLevel.get(lvl) ?? [];
      list.push(r);
      byLevel.set(lvl, list);
    }
    const present = LEVELS.filter((lvl) => (byLevel.get(lvl) ?? []).length > 0);
    const order = [...present, ...LEVELS.filter((lvl) => !present.includes(lvl))];
    return order.map((lvl, i): React.ReactNode[] => {
      const list = byLevel.get(lvl) ?? [];
      const sample = list.slice(0, 2).map((r) => String(r.data.description ?? r.data.wbsCode ?? '')).join(' / ');
      return [
        `L${i}`,
        lvl,
        <span key="n" className="num">{list.length > 0 ? String(list.length) : '—'}</span>,
        sample || '—',
      ];
    });
  }, [rows]);

  const criticalCount = useMemo(() => rows.filter((r) => r.data.isCritical).length, [rows]);

  // The default tier (Phase) is meaningless on a project that has no Phase
  // rows; fall back to the first tier that actually exists, or All levels.
  useEffect(() => {
    if (rows.length === 0 || ganttLevel === 'All levels') return;
    if (!rows.some((r) => String(r.data.level ?? 'Activity') === ganttLevel)) {
      const first = LEVELS.find((lvl) => rows.some((r) => String(r.data.level ?? 'Activity') === lvl));
      setGanttLevel(first ?? 'All levels');
    }
  }, [rows, ganttLevel]);

  // Levels that actually exist in the loaded rows, in register order.
  const ganttLevels = useMemo(() => {
    const seen = new Map<string, boolean>();
    for (const r of rows) seen.set(String(r.data.level ?? 'Activity'), false);
    for (const lvl of LEVELS) if (seen.has(lvl)) seen.set(lvl, true);
    return ['All levels', ...LEVELS.filter((l) => seen.get(l)), ...[...seen.keys()].filter((l) => !LEVELS.includes(l))];
  }, [rows]);

  // The Gantt draws the picked tier only, so a master schedule reads as
  // phases, not a thousand task bars. Switching to "All levels" shows the
  // whole tree.
  const ganttRows = useMemo(
    () => (ganttLevel === 'All levels' ? rows : rows.filter((r) => String(r.data.level ?? 'Activity') === ganttLevel)),
    [rows, ganttLevel],
  );

  // Gantt window: the earliest and latest scheduled date across the rows in
  // the active view. Rows missing both dates in the view drop out of the chart.
  const bars = useMemo(() => {
    const startOf = (r: RecordRow): number | null =>
      (baselineView
        ? parseDay(r.data.baseStart)
        : parseDay(r.data.actualStart) ?? parseDay(r.data.baseStart));
    const endOf = (r: RecordRow): number | null =>
      (baselineView
        ? parseDay(r.data.baseFinish)
        : parseDay(r.data.actualFinish) ?? parseDay(r.data.forecastFinish) ?? parseDay(r.data.baseFinish));

    let t0 = Infinity;
    let t1 = -Infinity;
    for (const r of ganttRows) {
      const s = startOf(r);
      const e = endOf(r);
      if (s === null && e === null) continue;
      t0 = Math.min(t0, s ?? e ?? t0);
      t1 = Math.max(t1, e ?? s ?? t1);
    }
    if (t0 === Infinity || t1 === -Infinity) {
      return { positioned: [] as GanttBar[], months: [] as string[], todayPct: 0 };
    }
    t1 = Math.max(t1, t0 + DAY);
    const span = Math.max(t1 - t0, DAY);

    const positioned: GanttBar[] = [];
    for (const r of ganttRows) {
      const s = startOf(r);
      const e = endOf(r);
      if (s === null && e === null) continue;
      const start = s ?? e ?? t0;
      const finish = e ?? s ?? t1;
      const startPct = Math.max(0, Math.min(100, ((start - t0) / span) * 100));
      const widthPct = Math.max(1, Math.min(100 - startPct, ((finish - start) / span) * 100));
      positioned.push({
        label: String(r.data.description ?? r.data.wbsCode ?? ''),
        sub: [String(r.data.discipline ?? ''), String(r.data.owner ?? '')].filter(Boolean).join(' · ') || undefined,
        startPct,
        widthPct,
        tone: r.data.isCritical ? 'crit' : undefined,
        critical: Boolean(r.data.isCritical),
        progress: num(r.data.progress),
      });
    }

    // Axis: quarters when the window runs long, month labels otherwise.
    const startD = new Date(t0);
    const endD = new Date(t1);
    const monthCount =
      (endD.getFullYear() - startD.getFullYear()) * 12 + endD.getMonth() - startD.getMonth() + 1;
    const months: string[] = [];
    if (monthCount > 9) {
      const q = new Date(startD.getFullYear(), Math.floor(startD.getMonth() / 3) * 3, 1);
      for (let d = new Date(q); d.getTime() <= t1; d.setMonth(d.getMonth() + 3)) {
        months.push(`Q${Math.floor(d.getMonth() / 3) + 1} ${d.getFullYear()}`);
      }
    } else {
      const d = new Date(startD.getFullYear(), startD.getMonth(), 1);
      while (d.getTime() <= t1 && months.length < 12) {
        months.push(d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }));
        d.setMonth(d.getMonth() + 1);
      }
    }
    const nowPct = Math.max(0, Math.min(100, ((Date.now() - t0) / span) * 100));

    return { positioned, months, todayPct: nowPct };
  }, [ganttRows, baselineView]);

  return (
    <>
      <PageHead
        title="WBS, schedule & critical path"
        description={`Every task, document, RFQ, vendor action, compliance item and BOQ line inherits a WBS reference. L1 master schedule below; ${criticalCount} critical-path activit${criticalCount === 1 ? 'y' : 'ies'} flagged.`}
        actions={
          <Button variant={baselineView ? 'primary' : 'default'} onClick={() => setBaselineView((v) => !v)}>
            {baselineView ? 'Current vs baseline' : 'Baseline vs current'}
          </Button>
        }
      />

      {error ? <Notice>{error}</Notice> : null}

      <Panel title="WBS structure" sub={loading ? 'Loading' : `${rows.length} nodes`} bodyless>
        <DataTable
          columns={[
            { key: 'l', label: 'Level' },
            { key: 's', label: 'Structure' },
            { key: 'n', label: 'Nodes', align: 'right' },
            { key: 'e', label: 'Example' },
          ]}
          rows={
            loading
              ? [['Loading structure…', '', '', '']]
              : rows.length === 0
                ? [['No WBS rows yet', 'Add them under the WBS register and the table builds here', '', '']]
                : levelRows
          }
        />
      </Panel>

      <div className="mt-[18px]" />

      <Panel
        title="L1 master schedule"
        sub={`${baselineView ? 'Baseline dates' : 'Current dates'} · Critical path highlighted`}
        bodyless
      >
        {rows.length === 0 ? (
          <p className="m-0 p-4 text-[12.5px]" style={{ color: 'var(--muted)' }}>
            {loading ? 'Loading schedule…' : `No WBS rows yet for ${p?.name ?? 'this project'}. Add them under the WBS register and the master schedule builds here.`}
          </p>
        ) : (
          <>
            <div className="flex items-center gap-2 px-4 py-2.5" style={{ borderBottom: '1px solid var(--line-2)', background: 'var(--panel)' }}>
              <span className="text-[11px] uppercase tracking-wide" style={{ color: 'var(--muted)' }}>Level</span>
              <select
                value={ganttLevel}
                onChange={(e) => setGanttLevel(e.target.value)}
                className="rounded px-2 py-1 text-[12.5px] outline-none"
                style={{ border: '1px solid var(--line)', background: 'var(--panel-2)', color: 'var(--ink)' }}
              >
                {ganttLevels.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {lvl}
                  </option>
                ))}
              </select>
              <span className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
                {ganttRows.length} bar{ganttRows.length === 1 ? '' : 's'} in this tier
              </span>
            </div>
            {ganttRows.length === 0 || bars.positioned.length === 0 ? (
              <p className="m-0 px-4 py-3 text-[12.5px]" style={{ color: 'var(--muted)' }}>
                No {ganttLevel === 'All levels' ? 'dated' : ganttLevel} bars have a start or finish date yet. Fill baseline/actual dates in the WBS register and the schedule builds here.
              </p>
            ) : (
              <Gantt months={bars.months} todayPct={bars.todayPct} actual rows={bars.positioned} />
            )}
            <GanttLegend
              items={[
                { color: 'var(--red)', label: 'Critical path' },
                { color: 'var(--accent)', label: 'Non-critical' },
                { color: 'rgba(0,0,0,0.28)', label: 'Progress to date' },
              ]}
            />
          </>
        )}
      </Panel>
    </>
  );
}
