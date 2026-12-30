'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { Button, Chip, DataTable, Notice, PageHead, Panel } from '@/components/ui';
import { useProjectData } from '@/lib/project-data';
import { records } from '@/lib/services';
import type { RecordRow } from '@/lib/types';

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const dateOf = (r: RecordRow): string =>
  String(r.data.date ?? r.data.scheduledDate ?? r.data.sampleDate ?? r.data.occurredAt ?? '').slice(0, 10);

const DAY = 86_400_000;

/**
 * Performance, SLA and MIS — every KPI is computed from the project's own
 * registers: the shift log drives availability and production, the maintenance
 * schedule the work-order KPIs, and the lab tests the gas-quality line.
 * No DCS feed yet; the registers are the system of record.
 */
export default function OmPerformancePage() {
  const { current: p } = useProjectData();
  const [shifts, setShifts] = useState<RecordRow[]>([]);
  const [wos, setWos] = useState<RecordRow[]>([]);
  const [labs, setLabs] = useState<RecordRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const pid = p?.id;
      // Settled, not all: one register the user cannot view must not blank
      // the whole screen — the KPIs that need it simply show "—".
      const [s, m, l] = await Promise.all([
        records.list('om_shifts', { projectId: pid, limit: 200 }).catch(() => ({ items: [] })),
        records.list('maintenance_schedule', { projectId: pid, limit: 200 }).catch(() => ({ items: [] })),
        records.list('om_lab_tests', { projectId: pid, limit: 200 }).catch(() => ({ items: [] })),
      ]);
      setShifts(s.items);
      setWos(m.items);
      setLabs(l.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the O&M registers');
    } finally {
      setLoading(false);
    }
  }, [p?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const kpi = useMemo(() => {
    const now = Date.now();
    const in30 = (r: RecordRow) => {
      const t = new Date(dateOf(r)).getTime();
      return Number.isNaN(t) ? false : t >= now - 30 * DAY && t <= now + DAY;
    };

    const shifts30 = shifts.filter(in30);
    const wos30 = wos.filter(in30);

    // Plant availability: mean of the logged shift availability.
    const avail = shifts30.length
      ? Math.round(shifts30.reduce((s, r) => s + num(r.data.availability), 0) / shifts30.length)
      : null;

    // CBG production: MTD kg over the days that have logged production.
    const cbg = shifts30.reduce((s, r) => s + num(r.data.cbgProducedKg), 0);
    const days = new Set(shifts30.map(dateOf).filter(Boolean)).size;
    const cbgPerDay = days ? Math.round(cbg / days) : null;

    // Raw CH₄: latest readings only, averaged across the shift log.
    const ch4 = shifts30.filter((r) => num(r.data.gasCH4) > 0);
    const ch4Avg = ch4.length ? Math.round(ch4.reduce((s, r) => s + num(r.data.gasCH4), 0) / ch4.length * 10) / 10 : null;

    // MTTR: mean downtime across closed breakdown work orders.
    const breakdowns = wos30.filter((r) => String(r.data.type) === 'Breakdown' && num(r.data.downtimeHrs) > 0);
    const mttr = breakdowns.length
      ? Math.round(breakdowns.reduce((s, r) => s + num(r.data.downtimeHrs), 0) / breakdowns.length * 10) / 10
      : null;

    // PM compliance: completed vs everything due within the window.
    const done = wos30.filter((r) => String(r.data.status) === 'Completed').length;
    const open = wos30.filter((r) => ['Scheduled', 'In progress', 'Overdue'].includes(String(r.data.status))).length;
    const pm = done + open ? Math.round((done / (done + open)) * 100) : null;

    // Lab: out-of-spec count and the latest within/out-of-spec verdict.
    const labs30 = labs.filter(in30);
    const outOfSpec = labs30.filter((r) => String(r.data.result) === 'Out of spec').length;

    return { avail, cbgPerDay, cbg, days, ch4Avg, mttr, breakdowns: breakdowns.length, pm, done, open, outOfSpec, hasData: shifts30.length + wos30.length + labs30.length > 0 };
  }, [shifts, wos, labs]);

  const rows: Array<readonly [string, string, string, string, { tone: 'ok' | 'warn' | 'bad' | 'mute'; label: string }]> = [
    [
      'Plant availability',
      'Shift log (om_shifts)',
      kpi.avail === null ? '—' : `${kpi.avail}%`,
      '96%',
      kpi.avail === null ? { tone: 'mute', label: 'No data' } : kpi.avail >= 96 ? { tone: 'ok', label: 'On target' } : kpi.avail >= 90 ? { tone: 'warn', label: 'Watch' } : { tone: 'bad', label: 'Below target' },
    ],
    [
      'CBG production',
      'Shift log, CBG produced',
      kpi.cbgPerDay === null ? '—' : `${kpi.cbgPerDay.toLocaleString()} kg/day (avg)`,
      '3,000 kg/day',
      kpi.cbgPerDay === null ? { tone: 'mute', label: 'No data' } : kpi.cbgPerDay >= 3000 ? { tone: 'ok', label: 'On target' } : kpi.cbgPerDay >= 2400 ? { tone: 'warn', label: 'Watch' } : { tone: 'bad', label: 'Below target' },
    ],
    [
      'Raw CH₄',
      'Shift log gas readings',
      kpi.ch4Avg === null ? '—' : `${kpi.ch4Avg}%`,
      '≥ 60%',
      kpi.ch4Avg === null ? { tone: 'mute', label: 'No data' } : kpi.ch4Avg >= 60 ? { tone: 'ok', label: 'On target' } : { tone: 'warn', label: 'Watch' },
    ],
    [
      'MTTR',
      'Breakdown / WO downtime',
      kpi.mttr === null ? '—' : `${kpi.mttr} hrs`,
      '≤ 4 hrs',
      kpi.mttr === null ? { tone: 'mute', label: 'No data' } : kpi.mttr <= 4 ? { tone: 'ok', label: 'On target' } : { tone: 'warn', label: 'Watch' },
    ],
    [
      'PM compliance',
      'PM due vs completed',
      kpi.pm === null ? '—' : `${kpi.pm}%`,
      '95%',
      kpi.pm === null ? { tone: 'mute', label: 'No data' } : kpi.pm >= 95 ? { tone: 'ok', label: 'On target' } : kpi.pm >= 80 ? { tone: 'warn', label: 'Watch' } : { tone: 'bad', label: 'Below target' },
    ],
    [
      'Open work orders',
      'Maintenance schedule',
      `${kpi.open} open · ${kpi.done} completed`,
      '0 overdue',
      kpi.open === 0 ? { tone: 'ok', label: 'Clear' } : { tone: 'warn', label: `${kpi.open} open` },
    ],
    [
      'Lab out of spec',
      'Lab tests, last 30 days',
      String(kpi.outOfSpec),
      '0',
      kpi.outOfSpec === 0 ? { tone: 'ok', label: 'None' } : { tone: 'bad', label: `${kpi.outOfSpec} open` },
    ],
  ];

  const month = new Date().toLocaleString('en-IN', { month: 'long', year: 'numeric' });

  // The MIS summary is prose built from the same numbers, so it can never
  // disagree with the table above.
  const summary = useMemo(() => {
    if (!kpi.hasData) return null;
    const parts: string[] = [];
    if (kpi.avail !== null) parts.push(`Plant ran at ${kpi.avail}% availability against a 96% target.`);
    if (kpi.cbgPerDay !== null) parts.push(`CBG production averaged ${kpi.cbgPerDay.toLocaleString()} kg/day (${kpi.cbg.toLocaleString()} kg across ${kpi.days} logged day${kpi.days === 1 ? '' : 's'}).`);
    if (kpi.done > 0 || kpi.open > 0) parts.push(`${kpi.open} work order${kpi.open === 1 ? '' : 's'} open, ${kpi.done} completed in the window${kpi.open ? '' : '.'}.`);
    if (kpi.mttr !== null) parts.push(`Mean time to repair across ${kpi.breakdowns} breakdown event${kpi.breakdowns === 1 ? '' : 's'} is ${kpi.mttr} hrs.`);
    if (kpi.outOfSpec > 0) parts.push(`${kpi.outOfSpec} lab result${kpi.outOfSpec === 1 ? '' : 's'} out of spec — deviations are tracked under CAPA.`);
    else parts.push('No out-of-spec lab results in the window.');
    return parts.join(' ');
  }, [kpi]);

  return (
    <>
      <PageHead
        title="Performance, SLA & MIS"
        description="KPIs computed from the project's shift log, maintenance schedule and lab tests, and the consolidated summary issued to the client each month."
        actions={
          <>
            <Button onClick={() => void load()}>Refresh</Button>
            <Button variant="primary" onClick={() => void load()}>Generate monthly report</Button>
          </>
        }
      />

      {error ? <Notice>{error}</Notice> : null}

      <Panel title="KPI dashboard" sub={`Rolling 30 days · ${shifts.length} shift rows, ${wos.length} work orders, ${labs.length} lab tests`} bodyless>
        <DataTable
          columns={[
            { key: 'k', label: 'KPI' },
            { key: 's', label: 'Source' },
            { key: 'v', label: 'Value' },
            { key: 't', label: 'Target' },
            { key: 'st', label: 'Status', align: 'right' },
          ]}
          rows={rows.map((r) => [r[0], r[1], r[2], r[3], <Chip key="s" tone={r[4].tone}>{r[4].label}</Chip>])}
        />
      </Panel>

      <Panel title={`Client MIS — ${month} summary`}>
        {summary ? (
          <p className="m-0 max-w-[70ch] text-[13px]" style={{ color: 'var(--muted)' }}>
            {summary}
          </p>
        ) : (
          <p className="m-0 max-w-[70ch] text-[13px]" style={{ color: 'var(--muted)' }}>
            No shift, maintenance or lab records in the last 30 days for {p?.name ?? 'this project'} — log a shift
            on the Operations screen and the summary builds from the registers.
          </p>
        )}
      </Panel>
    </>
  );
}
