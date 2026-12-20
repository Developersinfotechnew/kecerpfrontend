'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { PageHead, Panel, DataTable, Button, Chip, Notice } from '@/components/ui';
import { toast } from '@/components/toast';
import { records } from '@/lib/services';
import type { RecordRow } from '@/lib/types';
import { useSession } from '@/app/session';

const STATUS_TONE: Record<string, 'ok' | 'info' | 'warn' | 'bad' | 'mute'> = {
  'Not started': 'mute',
  'In production': 'info',
  'Part received': 'info',
  'On track': 'ok',
  Delayed: 'bad',
  Delivered: 'ok',
  Closed: 'mute',
};

export default function RaisePoPage() {
  const { can } = useSession();
  const mayCreate = can('procurement:create');

  const [pos, setPos] = useState<RecordRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await records.list('purchase_orders', { limit: 500 });
      setPos(r.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load purchase orders');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onCreateFromAwards = useCallback(async () => {
    setCreating(true);
    try {
      // Load RFQs and their awards to find unlinked ones
      const [rfqList, awardList] = await Promise.all([
        records.list('rfq_registers', { limit: 500 }),
        records.list('award_lines', { limit: 500 }),
      ]);

      const rfqs = rfqList.items;
      const awards = awardList.items;

      // Find awards that don't have a PO yet
      const missing = awards.filter((a) => !String(a.data.poRef ?? '').trim());

      if (missing.length === 0) {
        toast('Every awarded item already has a PO reference.', 'warn');
        return;
      }

      let created = 0;
      for (const award of missing) {
        const rate = Number(award.data.awardedRate ?? 0);
        const qty = Number(award.data.qty ?? 0);
        const vendor = String(award.data.vendor ?? '').trim();
        const item = String(award.data.item ?? '').trim() || String(award.data.boqRef ?? '');
        if (!vendor || !(rate > 0) || !item) continue;

        try {
          const po = await records.create('purchase_orders', {
            data: {
              vendor,
              item,
              serviceLine: 'EPC',
              discipline: 'Process',
              value: Math.round((rate * qty) / 100_000 * 100) / 100,
              prRef: String(award.data.prRef ?? ''),
              rfqRef: String(award.data.rfqRef ?? ''),
              awardRef: award.ref,
              status: 'Not started',
            },
          });
          // Link the award back to the new PO
          await records.update('comparative_awards', award.id, { data: { poRef: po.ref } });
          created++;
        } catch {
          // skip individual failures
        }
      }

      await load();
      toast(`Created ${created} PO(s) from ${missing.length} awarded item(s).`, 'ok', 8000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not create POs', 'warn');
    } finally {
      setCreating(false);
    }
  }, [load]);

  const onCreateManual = useCallback(async () => {
    const vendor = prompt('Vendor:');
    if (!vendor?.trim()) return;
    const item = prompt('Item / description:');
    if (!item?.trim()) return;
    const valStr = prompt('PO value (₹L):');
    const value = valStr ? Number(valStr) : 0;

    try {
      const po = await records.create('purchase_orders', {
        data: {
          vendor: vendor.trim(),
          item: item.trim(),
          serviceLine: 'EPC',
          discipline: 'Process',
          value,
          status: 'Not started',
        },
      });
      await load();
      toast(`PO ${po.ref} created.`, 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not create PO', 'warn');
    }
  }, [load]);

  const onDelete = useCallback(async (r: RecordRow) => {
    if (!window.confirm(`Delete PO ${r.ref}? This cannot be undone.`)) return;
    try {
      await records.remove('purchase_orders', r.id);
      await load();
      toast('PO deleted.', 'ok');
    } catch {
      toast('Could not delete.', 'warn');
    }
  }, [load]);

  const onStatus = useCallback(async (r: RecordRow, status: string) => {
    try {
      await records.update('purchase_orders', r.id, { data: { status } });
      await load();
    } catch {
      toast('Could not update status.', 'warn');
    }
  }, [load]);

  const rows = useMemo(() => {
    if (pos.length === 0) return [[]];
    return pos.map((p) => {
      const s = String(p.data.status ?? 'Not started');
      return [
        <span key="ref" className="text-[12px]" style={{ color: 'var(--muted)' }}>{p.ref}</span>,
        String(p.data.item ?? ''),
        String(p.data.vendor ?? ''),
        String(p.data.serviceLine ?? ''),
        String(p.data.discipline ?? ''),
        <span key="val">₹{Number(p.data.value ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}</span>,
        String(p.data.prRef ?? '') || '—',
        String(p.data.awardRef ?? '') || '—',
        <Chip key="status" tone={STATUS_TONE[s] ?? 'mute'}>{s}</Chip>,
        <span key="actions" className="flex items-center gap-2">
          <select
            value={s}
            onChange={(e) => onStatus(p, e.target.value)}
            className="rounded px-1.5 py-1 text-[12px]"
            style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
          >
            {Object.keys(STATUS_TONE).map((w) => (
              <option key={w} value={w}>{w}</option>
            ))}
          </select>
          <Button variant="small" onClick={() => onDelete(p)}>Delete</Button>
        </span>,
      ];
    });
  }, [pos, onStatus, onDelete]);

  return (
    <>
      <PageHead
        title="Purchase orders"
        description="Orders raised from approved RFQ awards. Each awarded line can generate a PO."
      />

      {error ? <Notice>{error}</Notice> : null}
      {loading ? (
        <div className="py-6 text-center text-[13px]" style={{ color: 'var(--muted)' }}>Loading…</div>
      ) : (
        <Panel
          title="Purchase orders"
          sub={`${pos.length} raised`}
          bodyless
          actions={
            <div className="flex flex-wrap gap-2">
              {mayCreate ? (
                <>
                  <Button variant="primary" onClick={onCreateFromAwards} disabled={creating}>
                    {creating ? 'Creating…' : 'Create POs from awards'}
                  </Button>
                  <Button onClick={onCreateManual}>Create PO manually</Button>
                </>
              ) : null}
            </div>
          }
        >
          <DataTable
            columns={[
              { key: 'ref', label: 'PO' },
              { key: 'item', label: 'Item' },
              { key: 'vendor', label: 'Vendor' },
              { key: 'line', label: 'Service line' },
              { key: 'disc', label: 'Discipline' },
              { key: 'val', label: 'Value (₹L)', align: 'right' },
              { key: 'pr', label: 'PR ref' },
              { key: 'aw', label: 'Award ref' },
              { key: 'status', label: 'Status' },
              { key: 'a', label: '' },
            ]}
            rows={rows}
            empty="No purchase orders yet."
          />
        </Panel>
      )}
    </>
  );
}
