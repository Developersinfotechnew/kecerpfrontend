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

  return (
    <>
      <PageHead
        title="Project WIP Finance report"
        description={`${report.fyLabel} · ${report.scopeLabel} · Budget, Commitment, Actual and Assigned per discipline`}
      />

      <Panel title="How each column is read" bodyless>
        <ul className="m-0 pl-4 text-[13px]" style={{ color: 'var(--muted)' }}>
          <li><b style={{ color: 'var(--ink)' }}>Budget</b> — decided at the time of project onboarding.</li>
          <li><b style={{ color: 'var(--ink)' }}>Commitment</b> — the amount where a PR/PO has been made (PO value in the discipline).</li>
          <li><b style={{ color: 'var(--ink)' }}>Actual</b> — sum of advance paid to the vendor + GRN posted by the store keeper.</li>
          <li><b style={{ color: 'var(--ink)' }}>Assigned</b> — Actual + Commitment + remaining order plan.</li>
        </ul>
      </Panel>

      <KpiGrid items={totals} />

      {report.projects.map((p) => {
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
      })}
    </>
  );
}
