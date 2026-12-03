'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';

import { Register } from '@/components/Register';
import { Chip, KpiGrid, Notice, PageHead, Panel, DataTable } from '@/components/ui';
import { records } from '@/lib/services';
import type { RecordRow } from '@/lib/types';

/**
 * Client KYC — Bank details (CR-31, client meeting 20-11-2026).
 *
 * Top: an evidence dashboard derived live from the client_bank_kyc register —
 * each organization's cancelled cheques, the entity and individual bank
 * statements, the individual and firm ITRs, and the financial statements,
 * with a status chip per line. Bottom: the register itself, which owns the
 * add/edit/delete buttons and the full form (the cheque table with per-cheque
 * remarks, the statement and ITR durations, the remark when financials are
 * not required, and the document uploads).
 */

interface LineSpec {
  key: string;
  label: string;
  attached: string[];
  na?: string[];
}

// The six evidence lines and the words that read "present" on each. Not
// required / Not submitted are the client's own "not needed" words and read
// neutral, not missing.
const LINES: LineSpec[] = [
  { key: 'chequeStatus', label: 'Cancelled cheques', attached: ['Attached'] },
  { key: 'stmtStatus', label: 'Entity bank statement', attached: ['Attached'] },
  {
    key: 'indStmtStatus',
    label: 'Individual bank statement',
    attached: ['Attached'],
    na: ['Not required'],
  },
  { key: 'itrIndStatus', label: 'ITR individual / directors', attached: ['Attached'] },
  { key: 'itrFirmStatus', label: 'ITR of firm', attached: ['Attached'] },
  {
    key: 'finStmtStatus',
    label: 'Financial statements',
    attached: ['Submitted'],
    na: ['Not required'],
  },
];

export default function PmcBankDetailsPage() {
  const [rows, setRows] = useState<RecordRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    records
      .list('client_bank_kyc', { limit: 200 })
      .then((page) => {
        if (!cancelled) setRows(page.items);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load bank details register');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const lines = useMemo(
    () =>
      rows.map((r) => {
        const cheques = Array.isArray(r.data.cheques) ? (r.data.cheques as unknown[]) : [];
        return {
          ref: r.ref,
          org: String(r.data.orgName ?? '—'),
          chequeCount: cheques.length,
          stmtDuration: String(r.data.stmtDuration ?? ''),
          finRemark: String(r.data.finStmtRemark ?? ''),
          statuses: Object.fromEntries(LINES.map((l) => [l.key, String(r.data[l.key] ?? '')])),
        };
      }),
    [rows],
  );

  const completeCount = lines.filter((l) =>
    LINES.every((spec) => spec.attached.includes(l.statuses[spec.key] ?? '')),
  ).length;
  const naCount = lines.filter((l) =>
    LINES.some((spec) => spec.na?.includes(l.statuses[spec.key] ?? '')),
  ).length;

  const totalCheques = lines.reduce((n, l) => n + l.chequeCount, 0);

  return (
    <>
      <PageHead
        title="Client KYC — Bank details"
        description="The banking evidence: cancelled cheques of the entity (multiple, each with a remark), the entity and individual bank statements with their durations, the ITRs of individuals/directors/partners and of the firm, and the financial statements of the entity with the not-required remark."
      />

      {error ? <Notice>{error}</Notice> : null}

      {loading ? (
        <Panel title="Bank details" sub="Loading">
          <p className="m-0 p-4 text-[12.5px]" style={{ color: 'var(--muted)' }}>Loading register…</p>
        </Panel>
      ) : (
        <KpiGrid
          cols={4}
          items={[
            { label: 'Organizations', value: String(lines.length), note: 'In the bank details register' },
            { label: 'Cheques on file', value: String(totalCheques), note: 'Cancelled cheques across all organizations' },
            { label: 'Full evidence sets', value: String(completeCount), tone: 'good', note: 'Every line attached / submitted' },
            { label: 'Lines marked not required', value: String(naCount), note: 'Individual statements or financials' },
          ]}
        />
      )}

      <div className="mt-[18px]" />

      {!loading ? (
        <Panel
          title="Evidence status"
          sub={`${lines.length} organization(s) · ${LINES.length} evidence lines`}
          bodyless
        >
          {lines.length === 0 ? (
            <p className="m-0 p-4 text-[12.5px]" style={{ color: 'var(--muted)' }}>
              No bank detail sets yet. Add the first one in the register below.
            </p>
          ) : (
            <DataTable
              columns={[
                { key: 'org', label: 'Organization' },
                { key: 'cheq', label: 'Cheques', align: 'right' },
                ...LINES.map((l) => ({ key: l.key, label: l.label, align: 'right' as const })),
              ]}
              rows={lines.map((l) => {
                const cells: ReactNode[] = [
                  l.org,
                  <Chip key="cheq" tone={l.chequeCount > 0 ? 'ok' : 'mute'}>{l.chequeCount}</Chip>,
                ];
                for (const spec of LINES) {
                  const word = l.statuses[spec.key] ?? '';
                  const isAttached = spec.attached.includes(word);
                  const isNa = spec.na?.includes(word) ?? false;
                  cells.push(
                    <Chip key={spec.key} tone={isAttached ? 'ok' : isNa ? 'mute' : 'warn'}>
                      {word || '—'}
                    </Chip>,
                  );
                }
                return cells;
              })}
            />
          )}
        </Panel>
      ) : null}

      <div className="mt-[18px]" />

      <Register
        typeKey="client_bank_kyc"
        title="Bank details register"
        description="Add, edit and delete bank evidence sets. The cheque table carries one row per cancelled cheque with its remark and uploads; statements and ITRs carry their duration and the uploads; financials carry the not-required remark."
      />
    </>
  );
}
