'use client';

import { useEffect, useMemo, useState } from 'react';

import { Button, Notice } from '@/components/ui';
import { projects, records } from '@/lib/services';
import type { ProjectOption } from '@/lib/services';
import type { RecordRow, RecordType } from '@/lib/types';

/** BOQ register key — the rows this dialog creates. */
const BOQ_KEY = 'boq_register';
/** The site-report register the new DSR picker reads. */
const DSR_KEY = 'dsr_entries';

interface BoqItemRow {
  description: string;
  trade: string;
  unit: string;
  quantity: string;
  rate: string;
}

const EMPTY_ITEM: BoqItemRow = { description: '', trade: '', unit: '', quantity: '', rate: '' };

/**
 * "One BOQ, many items": a single document (boqNo + DSR) with a table of
 * item lines. The register stays one row per item — indents, POs and the
 * approval chain all point at item refs — so a document is the shared
 * boqNo its rows carry. The dialog types the header once, adds as many
 * lines as the document needs, and creates them in one bulk round-trip
 * so the whole BOQ lands together.
 */
export function NewBoqModal({ type, onCreated, onClose }: {
  type: RecordType;
  /** Runs after a successful save so the desk reloads its rows. */
  onCreated: () => void;
  onClose: () => void;
}) {
  const tradeOptions = useMemo(() => type.fields.find((f) => f.key === 'trade')?.options ?? [], [type]);
  const unitOptions = useMemo(() => type.fields.find((f) => f.key === 'unit')?.options ?? [], [type]);

  const [projectList, setProjectList] = useState<ProjectOption[]>([]);
  const [projectId, setProjectId] = useState('');
  const [dsrRows, setDsrRows] = useState<RecordRow[]>([]);
  const [dsrRef, setDsrRef] = useState('');
  const [boqNo, setBoqNo] = useState('');
  const [items, setItems] = useState<BoqItemRow[]>([EMPTY_ITEM]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    void projects.list().then(setProjectList).catch(() => setProjectList([]));
  }, []);

  // The DSR options follow the picked project; switching project drops the
  // pick — a DSR from another project would point the document at the wrong
  // site day.
  useEffect(() => {
    setDsrRef('');
    if (!projectId) { setDsrRows([]); return; }
    let cancelled = false;
    void records.list(DSR_KEY, { projectId, limit: 500 })
      .then((p) => { if (!cancelled) setDsrRows(p.items); })
      .catch(() => { if (!cancelled) setDsrRows([]); });
    return () => { cancelled = true; };
  }, [projectId]);

  const inputStyle = { border: '1px solid var(--line)', background: 'var(--panel-2, #f9faf8)', color: 'var(--ink)' } as const;
  const labelStyle = { fontSize: 12, color: 'var(--muted)' } as const;

  const setItem = (i: number, key: keyof BoqItemRow, value: string): void => {
    setItems((prev) => prev.map((row, j) => (j === i ? { ...row, [key]: value } : row)));
  };

  async function save(): Promise<void> {
    if (busy) return;
    setError('');
    const filled = items.filter((r) => r.description.trim() !== '');
    if (!projectId) { setError('Pick the project this BOQ belongs to.'); return; }
    if (boqNo.trim() === '') { setError('Enter the BOQ number — it is what groups these items into one document.'); return; }
    if (filled.length === 0) { setError('Add at least one item with a description.'); return; }
    for (let i = 0; i < filled.length; i += 1) {
      const r = filled[i];
      if (r.unit === '') { setError(`Item ${i + 1} ("${r.description.slice(0, 30)}") needs a unit.`); return; }
    }

    // Flat field maps — the bulk route wraps them into row data. boqNo and
    // the DSR pick ride on every line, which is the link that says "these
    // items belong to this BOQ, for this site day".
    const rows: Record<string, unknown>[] = filled.map((r) => {
      const row: Record<string, unknown> = {
        boqNo: boqNo.trim(),
        description: r.description.trim(),
        trade: r.trade,
        unit: r.unit,
      };
      const qty = Number(r.quantity);
      if (r.quantity.trim() !== '' && Number.isFinite(qty)) row.quantity = qty;
      const rate = Number(r.rate);
      if (r.rate.trim() !== '' && Number.isFinite(rate)) row.rate = rate;
      if (dsrRef) row.dsrRef = dsrRef;
      return row;
    });

    setBusy(true);
    try {
      await records.createBulk(BOQ_KEY, { projectId, rows });
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The BOQ could not be created');
      setBusy(false);
    }
  }

  const dsrLabel = (r: RecordRow): string => {
    const date = String(r.data.date ?? '').slice(0, 10);
    return date ? `${r.ref} · ${date}` : r.ref;
  };

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ position: 'absolute', inset: 0, background: 'rgba(15, 23, 32, 0.45)' }} onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        style={{
          position: 'relative',
          width: 'min(880px, 94vw)',
          maxHeight: '88vh',
          overflowY: 'auto',
          background: 'var(--panel)',
          border: '1px solid var(--line)',
          borderRadius: 10,
          boxShadow: '0 18px 48px rgba(0,0,0,0.25)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', padding: '14px 18px', borderBottom: '1px solid var(--line)' }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--ink)' }}>New BOQ</div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>One document, many items — every line below saves under the same BOQ number.</div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--muted)' }}>×</button>
        </div>

        <div style={{ padding: 18, display: 'grid', gap: 14 }}>
          {error ? <Notice>{error}</Notice> : null}

          {/* Header: the document half. */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
            <label style={{ display: 'grid', gap: 4 }}>
              <span style={labelStyle}>Project *</span>
              <select value={projectId} onChange={(e) => setProjectId(e.target.value)} style={inputStyle}>
                <option value="">{projectList.length ? 'Select a project…' : 'No projects available'}</option>
                {projectList.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </label>
            <label style={{ display: 'grid', gap: 4 }}>
              <span style={labelStyle}>BOQ number *</span>
              <input value={boqNo} onChange={(e) => setBoqNo(e.target.value)} placeholder="e.g. BOQ-2026-014" style={inputStyle} />
            </label>
            <label style={{ display: 'grid', gap: 4 }}>
              <span style={labelStyle}>DSR (site day this BOQ is for)</span>
              <select value={dsrRef} onChange={(e) => setDsrRef(e.target.value)} style={inputStyle} disabled={!projectId}>
                <option value="">
                  {dsrRows.length === 0
                    ? (projectId ? 'No DSRs for this project yet' : 'Pick a project first')
                    : 'Link to a DSR…'}
                </option>
                {dsrRows.map((r) => (
                  <option key={r.ref} value={r.ref}>{dsrLabel(r)}</option>
                ))}
              </select>
            </label>
          </div>

          {/* The items: one line per product/material in the document. */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>Items ({items.length})</span>
              <Button variant="primary" onClick={() => setItems((prev) => [...prev, EMPTY_ITEM])}>+ Add item</Button>
            </div>

            <div style={{ border: '1px solid var(--line)', borderRadius: 8, overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: 'var(--panel-2)', color: 'var(--muted)', fontSize: 12 }}>
                    <th style={{ textAlign: 'left', padding: '8px 10px', minWidth: 220 }}>Description *</th>
                    <th style={{ textAlign: 'left', padding: '8px 10px', minWidth: 130 }}>Trade / discipline</th>
                    <th style={{ textAlign: 'left', padding: '8px 10px', minWidth: 90 }}>Unit *</th>
                    <th style={{ textAlign: 'right', padding: '8px 10px', minWidth: 80 }}>BOQ qty</th>
                    <th style={{ textAlign: 'right', padding: '8px 10px', minWidth: 90 }}>Rate (₹)</th>
                    <th style={{ width: 32 }} />
                  </tr>
                </thead>
                <tbody>
                  {items.map((row, i) => (
                    <tr key={i} style={{ borderTop: '1px solid var(--line)' }}>
                      <td style={{ padding: 6 }}>
                        <input
                          value={row.description}
                          onChange={(e) => setItem(i, 'description', e.target.value)}
                          placeholder="Item description"
                          style={{ ...inputStyle, width: '100%' }}
                        />
                      </td>
                      <td style={{ padding: 6 }}>
                        <select value={row.trade} onChange={(e) => setItem(i, 'trade', e.target.value)} style={{ ...inputStyle, width: '100%' }}>
                          <option value="">—</option>
                          {tradeOptions.map((o) => (<option key={o} value={o}>{o}</option>))}
                        </select>
                      </td>
                      <td style={{ padding: 6 }}>
                        <select value={row.unit} onChange={(e) => setItem(i, 'unit', e.target.value)} style={{ ...inputStyle, width: '100%' }}>
                          <option value="">—</option>
                          {unitOptions.map((o) => (<option key={o} value={o}>{o}</option>))}
                        </select>
                      </td>
                      <td style={{ padding: 6 }}>
                        <input
                          value={row.quantity}
                          onChange={(e) => setItem(i, 'quantity', e.target.value)}
                          inputMode="decimal"
                          placeholder="0"
                          style={{ ...inputStyle, width: 80, textAlign: 'right' }}
                        />
                      </td>
                      <td style={{ padding: 6 }}>
                        <input
                          value={row.rate}
                          onChange={(e) => setItem(i, 'rate', e.target.value)}
                          inputMode="decimal"
                          placeholder="optional"
                          style={{ ...inputStyle, width: 90, textAlign: 'right' }}
                        />
                      </td>
                      <td style={{ padding: 4, textAlign: 'center' }}>
                        <button
                          type="button"
                          onClick={() => setItems((prev) => prev.filter((_, j) => j !== i))}
                          disabled={items.length === 1}
                          aria-label={`Remove item ${i + 1}`}
                          style={{ background: 'none', border: 'none', cursor: items.length === 1 ? 'default' : 'pointer', color: 'var(--muted)', fontSize: 15 }}
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={busy} onClick={() => void save()}>
              {busy ? 'Saving…' : `Save ${items.filter((r) => r.description.trim()).length} item(s)`}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
