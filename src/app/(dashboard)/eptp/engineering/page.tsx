'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

import { Button, Chip, DataTable, Notice, PageHead, Panel } from '@/components/ui';
import { useProjectData } from '@/lib/project-data';
import { records } from '@/lib/services';
import type { RecordRow } from '@/lib/types';

const CODE = ({ children }: { children: React.ReactNode }) => (
  <span className="num text-[12px]" style={{ color: 'var(--muted)' }}>{children}</span>
);

// Status → chip tone for the registers' stored status values.
const statusTone = (s: string): 'ok' | 'warn' | 'bad' | 'mute' =>
  s === 'Approved' || s === 'Issued' ? 'ok' : s === 'Rejected' ? 'bad' : s === 'In progress' ? 'mute' : 'warn';

/** Technology and engineering — both registers read live from the project. */
export default function EptpEngineeringPage() {
  const router = useRouter();
  const { current: p } = useProjectData();

  const [ttRows, setTtRows] = useState<RecordRow[]>([]);
  const [mdrRows, setMdrRows] = useState<RecordRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const pid = p?.id;
      const [tt, mdr] = await Promise.all([
        records.list('technology_transfer', { projectId: pid, limit: 200 }),
        records.list('engineering_deliverables', { projectId: pid, limit: 200 }),
      ]);
      setTtRows(tt.items);
      setMdrRows(mdr.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the registers');
    } finally {
      setLoading(false);
    }
  }, [p?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const ttTable = ttRows.length === 0
    ? [['No technology transfer items yet', 'Add items to the Technology transfer register and they build here', '', '']]
    : ttRows.map((r) => [
        String(r.data.item ?? ''),
        String(r.data.owner ?? ''),
        <Chip key="s" tone={statusTone(String(r.data.status ?? ''))}>{String(r.data.status ?? '')}</Chip>,
        String(r.data.evidence ?? ''),
      ]);

  const mdrTable = mdrRows.length === 0
    ? [['No deliverables yet', 'Issue documents under the Engineering deliverables register', '', '', '', '']]
    : mdrRows.map((r) => [
        <CODE key="c">{String(r.data.documentNo ?? r.ref ?? '')}</CODE>,
        String(r.data.documentTitle ?? ''),
        String(r.data.discipline ?? '').trim(),
        String(r.data.rev0Date ?? r.data.revADate ?? r.data.revPDate ?? '—'),
        <Chip key="s" tone={statusTone(String(r.data.status ?? ''))}>{String(r.data.status ?? '')}</Chip>,
        String(r.data.owner ?? ''),
      ]);

  return (
    <>
      <PageHead
        title="Technology & engineering"
        description="Technology transfer package, design basis and the Master Document Register (MDR/DCI) for every engineering deliverable."
        actions={
          <>
            <Button onClick={() => void load()}>Refresh</Button>
            <Button variant="primary" onClick={() => router.push('/registers/engineering_deliverables?new=1')}>
              Issue deliverable
            </Button>
          </>
        }
      />

      {error ? <Notice>{error}</Notice> : null}

      <Panel
        title="Technology transfer register"
        sub={loading ? 'Loading' : `${ttRows.length} item${ttRows.length === 1 ? '' : 's'}`}
        bodyless
      >
        <DataTable
          columns={[
            { key: 'i', label: 'Item' },
            { key: 'o', label: 'Owner' },
            { key: 's', label: 'Status' },
            { key: 'e', label: 'Evidence' },
          ]}
          rows={ttTable}
        />
      </Panel>

      <Panel
        title="Engineering deliverable register (MDR)"
        sub={`Draft → Review → Approved → Issued for RFQ/EPC · ${loading ? 'Loading' : `${mdrRows.length} document${mdrRows.length === 1 ? '' : 's'}`}`}
        bodyless
      >
        <DataTable
          columns={[
            { key: 'no', label: 'Doc no.' },
            { key: 't', label: 'Title' },
            { key: 'd', label: 'Discipline' },
            { key: 'rev', label: 'Rev date' },
            { key: 's', label: 'Status' },
            { key: 'o', label: 'Owner' },
          ]}
          rows={mdrTable}
        />
      </Panel>
    </>
  );
}
