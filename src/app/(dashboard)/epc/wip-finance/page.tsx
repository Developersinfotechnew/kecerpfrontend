'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  DataTable, KpiGrid, Notice, PageHead, Panel,
} from '@/components/ui';
import { L } from '@/lib/project-data';
import { records, type WipFinanceReport } from '@/lib/services';

/**
 * Project WIP Finance report (client).
 *
 * Per project, per discipline:
 *   Budget     decided at project onboarding (the project's approved budget,
 *              carried on the project row).
 *   Commitment PO value made in the discipline (Raise PO, decided rows).
 *   Actual     advance paid to the vendor + GRN posted by the store keeper,
 *              both read per discipline.
 *   Assigned   Actual + Commitment + the discipline's remaining order plan.
 *
 * Read-only roll-up over the existing registers; nothing is stored here.
 */
export default function WipFinancePage() {
  const [report, setReport] = useState<WipFinanceReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** Which project's detail table is open. With 5-6 projects the stacked
   *  sections got long, so one project shows at a time behind buttons. */
  const [selProject, setSelProject] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await records.wipFinance());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the WIP finance report');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const totals = useMemo(
    () =>
      report
        ? [
            { label: 'Budget', value: `₹${L(report.totals.budgetL)}` },
            { label: 'Commitment', value: `₹${L(report.totals.commitmentL)}` },
            { label: 'Actual', value: `₹${L(report.totals.actualL)}` },
            { label: 'Assigned', value: `₹${L(report.totals.assignedL)}` },
          ]
        : [],
    [report],
  );

  if (loading) {
    return <PageHead title="Project WIP Finance report" description="Loading report…" />;
  }
  if (error || !report) {
    return (
      <>
        <PageHead title="Project WIP Finance report" description="Per discipline cost position" />
        <Notice>{error ?? 'No projects in scope yet.'}</Notice>
      </>
    );
  }

  // Only the two live plant projects are click targets; everything else
  // in the in-scope portfolio still rolls into the KPI totals above but is
  // not a button. The client asked to keep the strip to two.
  const buttons = report.projects.filter(
    (p) => p.name.includes('4.8 TPD') || p.name.includes('CBG Park'),
  );

  return (
    <>
      <PageHead
        title="Project WIP Finance report"
        description={`${report.fyLabel} · ${report.scopeLabel} · Budget, Commitment, Actual and Assigned per discipline`}
      />

      <KpiGrid items={totals} />

      {/* One project at a time: click a project, its detail table opens.
          The client wants only the two live plant projects buttoned in;
          the rest of the in-scope portfolio stays in the KPI totals above,
          just not as click targets. */}
      <div className="mb-4 flex flex-wrap gap-2">
        {buttons.map((p) => {
          const active = (selProject ?? buttons[0]?.projectId) === p.projectId;
          return (
            <button
              key={p.projectId}
              type="button"
              onClick={() => setSelProject(p.projectId)}
              className="wip-proj-btn"
              style={{
                border: `1px solid ${active ? 'var(--accent)' : 'var(--accent-soft)'}`,
                background: active ? 'var(--accent)' : 'var(--accent-soft)',
                color: active ? '#fff' : 'var(--accent)',
                borderRadius: 8,
                padding: '8px 14px',
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: active ? 700 : 500,
              }}
            >
              {p.name}
              <span style={{ opacity: 0.55, marginLeft: 8, fontWeight: 400 }}>{p.code}</span>
            </button>
          );
        })}
      </div>

      {(() => {
        // `?.` + the `if (!p)` guard below: an in-scope report with zero
        // projects renders the button strip empty and no detail panel.
        const activeId = selProject ?? buttons[0]?.projectId;
        const p = report.projects.find((x) => x.projectId === activeId);
        if (!p) return null;
        const cols = [
          { key: 'disc', label: 'Discipline' },
          { key: 'budget', label: 'Budget (₹L)', align: 'right' as const },
          { key: 'commit', label: 'Commitment (₹L)', align: 'right' as const },
          { key: 'actual', label: 'Actual (₹L)', align: 'right' as const },
          { key: 'assigned', label: 'Assigned (₹L)', align: 'right' as const },
        ];
        const rows = p.rows.map((r) =>
          r.budgetL === null ? (
            [
              <span key="d">{r.discipline}</span>,
              <span key="b" className="num">—</span>,
              <span key="c" className="num">{L(r.commitmentL)}</span>,
              <span key="a" className="num">{L(r.actualL)}</span>,
              <span key="x" className="num">{L(r.assignedL)}</span>,
            ]
          ) : (
            [
              <span key="d" className="font-semibold">{r.projectLabel}</span>,
              <span key="b" className="num font-semibold">{L(r.budgetL ?? 0)}</span>,
              <span key="c" className="num font-semibold">{L(r.commitmentL)}</span>,
              <span key="a" className="num font-semibold">{L(r.actualL)}</span>,
              <span key="x" className="num font-semibold">{L(r.assignedL)}</span>,
            ]
          ),
        );
        return (
          <Panel key={p.projectId} title={p.name} sub={`${report.fyLabel} · ${p.code}`} bodyless>
            <DataTable columns={cols} rows={rows} />
          </Panel>
        );
      })()}
    </>
  );
}
