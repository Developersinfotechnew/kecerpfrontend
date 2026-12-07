'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';

import { Register } from '@/components/Register';
import { Chip, KpiGrid, Notice, PageHead, Panel, DataTable } from '@/components/ui';
import { records } from '@/lib/services';
import type { RecordRow } from '@/lib/types';

/**
 * Client KYC — Organizational KYC (CR-31, client meeting 20-11-2026).
 *
 * Top: a document-coverage dashboard derived live from the client_org_kyc
 * register — each organization's GST, firm PAN, TAN, partnership deed,
 * LLP agreement, incorporation, AOA and MOA, with an attached/missing chip
 * per document and a coverage count. Bottom: the register itself, which owns
 * the add/edit/delete buttons and the full form (the Attached / Not attached
 * dropdowns, the reference numbers, the certificate dates and the document
 * uploads). Entity-specific documents are left blank (Not attached) when the
 * entity category does not carry them.
 */

interface DocSpec {
  key: string;
  label: string;
  verify: string;
}

// The eight organizational documents and their status field keys. The
// document set is the client's list from the meeting, fixed. FRD pass: each
// document's verification word lives on the sibling key below it.
const DOCS: DocSpec[] = [
  { key: 'gstStatus', label: 'GST', verify: 'gstVerify' },
  { key: 'firmPanStatus', label: 'Firm PAN', verify: 'firmPanVerify' },
  { key: 'tanStatus', label: 'TAN', verify: 'tanVerify' },
  { key: 'partnershipDeedStatus', label: 'Partnership deed', verify: 'partnershipDeedVerify' },
  { key: 'llpAgreementStatus', label: 'LLP agreement', verify: 'llpAgreementVerify' },
  { key: 'incorporationStatus', label: 'Incorporation', verify: 'incorporationVerify' },
  { key: 'aoaStatus', label: 'Articles of assoc.', verify: 'aoaVerify' },
  { key: 'moaStatus', label: 'Memorandum of assoc.', verify: 'moaVerify' },
];

export default function BackofficeOrgKycPage() {
  const [rows, setRows] = useState<RecordRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    records
      .list('client_org_kyc', { limit: 200 })
      .then((page) => {
        if (!cancelled) setRows(page.items);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load organizational KYC register');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Per organization: how many of the eight documents are attached. A
  // "Not applicable" word reads neutral — it is not missing and it does
  // not count as attached.
  const coverage = useMemo(
    () =>
      rows.map((r) => {
        const attached = DOCS.filter((d) => String(r.data[d.key] ?? '') === 'Attached').length;
        const na = DOCS.filter((d) => String(r.data[d.key] ?? '') === 'Not applicable').length;
        const verified = DOCS.filter((d) => String(r.data[d.verify] ?? '') === 'Verified').length;
        return {
          ref: r.ref,
          org: String(r.data.orgName ?? '—'),
          attached,
          na,
          verified,
          total: DOCS.length,
          gstNumber: String(r.data.gstNumber ?? ''),
          firmPan: String(r.data.firmPanNumber ?? ''),
          cin: String(r.data.cin ?? ''),
        };
      }),
    [rows],
  );

  // How many organizations have every applicable document attached, and
  // how many have none yet — the two ends of the coverage band.
  const completeCount = coverage.filter((c) => c.attached + c.na === c.total).length;
  const partialCount = coverage.filter((c) => c.attached + c.na > 0 && c.attached + c.na < c.total).length;
  const fullyVerified = coverage.filter((c) => c.verified === c.total).length;

  return (
    <>
      <PageHead
        title="Client KYC — Organizational KYC"
        description="The organization-level document set: GST, firm PAN, TAN, partnership deed, LLP agreement, certificate of incorporation with CIN / LLPIN, articles and memorandum of association. Each document carries an Attached / Not attached status, its reference number, the certificate date and the uploads."
      />

      {error ? <Notice>{error}</Notice> : null}

      {loading ? (
        <Panel title="Organizational KYC" sub="Loading">
          <p className="m-0 p-4 text-[12.5px]" style={{ color: 'var(--muted)' }}>Loading register…</p>
        </Panel>
      ) : (
        <KpiGrid
          cols={4}
          items={[
            { label: 'Organizations', value: String(coverage.length), note: 'In the organizational KYC register' },
            { label: 'Fully documented', value: String(completeCount), tone: 'good', note: 'Every applicable document attached' },
            { label: 'Partially documented', value: String(partialCount), tone: 'warn', note: 'Some documents attached' },
            { label: 'Fully verified', value: String(fullyVerified), tone: fullyVerified > 0 ? 'good' : undefined, note: 'All eight document groups Verified' },
          ]}
        />
      )}

      <div className="mt-[18px]" />

      {!loading ? (
        <Panel
          title="Document coverage"
          sub={`${coverage.length} organization(s) · ${DOCS.length} document types`}
          bodyless
        >
          {coverage.length === 0 ? (
            <p className="m-0 p-4 text-[12.5px]" style={{ color: 'var(--muted)' }}>
              No organizations yet. Add the first one in the register below.
            </p>
          ) : (
            <DataTable
              columns={[
                { key: 'org', label: 'Organization' },
                ...DOCS.map((d) => ({ key: d.key, label: d.label, align: 'right' as const })),
                { key: 'cov', label: 'Coverage', align: 'right' },
              ]}
              rows={coverage.map((c) => {
                const cells: ReactNode[] = [c.org];
                for (const d of DOCS) {
                  const word = String(rows.find((r) => r.ref === c.ref)?.data[d.key] ?? '');
                  const att = word === 'Attached';
                  const isNa = word === 'Not applicable';
                  cells.push(
                    <Chip key={d.key} tone={att ? 'ok' : isNa ? 'mute' : 'warn'}>
                      {att ? 'Attached' : isNa ? 'N/A' : word || '—'}
                    </Chip>,
                  );
                }
                cells.push(
                  <Chip key="cov" tone={c.attached + c.na === c.total ? 'ok' : c.attached + c.na > 0 ? 'warn' : 'mute'}>
                    {c.attached + c.na}/{c.total}
                  </Chip>,
                );
                return cells;
              })}
            />
          )}
        </Panel>
      ) : null}

      <div className="mt-[18px]" />

      <Register
        typeKey="client_org_kyc"
        title="Organizational KYC register"
        description="Add, edit and delete organization document sets. Each document group carries its status word (Attached / Not attached / Not applicable where the FRD names it), its reference number, the certificate date, the uploads and its independent verification status. Entity-specific documents (partnership deed, LLP agreement, incorporation, AOA, MOA) are marked Not applicable by the operator when the entity category does not carry them."
      />
    </>
  );
}
