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
 * each organization's primary bank account (masked number), its additional
 * accounts, the cancelled cheques, the entity and individual bank
 * statements, the individual and firm ITRs, and the financial statements,
 * with a status chip per line. Bottom: the register itself, which owns the
 * add/edit/delete buttons and the full form (the bank account blocks, the
 * cheque table with per-cheque remarks and account, the from / to
 * statement periods, the ITR assessment years, the financial document
 * type and year with the not-required remark and the version history, and
 * the document uploads).
 */

interface LineSpec {
  key: string;
  label: string;
  attached: string[];
  na?: string[];
}

// The six evidence lines and the words that read "present" on each. Not
// required / Not submitted are the client's own "not needed" words and read
// neutral, not missing. FRD pass: the ITR lines gained the "Not required"
// word, so they read neutral on it too.
const LINES: LineSpec[] = [
  { key: 'chequeStatus', label: 'Cancelled cheques', attached: ['Attached'] },
  { key: 'stmtStatus', label: 'Entity bank statement', attached: ['Attached'] },
  {
    key: 'indStmtStatus',
    label: 'Individual bank statement',
    attached: ['Attached'],
    na: ['Not required'],
  },
  {
    key: 'itrIndStatus',
    label: 'ITR individual / directors',
    attached: ['Attached'],
    na: ['Not required'],
  },
  {
    key: 'itrFirmStatus',
    label: 'ITR of firm',
    attached: ['Attached'],
    na: ['Not required'],
  },
  {
    key: 'finStmtStatus',
    label: 'Financial statements',
    attached: ['Submitted'],
    na: ['Not required'],
  },
];

// FRD §4.1: the account number has restricted display. The register stores
// it whole; the list view masks it to the last four digits, the operator
// opens the row to read it.
function maskAcct(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '—';
  return s.length <= 4 ? s : `•••• ${s.slice(-4)}`;
}

export default function BackofficeBankDetailsPage() {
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
        const extra = Array.isArray(r.data.bankAccounts) ? (r.data.bankAccounts as unknown[]) : [];
        const finHistory = Array.isArray(r.data.finStmtHistory) ? (r.data.finStmtHistory as unknown[]) : [];
        const periodFrom = String(r.data.stmtPeriodFrom ?? '');
        const periodTo = String(r.data.stmtPeriodTo ?? '');
        return {
          ref: r.ref,
          org: String(r.data.orgName ?? '—'),
          primaryAcct: maskAcct(r.data.bankAccountNo),
          bank: String(r.data.bankName ?? ''),
          bankStatus: String(r.data.bankStatus ?? ''),
          extraAccounts: extra.length,
          chequeCount: cheques.length,
          // FRD pass: the period reads from / to; a legacy free-text
          // duration row still shows through the fallback.
          period: periodFrom || periodTo ? `${periodFrom || '…'} – ${periodTo || '…'}` : String(r.data.stmtDuration ?? ''),
          finVersions: finHistory.length,
          finRemark: String(r.data.finStmtRemark ?? ''),
          statuses: Object.fromEntries(LINES.map((l) => [l.key, String(r.data[l.key] ?? '')])),
          verify: {
            bank: String(r.data.bankVerify ?? ''),
            itr: String(r.data.itrVerify ?? ''),
            fin: String(r.data.finVerify ?? ''),
          },
        };
      }),
    [rows],
  );

  const totalCheques = lines.reduce((n, l) => n + l.chequeCount, 0);
  const totalAccounts = lines.reduce((n, l) => n + (l.primaryAcct !== '—' ? 1 : 0) + l.extraAccounts, 0);
  const verifiedCount = lines.filter((l) =>
    ['bank', 'itr', 'fin'].every((g) => l.verify[g as 'bank' | 'itr' | 'fin'] === 'Verified'),
  ).length;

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
            { label: 'Bank accounts on file', value: String(totalAccounts), note: 'Primary plus additional accounts' },
            { label: 'Cheques on file', value: String(totalCheques), note: 'Cancelled cheques across all organizations' },
            { label: 'Fully verified', value: String(verifiedCount), tone: verifiedCount > 0 ? 'good' : undefined, note: 'Bank, ITR and financials all Verified' },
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
                { key: 'acct', label: 'Primary account' },
                { key: 'cheq', label: 'Cheques', align: 'right' },
                ...LINES.map((l) => ({ key: l.key, label: l.label, align: 'right' as const })),
              ]}
              rows={lines.map((l) => {
                const cells: ReactNode[] = [
                  l.org,
                  <span key="acct" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{l.primaryAcct}</span>,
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
        description="Add, edit and delete bank evidence sets. The primary account block and the additional-accounts table carry the FRD §4.1 fields; the cheque table names its bank account per row; statements carry their from / to period; ITRs carry their assessment year; financials carry the document type, the not-required remark and the version history; each group has its verification status."
      />
    </>
  );
}
