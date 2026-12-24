'use client';

import { useEffect, useMemo, useState } from 'react';

import { Register } from '@/components/Register';
import { Chip, KpiGrid, Notice, PageHead, Panel, DataTable } from '@/components/ui';
import { records } from '@/lib/services';
import type { RecordRow } from '@/lib/types';

/**
 * Client KYC — Onboarding (CR-31, client meeting 20-11-2026).
 *
 * Top: a dashboard strip derived live from the client_onboarding register —
 * no hardcoded rows. Bottom: the register itself, which owns the search, the
 * add/edit/delete buttons and the field form (file code, year, entity
 * category, the person table with per-person contacts / PAN / address proof
 * / photos, and the organization contacts). The file number reads
 * "KEC/FileCode/Year" from its two parts.
 */

function chipTone(ready: boolean): 'ok' | 'warn' {
  return ready ? 'ok' : 'warn';
}

export default function BackofficeOnboardingPage() {
  const [rows, setRows] = useState<RecordRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    records
      .list('client_onboarding', { limit: 200 })
      .then((page) => {
        if (!cancelled) setRows(page.items);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load onboarding register');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // One row per KYC file, with its file number and its person count.
  const tableRows = useMemo(
    () =>
      rows.map((r) => {
        const code = String(r.data.fileCode ?? '');
        // year is a bare 4-digit year now ("2025"); the file number carries it.
        // Legacy fiscal strings ("2025-26") read back as just their leading year.
        const year = String(r.data.year ?? '').slice(0, 4);
        const persons = Array.isArray(r.data.persons) ? (r.data.persons as unknown[]) : [];
        return {
          ref: r.ref,
          client: String(r.data.clientName ?? '—'),
          org: String(r.data.orgName ?? '—'),
          fileNumber: code ? `KEC/${code}/${year}` : '—',
          entity: String(r.data.entityCategory ?? '—'),
          // introducedBy is a multiSelect: an array of KEC employee names.
          // Legacy single strings read back as one-item arrays, so the same
          // normalisation covers both.
          introducedBy: (Array.isArray(r.data.introducedBy)
            ? r.data.introducedBy
            : r.data.introducedBy
              ? [String(r.data.introducedBy)]
              : [])
            .map((m) => String(m))
            .filter(Boolean)
            .join(', ') || '—',
          onboardingDate: String(r.data.onboardingDate ?? '—'),
          personCount: persons.length,
          hasPersons: persons.length > 0,
          createdProjectId: String(r.data.createdProjectId ?? ''),
        };
      }),
    [rows],
  );

  const entities = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rows) {
      const cat = String(r.data.entityCategory ?? 'Other') || 'Other';
      counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    return counts;
  }, [rows]);

  const totalPersons = useMemo(
    () => rows.reduce((n, r) => n + (Array.isArray(r.data.persons) ? r.data.persons.length : 0), 0),
    [rows],
  );

  const complete = rows.filter((r) => [r.data.fileCode, r.data.clientName, r.data.orgName].every((v) => v)).length;

  return (
    <>
      <PageHead
        title="Client KYC — Onboarding"
        description="KYC file header: unique file code, year of onboarding the client, the auto KEC/FileCode/Year file number, entity category, onboarding and introduction details, and the proprietor / partner / director list with personal contacts, PAN and address proofs."
      />

      {error ? <Notice>{error}</Notice> : null}

      {loading ? (
        <Panel title="Onboarding" sub="Loading">
          <p className="m-0 p-4 text-[12.5px]" style={{ color: 'var(--muted)' }}>Loading register…</p>
        </Panel>
      ) : (
        <KpiGrid
          cols={4}
          items={[
            { label: 'KYC files', value: String(rows.length), note: `${complete} with code, client and organization` },
            { label: 'Persons on file', value: String(totalPersons), note: 'Proprietors, partners and directors' },
            {
              label: 'Entity mix',
              value: rows.length ? String(entities.size) : '0',
              note: [...entities.entries()].map(([k, v]) => `${k} ${v}`).join(' · ') || 'None yet',
            },
            {
              label: 'Files missing code / names',
              value: String(rows.length - complete),
              tone: rows.length - complete > 0 ? 'warn' : 'good',
              note: 'File code, client name and organization name all set',
            },
          ]}
        />
      )}

      <div className="mt-[18px]" />

      {!loading ? (
        <Panel title="KYC files" sub={`${tableRows.length} file(s) · file number reads KEC/FileCode/Year`} bodyless>
          <DataTable
            columns={[
              { key: 'client', label: 'Client' },
              { key: 'org', label: 'Organization' },
              { key: 'file', label: 'File number' },
              { key: 'entity', label: 'Entity category' },
              { key: 'ib', label: 'KEC employee' },
              { key: 'od', label: 'Onboarding date' },
              { key: 'proj', label: 'Linked project' },
              { key: 'pc', label: 'Persons', align: 'right' },
            ]}
            rows={tableRows.map((t) => [
              t.client,
              t.org,
              <span key="f" className="num text-[12px]" style={{ color: 'var(--muted)' }}>{t.fileNumber}</span>,
              <span key="e">{t.entity}</span>,
              t.introducedBy,
              t.onboardingDate,
              t.createdProjectId
                ? <span key="p" className="text-[12px]" style={{ color: 'var(--accent)' }}>Project linked</span>
                : <span key="p" className="text-[12px]" style={{ color: 'var(--faint)' }}>—</span>,
              <Chip key="cnt" tone={chipTone(t.hasPersons)}>{t.personCount}</Chip>,
            ])}
            empty="No KYC files yet. Add the first one below."
          />
        </Panel>
      ) : null}

      <div className="mt-[18px]" />

      <Register
        typeKey="client_onboarding"
        title="Onboarding register"
        description="Add, edit and delete KYC files. The person table carries one row per proprietor / partner / director with their contact numbers, email IDs, PAN number, address proof, photo and their document status / verification words; the entity category covers the FRD list including Joint Venture, and 'Other' takes its specifics in the spec field; individual KYC document status and verification track separately from the uploads; remarks capture the non-submission reasons."
        excludeFields={['project']}
      />
    </>
  );
}
