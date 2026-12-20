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
  progress: number;
  status: string;
}

const HEALTH_LABEL: Record<string, string> = {
  green: 'On track',
  amber: 'At risk',
  red: 'Delayed',
};

export default function ClientDashboardPage() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const all = await projectService.list();
      setProjects(all as ProjectSummary[]);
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
  const avgProgress = projects.length > 0 ? Math.round(projects.reduce((s, p) => s + (p.progress ?? 0), 0) / projects.length) : 0;
  const onTrack = projects.filter((p) => p.health === 'green').length;
  const atRisk = projects.filter((p) => p.health === 'amber').length;
  const delayed = projects.filter((p) => p.health === 'red').length;

  return (
    <>
      <PageHead title="Client dashboard" description="Overview of your projects at a glance." />

      {error ? <Panel title="Error" bodyless><p className="text-[12.5px]" style={{ color: 'var(--red)' }}>{error}</p></Panel> : null}

      {loading ? (
        <div className="rounded p-6 text-center text-[13px]" style={{ background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--muted)' }}>
          Loading…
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
              { label: 'Total capacity', value: `${totalCapacity.toLocaleString()} TPD`, note: 'Combined' },
              { label: 'Contract value', value: `₹${(totalContract / 1e6).toFixed(1)}M`, note: 'Total value' },
              { label: 'Avg progress', value: `${avgProgress}%`, note: 'Across all projects' },
            ]}
          />

          <div className="mt-[18px] grid gap-3 grid-cols-1 md:grid-cols-3">
            <div className="rounded-lg p-4" style={{ background: 'var(--ok-soft)', border: '1px solid var(--line)' }}>
              <div className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--ok)' }}>On track</div>
              <div className="mt-1 text-[28px] font-bold num" style={{ color: 'var(--ok)' }}>{onTrack}</div>
              <div className="text-[12px]" style={{ color: 'var(--muted)' }}>Projects healthy</div>
            </div>
            <div className="rounded-lg p-4" style={{ background: '#fef3c7', border: '1px solid #fcd34d' }}>
              <div className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: '#b45309' }}>At risk</div>
              <div className="mt-1 text-[28px] font-bold num" style={{ color: '#b45309' }}>{atRisk}</div>
              <div className="text-[12px]" style={{ color: 'var(--muted)' }}>Need attention</div>
            </div>
            <div className="rounded-lg p-4" style={{ background: '#fee2e2', border: '1px solid #fecaca' }}>
              <div className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: '#b91c1c' }}>Delayed</div>
              <div className="mt-1 text-[28px] font-bold num" style={{ color: '#b91c1c' }}>{delayed}</div>
              <div className="text-[12px]" style={{ color: 'var(--muted)' }}>Behind schedule</div>
            </div>
          </div>

          <div className="mt-[18px] grid gap-3 grid-cols-1 md:grid-cols-2">
            <Panel title="Largest projects by capacity" sub="Top plants in your scope">
              <div className="grid gap-2">
                {[...projects].sort((a, b) => b.capacityTpd - a.capacityTpd).slice(0, 5).map((p) => (
                  <div key={p.id} className="flex items-center justify-between rounded px-3 py-2" style={{ background: 'var(--panel-2)', border: '1px solid var(--line-2)' }}>
                    <div>
                      <div className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>{p.name}</div>
                      <div className="text-[11px]" style={{ color: 'var(--muted)' }}>{p.code}</div>
                    </div>
                    <div className="text-right">
                      <div className="text-[13px] font-semibold num">{p.capacityTpd.toLocaleString()} <span style={{ color: 'var(--muted)' }}>TPD</span></div>
                      <div className="text-[11px]" style={{ color: 'var(--muted)' }}>{p.progress}% complete</div>
                    </div>
                  </div>
                ))}
              </div>
            </Panel>

            <Panel title="Contract value" sub="Highest-value projects">
              <div className="grid gap-2">
                {[...projects].sort((a, b) => b.contractValue - a.contractValue).slice(0, 5).map((p) => (
                  <div key={p.id} className="flex items-center justify-between rounded px-3 py-2" style={{ background: 'var(--panel-2)', border: '1px solid var(--line-2)' }}>
                    <div>
                      <div className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>{p.name}</div>
                      <div className="text-[11px]" style={{ color: 'var(--muted)' }}>{p.location}</div>
                    </div>
                    <div className="text-right">
                      <div className="text-[13px] font-semibold num">₹{(p.contractValue / 1e6).toFixed(1)}<span style={{ color: 'var(--muted)' }}>M</span></div>
                      <div className="text-[11px]" style={{ color: 'var(--muted)' }}>
                        {p.health ? HEALTH_LABEL[p.health] : '—'}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </Panel>
          </div>
        </>
      )}
    </>
  );
}
