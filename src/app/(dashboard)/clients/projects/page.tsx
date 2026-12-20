'use client';

import { useCallback, useEffect, useState } from 'react';

import { projects as projectService } from '@/lib/services';
import { PageHead, Panel, VitalsRail } from '@/components/ui';

interface ProjectSummary {
  id: string;
  name: string;
  code: string;
  location: string;
  technology: string;
  capacityTpd: number;
  contractValue: number;
  health: 'green' | 'amber' | 'red' | null;
  enabledStages: string[];
  startDate: string | null;
  endDate: string | null;
  clientId: string;
}

const HEALTH_LABEL: Record<string, string> = {
  green: 'On track',
  amber: 'At risk',
  red: 'Delayed',
};

export default function MyProjectsPage() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const all = await projectService.list();
      setProjects(all as unknown as ProjectSummary[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load projects');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const totalContract = projects.reduce((s, p) => s + (p.contractValue ?? 0), 0);
  const totalCapacity = projects.reduce((s, p) => s + (p.capacityTpd ?? 0), 0);

  return (
    <>
      <PageHead title="My projects" description="All projects linked to your client account." />

      {error ? <Panel title="Error" bodyless><p className="text-[12.5px]" style={{ color: 'var(--red)' }}>{error}</p></Panel> : null}

      {loading ? (
        <div className="rounded p-6 text-center text-[13px]" style={{ background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--muted)' }}>
          Loading projects…
        </div>
      ) : projects.length === 0 ? (
        <Panel title="No projects yet" bodyless>
          <p className="text-[13px]" style={{ color: 'var(--muted)' }}>
            You do not have any projects linked to your account yet. Please contact the KEC team.
          </p>
        </Panel>
      ) : (
        <>
          <VitalsRail
            items={[
              { label: 'Projects', value: String(projects.length), note: 'In your scope' },
              { label: 'Total capacity', value: `${totalCapacity.toLocaleString()} TPD`, note: 'Across all projects' },
              { label: 'Contract value', value: `₹${(totalContract / 1e6).toFixed(1)}M`, note: 'Combined' },
            ]}
          />

          <div className="mt-[18px] grid gap-3 grid-cols-1 md:grid-cols-2 xl:grid-cols-3">
            {projects.map((p) => (
              <div
                key={p.id}
                className="rounded-lg p-4"
                style={{ background: 'var(--panel)', border: '1px solid var(--line)', boxShadow: '0 1px 2px rgba(15,23,41,.03)' }}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h4 className="m-0 truncate text-[15px] font-semibold" style={{ color: 'var(--ink)' }}>
                      {p.name}
                    </h4>
                    <div className="mt-0.5 text-[12px]" style={{ color: 'var(--muted)' }}>
                      <span className="num">{p.code}</span>
                      {p.location ? ` · ${p.location}` : ''}
                    </div>
                    {p.technology ? (
                      <div className="mt-0.5 text-[11px]" style={{ color: 'var(--muted)' }}>{p.technology}</div>
                    ) : null}
                  </div>
                  {p.health ? (
                    <span
                      className="inline-block rounded px-1.5 py-[2px] text-[10px] font-semibold uppercase tracking-wide"
                      style={
                        p.health === 'green'
                          ? { background: 'var(--ok-soft)', color: 'var(--ok)' }
                          : p.health === 'amber'
                            ? { background: '#fef3c7', color: '#b45309' }
                            : { background: '#fee2e2', color: '#b91c1c' }
                      }
                    >
                      {HEALTH_LABEL[p.health]}
                    </span>
                  ) : null}
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2">
                  <div className="rounded px-2.5 py-2" style={{ background: 'var(--panel-2)', border: '1px solid var(--line-2)' }}>
                    <div className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--muted)' }}>Capacity</div>
                    <div className="mt-0.5 text-[13px] font-semibold num">{p.capacityTpd?.toLocaleString() ?? '—'} <span style={{ color: 'var(--muted)' }}>TPD</span></div>
                  </div>
                  <div className="rounded px-2.5 py-2" style={{ background: 'var(--panel-2)', border: '1px solid var(--line-2)' }}>
                    <div className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--muted)' }}>Contract value</div>
                    <div className="mt-0.5 text-[13px] font-semibold num">₹{(p.contractValue / 1e6).toFixed(1)}<span style={{ color: 'var(--muted)' }}>M</span></div>
                  </div>
                </div>

                {p.enabledStages?.length > 0 ? (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {p.enabledStages.map((s) => (
                      <span key={s} className="rounded-full px-2 py-[3px] text-[10.5px] font-semibold uppercase" style={{ background: 'var(--accent-soft)', color: 'var(--accent-dark)' }}>
                        {s}
                      </span>
                    ))}
                  </div>
                ) : null}

                {(p.startDate || p.endDate) && (
                  <div className="mt-2.5 text-[11.5px]" style={{ color: 'var(--muted)' }}>
                    {p.startDate ? `Start: ${new Date(p.startDate).toLocaleDateString('en-IN')}` : ''}
                    {p.startDate && p.endDate ? ' · ' : ''}
                    {p.endDate ? `End: ${new Date(p.endDate).toLocaleDateString('en-IN')}` : ''}
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}
