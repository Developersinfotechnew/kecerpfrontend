'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';

import { Button, Chip, DataTable, Grid, KVList, Notice, PageHead, Panel } from '@/components/ui';
import { useProjectData } from '@/lib/project-data';
import { records } from '@/lib/services';
import type { RecordRow } from '@/lib/types';

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// The four CBG spec lines and their limits; readings come from the lab tests.
const CBG_PARAMS: Array<{ key: string; spec: string; unit: string }> = [
  { key: 'CH₄', spec: '≥ 95%', unit: '%' },
  { key: 'CO₂', spec: '≤ 4%', unit: '%' },
  { key: 'H₂S', spec: '≤ 5 ppm', unit: 'ppm' },
  { key: 'Moisture', spec: '≤ 10 ppm', unit: 'ppm' },
];

/** Quality and SHE — CBG spec vs actual, CAPA and the SHE register, all live. */
export default function OmQualityPage() {
  const router = useRouter();
  const { current: p } = useProjectData();

  const [labs, setLabs] = useState<RecordRow[]>([]);
  const [permits, setPermits] = useState<RecordRow[]>([]);
  const [obs, setObs] = useState<RecordRow[]>([]);
  const [checks, setChecks] = useState<RecordRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const pid = p?.id;
      const [l, pw, o, c] = await Promise.all([
        records.list('om_lab_tests', { projectId: pid, limit: 200 }),
        records.list('hse_permits', { projectId: pid, limit: 200 }),
        records.list('hse_observations', { projectId: pid, limit: 200 }),
        records.list('safety_checks', { projectId: pid, limit: 200 }),
      ]);
      setLabs(l.items);
      setPermits(pw.items);
      setObs(o.items);
      setChecks(c.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the quality & SHE registers');
    } finally {
      setLoading(false);
    }
  }, [p?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Per-parameter average over the project's CBG gas tests, newest rows first.
  const specRows = useMemo(() => {
    const cbg = labs.filter((r) => String(r.data.testType) === 'CBG');
    return CBG_PARAMS.map((pdef) => {
      const readings = cbg
        .filter((r) => String(r.data.parameter) === pdef.key)
        .map((r) => num(r.data.reading));
      const avg = readings.length ? readings.reduce((s, n) => s + n, 0) / readings.length : null;
      const out = cbg.some(
        (r) => String(r.data.parameter) === pdef.key && String(r.data.result) === 'Out of spec',
      );
      return { ...pdef, avg, out, n: readings.length };
    });
  }, [labs]);

  // CAPA: the newest open observation with a corrective action.
  const capa = useMemo(() => {
    const open = obs
      .filter((r) => ['Open', 'In progress', 'Overdue'].includes(String(r.data.status)))
      .sort((a, b) => String(b.data.dueDate ?? '').localeCompare(String(a.data.dueDate ?? '')));
    return open[0] ?? null;
  }, [obs]);

  // SHE register: every safety-side row across the four registers, newest first.
  const sheRows = useMemo(() => {
    const rows: Array<{ key: string; type: string; detail: string; date: string; status: string; tone: 'ok' | 'warn' | 'bad' | 'info' | 'mute' }> = [
      ...permits.map((r) => ({
        key: `pw-${r.ref}`,
        type: 'PTW',
        detail: `${String(r.data.type ?? '')} — ${String(r.data.activity ?? r.ref)}`,
        date: String(r.data.validFrom ?? ''),
        status: String(r.data.status ?? ''),
        tone: (r.data.status === 'Active' ? 'info' : r.data.status === 'Open' ? 'warn' : 'ok') as 'ok' | 'warn' | 'bad' | 'info' | 'mute',
      })),
      ...obs.map((r) => ({
        key: `ob-${r.ref}`,
        type: String(r.data.category ?? 'Observation'),
        detail: String(r.data.headline ?? r.ref),
        date: String(r.data.dueDate ?? ''),
        status: String(r.data.status ?? ''),
        tone: (r.data.status === 'Closed' ? 'ok' : r.data.status === 'Overdue' ? 'bad' : 'warn') as 'ok' | 'warn' | 'bad' | 'info' | 'mute',
      })),
      ...checks.map((r) => ({
        key: `ck-${r.ref}`,
        type: 'Inspection',
        detail: `${String(r.data.type ?? '')} — ${String(r.data.area ?? r.ref)}`,
        date: String(r.data.completedDate ?? r.data.scheduledDate ?? ''),
        status: `${num(r.data.nonConformances)} non-conformance${num(r.data.nonConformances) === 1 ? '' : 's'}`,
        tone: (num(r.data.nonConformances) > 0 ? 'warn' : 'ok') as 'ok' | 'warn' | 'bad' | 'info' | 'mute',
      })),
      ...labs.filter((r) => String(r.data.testType) !== 'CBG').map((r) => ({
        key: `lb-${r.ref}`,
        type: 'Gas test',
        detail: `${String(r.data.parameter ?? '')} — ${String(r.data.source ?? r.ref)}`,
        date: String(r.data.sampleDate ?? ''),
        status: String(r.data.result ?? ''),
        tone: (String(r.data.result) === 'Out of spec' ? 'bad' : String(r.data.result) === 'Pending' ? 'warn' : 'ok') as 'ok' | 'warn' | 'bad' | 'info' | 'mute',
      })),
    ];
    const short = (d: string) => (d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) : '—');
    rows.forEach((r) => {
      r.date = short(r.date);
    });
    return rows.sort((a, b) => a.detail.localeCompare(b.detail));
  }, [permits, obs, checks, labs]);

  return (
    <>
      <PageHead
        title="Quality & SHE"
        description="Raw biogas and CBG quality against specification, and the safety register — permits, gas testing, incidents and inspections."
        actions={
          <>
            <Button onClick={() => void load()}>Refresh</Button>
            <Button onClick={() => router.push('/registers/om_lab_tests?new=1')}>Log gas test</Button>
            <Button variant="primary" onClick={() => router.push('/registers/ehs_incidents?new=1')}>Report incident</Button>
          </>
        }
      />

      {error ? <Notice>{error}</Notice> : null}

      <Panel
        title="Quality — CBG specification vs actual"
        sub={loading ? 'Loading' : `${labs.filter((r) => String(r.data.testType) === 'CBG').length} CBG lab tests`}
        bodyless
      >
        <DataTable
          columns={[
            { key: 'p', label: 'Parameter' },
            { key: 's', label: 'Specification' },
            { key: 'a', label: "Today's average" },
            { key: 'st', label: 'Status', align: 'right' },
          ]}
          rows={
            specRows.length === 0
              ? [['No CBG lab tests yet', 'Log gas tests under the Lab tests register', '', '']]
              : specRows.map((r) => [
                  r.key,
                  r.spec,
                  r.avg === null ? '—' : `${r.avg.toFixed(1)} ${r.unit}`,
                  r.avg === null
                    ? <Chip key="s" tone="mute">No data</Chip>
                    : r.out
                      ? <Chip key="s" tone="bad">Deviation</Chip>
                      : <Chip key="s" tone="ok">Within spec</Chip>,
                ])
          }
        />
      </Panel>

      <Grid cols={2}>
        <Panel title={capa ? `CAPA — ${String(capa.data.headline ?? '')}` : 'CAPA — no open corrective action'}>
          {capa ? (
            <KVList
              pairs={[
                ['Root cause', String(capa.data.category ?? '—')],
                ['Corrective action', String(capa.data.correctiveAction ?? '—')],
                ['Owner', String(capa.data.owner ?? '—')],
                ['Target closure', String(capa.data.dueDate ?? '—')],
              ]}
            />
          ) : (
            <p className="m-0 text-[12.5px]" style={{ color: 'var(--muted)' }}>
              No open HSE observations with a corrective action. Log one under HSE observations.
            </p>
          )}
        </Panel>
        <Panel title="SHE register" sub="Permits, observations, checks and gas tests" bodyless>
          <DataTable
            columns={[
              { key: 't', label: 'Type' },
              { key: 'd', label: 'Detail' },
              { key: 'dt', label: 'Date' },
              { key: 's', label: 'Status', align: 'right' },
            ]}
            rows={
              sheRows.length === 0
                ? [['No SHE records yet', 'Permits, observations, checks and gas tests land here', '', '']]
                : sheRows.map((r) => [
                    r.type,
                    r.detail,
                    r.date,
                    <Chip key="s" tone={r.tone}>{r.status}</Chip>,
                  ])
            }
          />
        </Panel>
      </Grid>
    </>
  );
}
