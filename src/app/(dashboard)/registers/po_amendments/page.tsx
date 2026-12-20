'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { PageHead, Panel, DataTable, Button, Chip, Notice } from '@/components/ui';
import { toast } from '@/components/toast';
import { records } from '@/lib/services';
import type { RecordRow } from '@/lib/types';
import { useSession } from '@/app/session';

const AMEND_STATUS_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  Raised: 'warn',
  'Under approval': 'info',
  Returned: 'bad',
  Approved: 'ok',
  Rejected: 'bad',
};

export default function PoAmendmentsPage() {
  const { can } = useSession();
  const mayCreate = can('procurement:create');

  const [amendments, setAmendments] = useState<RecordRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await records.list('po_amendments', { limit: 500 });
      setAmendments(r.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load PO amendments');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onCreate = useCallback(async () => {
    const poRef = prompt('PO reference (e.g. PO-2026-001):');
    if (!poRef?.trim()) return;
    const amendment = prompt('Describe the amendment:');
    if (!amendment?.trim()) return;
    const valStr = prompt('Value change (₹L) — enter 0 if no change:');
    const valueChange = valStr ? Number(valStr) : 0;
    const approver = prompt('Original PO approver name/designation:');
    if (!approver?.trim()) return;

    setCreating(true);
    try {
      await records.create('po_amendments', {
        data: {
          poRef: poRef.trim(),
          amendment: amendment.trim(),
          valueChange,
          originalApprover: approver.trim(),
          status: 'Raised',
        },
      });
      await load();
      toast('PO amendment raised.', 'ok');
    } catch {
      toast('Could not raise amendment.', 'warn');
    } finally {
      setCreating(false);
    }
  }, [load]);

  const onDelete = useCallback(async (r: RecordRow) => {
    if (!window.confirm(`Delete amendment ${r.ref}? This cannot be undone.`)) return;
    try {
      await records.remove('po_amendments', r.id);
      await load();
      toast('Amendment deleted.', 'ok');
    } catch {
      toast('Could not delete.', 'warn');
    }
  }, [load]);

  const onStatus = useCallback(async (r: RecordRow, status: string) => {
    try {
      await records.update('po_amendments', r.id, { data: { status } });
      await load();
    } catch {
      toast('Could not update status.', 'warn');
    }
  }, [load]);

  const rows = useMemo(() => {
    if (amendments.length === 0) return [[]];
    return amendments.map((a) => {
      const s = String(a.data.status ?? 'Raised');
      return [
        <span key="ref" className="text-[12px]" style={{ color: 'var(--muted)' }}>{a.ref}</span>,
        <span key="po" className="font-medium">{String(a.data.poRef ?? '')}</span>,
        String(a.data.amendment ?? '').slice(0, 100),
        Number(a.data.valueChange ?? 0) !== 0 ? (
          <span key="vc" className={Number(a.data.valueChange ?? 0) > 0 ? 'text-red-600 font-medium' : 'text-green-700 font-medium'}>
            {Number(a.data.valueChange ?? 0) > 0 ? '+' : ''}{Number(a.data.valueChange ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}
          </span>
        ) : (
          <span key="vc" style={{ color: 'var(--muted)' }}>—</span>
        ),
        String(a.data.originalApprover ?? ''),
        <Chip key="status" tone={AMEND_STATUS_TONE[s] ?? 'mute'}>{s}</Chip>,
        <span key="actions" className="flex items-center gap-2">
          <select
            value={s}
            onChange={(e) => onStatus(a, e.target.value)}
            className="rounded px-1.5 py-1 text-[12px]"
            style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
          >
            {Object.keys(AMEND_STATUS_TONE).map((w) => (
              <option key={w} value={w}>{w}</option>
            ))}
          </select>
          <Button variant="small" onClick={() => onDelete(a)}>Delete</Button>
        </span>,
      ];
    });
  }, [amendments, onStatus, onDelete]);

  return (
    <>
      <PageHead
        title="PO amendments"
        description="Changes to placed POs: value, date or scope. Re-sanctioned by the original PO approver."
      />

      {error ? <Notice>{error}</Notice> : null}
      {loading ? (
        <div className="py-6 text-center text-[13px]" style={{ color: 'var(--muted)' }}>Loading…</div>
      ) : (
        <Panel
          title="PO amendments"
          sub={`${amendments.length} raised`}
          bodyless
          actions={mayCreate ? (
            <Button variant="primary" onClick={onCreate} disabled={creating}>
              {creating ? 'Saving…' : 'Raise amendment'}
            </Button>
          ) : null}
        >
          <DataTable
            columns={[
              { key: 'ref', label: 'Amend' },
              { key: 'po', label: 'PO reference' },
              { key: 'desc', label: 'Amendment' },
              { key: 'vc', label: 'Value change (₹L)', align: 'right' },
              { key: 'app', label: 'Original approver' },
              { key: 'status', label: 'Status' },
              { key: 'a', label: '' },
            ]}
            rows={rows}
            empty="No PO amendments yet."
          />
        </Panel>
      )}
    </>
  );
}
