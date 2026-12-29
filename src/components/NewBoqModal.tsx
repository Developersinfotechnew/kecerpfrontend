'use client';

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { Button, Notice } from '@/components/ui';
import { projects, records, uploads } from '@/lib/services';
import type { ProjectOption } from '@/lib/services';
import type { FileValue, RecordRow, RecordType } from '@/lib/types';

/** BOQ register key — the rows this dialog creates. */
const BOQ_KEY = 'boq_register';
/** The site-report register the DSR pickers read. */
const DSR_KEY = 'dsr_entries';
/** The project planner register the WBS/Reference pickers read. */
const WBS_KEY = 'wbs_register';

/* In-page pickers: a native <select> is drawn by the operating system — its
   menu ignores the page's CSS, opens over whatever is beneath it (and off
   the dialog's bounds), and cannot be restyled. Picker is a button plus an
   in-page option list, so the whole control stays inside the dialog. */
const inputStyle: CSSProperties = {
  width: '100%',
  border: '1px solid var(--line)',
  background: '#fff',
  color: 'var(--ink)',
  borderRadius: 6,
  padding: '8px 10px',
  fontSize: 13,
};

function Picker({
  value,
  onChange,
  options,
  placeholder,
  disabled = false,
}: {
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  placeholder: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // Close when a mousedown lands outside this picker.
  useEffect(() => {
    function onDown(e: MouseEvent): void {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const selected = options.find((o) => o.value === value);
  return (
    /* minWidth:0: without it the button's longest option's text is this
       element's min-content width, and the surrounding 2-column grid rows
       stretch past the card, forcing the dialog body to scroll sideways. */
    <div ref={rootRef} style={{ position: 'relative', minWidth: 0 }}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        style={{
          ...inputStyle,
          display: 'flex',
          width: '100%',
          justifyContent: 'space-between',
          gap: 8,
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.55 : 1,
          textAlign: 'left',
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: selected ? 'var(--ink)' : 'var(--muted)' }}>
          {selected ? selected.label : placeholder}
        </span>
        <span style={{ flex: 'none', color: 'var(--muted)' }}>▾</span>
      </button>
      {open ? (
        <div
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            left: 0,
            right: 0,
            zIndex: 40,
            background: '#fff',
            border: '1px solid var(--line)',
            borderRadius: 6,
            maxHeight: 240,
            // overflow-x hidden: a long option text must wrap, never add a
            // horizontal scrollbar inside the list.
            overflow: 'hidden auto',
            boxShadow: '0 10px 24px rgba(0,0,0,0.16)',
            padding: 4,
          }}
        >
          {options.length === 0 ? (
            <div style={{ padding: '8px 10px', fontSize: 13, color: 'var(--muted)' }}>{placeholder}</div>
          ) : (
            options.map((o) => (
              <button
                key={o.value}
                type="button"
                onClick={() => { onChange(o.value); setOpen(false); }}
                style={{
                  display: 'block',
                  width: '100%',
                  padding: '7px 10px',
                  fontSize: 13,
                  textAlign: 'left',
                  borderRadius: 4,
                  cursor: 'pointer',
                  background: o.value === value ? 'var(--accent-soft)' : 'transparent',
                  color: o.value === value ? 'var(--accent)' : 'var(--ink)',
                  fontWeight: o.value === value ? 600 : 400,
                }}
              >
                {o.label}
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

interface BoqItemRow {
  description: string;
  trade: string;
  unit: string;
  quantity: string;
  rate: string;
  revision: string;
  wbsRef: string;
  dsrRef: string;
}

const EMPTY_ITEM: BoqItemRow = {
  description: '',
  trade: '',
  unit: '',
  quantity: '',
  rate: '',
  revision: 'Rev-A',
  wbsRef: '',
  dsrRef: '',
};

/**
 * "One BOQ, many items": a single document (boqNo) with a list of item
 * lines. The register stays one row per item — indents, POs and the
 * approval chain all point at item refs — so a document is the shared
 * boqNo its rows carry. The dialog types the header once, adds as many
 * lines as the document needs, and creates them in one bulk round-trip
 * so the whole BOQ lands together.
 *
 * Each item card carries the full per-line field set — description,
 * trade, unit, qty, rate, revision, WBS reference, its own DSR site day,
 * and an attachment — so a document never needs to be opened line by
 * line afterwards just to fill a field.
 *
 * Layout: narrow and tall. The dialog is 560px wide and every item is a
 * labelled card that stacks its fields, so a document with many lines
 * scrolls downward instead of the form stretching across the screen.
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
  const [wbsOptions, setWbsOptions] = useState<string[]>([]);
  const [boqNo, setBoqNo] = useState('');
  const [items, setItems] = useState<BoqItemRow[]>([EMPTY_ITEM]);
  const [itemFiles, setItemFiles] = useState<(File | null)[]>([null]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    void projects.list().then(setProjectList).catch(() => setProjectList([]));
  }, []);

  // DSR options and WBS reference options both follow the picked project;
  // switching project resets the lists so a value from another project can
  // never leak into a line.
  useEffect(() => {
    if (!projectId) { setDsrRows([]); setWbsOptions([]); return; }
    let cancelled = false;
    void records.list(DSR_KEY, { projectId, limit: 500 })
      .then((p) => { if (!cancelled) setDsrRows(p.items); })
      .catch(() => { if (!cancelled) setDsrRows([]); });
    void (async () => {
      try {
        // Same title rule as RecordForm's optionsFrom: the source type's
        // titleField, falling back to the row ref.
        const [t, p] = await Promise.all([
          records.type(WBS_KEY),
          records.list(WBS_KEY, { projectId, limit: 500 }),
        ]);
        if (cancelled) return;
        const seen = new Set<string>();
        const opts = p.items
          .map((r) => String(r.data[t.titleField] ?? r.ref).trim())
          .filter((x) => x !== '' && (seen.has(x) ? false : (seen.add(x), true)));
        setWbsOptions(opts);
      } catch {
        if (!cancelled) setWbsOptions([]);
      }
    })();
    return () => { cancelled = true; };
  }, [projectId]);

  const labelStyle = { fontSize: 12, color: 'var(--muted)', fontWeight: 500 } as const;

  const setItem = (i: number, key: keyof BoqItemRow, value: string): void => {
    setItems((prev) => prev.map((row, j) => (j === i ? { ...row, [key]: value } : row)));
  };

  const setItemFile = (i: number, file: File | null): void => {
    setItemFiles((prev) => prev.map((f, j) => (j === i ? file : f)));
  };

  async function save(): Promise<void> {
    if (busy) return;
    setError('');
    const filled = items.map((r, i) => ({ r, i })).filter(({ r }) => r.description.trim() !== '');
    if (!projectId) { setError('Pick the project this BOQ belongs to.'); return; }
    if (boqNo.trim() === '') { setError('Enter the BOQ number — it is what groups these items into one document.'); return; }
    if (filled.length === 0) { setError('Add at least one item with a description.'); return; }
    for (let i = 0; i < filled.length; i += 1) {
      const r = filled[i].r;
      if (r.unit === '') { setError(`Item ${i + 1} ("${r.description.slice(0, 30)}") needs a unit.`); return; }
    }

    setBusy(true);
    try {
      // Attachments upload first (the row's document field holds the
      // descriptor, not the bytes — the same shape RecordForm writes).
      const docs: Record<number, FileValue | null> = {};
      for (const { i } of filled) {
        const file = itemFiles[i];
        docs[i] = file ? await uploads.upload(file, `${type.permissionModule}:create`) : null;
      }

      const rows: Record<string, unknown>[] = filled.map(({ r, i }) => {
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
        if (r.revision.trim() !== '') row.revision = r.revision.trim();
        if (r.wbsRef) row.wbsRef = r.wbsRef;
        if (r.dsrRef) row.dsrRef = r.dsrRef;
        if (docs[i]) row.document = docs[i];
        // status is required on the register, and validateData rejects a
        // missing required key BEFORE the default can fill it. The
        // single-item form pre-fills every default into its payload, so it
        // never hit this; the bulk rows must carry the entry word too.
        row.status = 'Pending approval';
        return row;
      });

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

  const field = (label: string, control: ReactNode, required = false): ReactNode => (
    /* minWidth:0 lets a grid/flex cell shrink below the label's natural
       width, so the two-column rows stay inside the 560px card instead of
       pushing the card (and its left column) off-screen. */
    <label style={{ display: 'grid', gap: 5, minWidth: 0 }}>
      <span style={{ ...labelStyle, overflowWrap: 'break-word' }}>{label}{required ? ' *' : ''}</span>
      {control}
    </label>
  );

  // Render the overlay to document.body so no transformed/scrolling ancestor
  // in the app shell can steal the fixed positioning. The overlay is a fixed,
  // centred, NON-scrolling box exactly the size of the viewport; the dialog
  // inside is capped to the viewport height and its BODY scrolls, so the
  // header and footer stay reachable and nothing ever clips off-screen.
  if (typeof document === 'undefined') return null;

  return createPortal(
    <div style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      <div style={{ position: 'absolute', inset: 0, background: 'rgba(15, 23, 32, 0.45)' }} onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        style={{
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          // minWidth:0: as a flex child the dialog would otherwise refuse to
          // shrink below its content's natural width.
          minWidth: 0,
          width: 'min(640px, 100%)',
          // Cap the height to the viewport (overlay has 24px top/bottom padding)
          // so the dialog always fits on screen; its body scrolls instead.
          maxHeight: 'calc(100vh - 48px)',
          background: 'var(--panel)',
          border: '1px solid var(--line)',
          borderRadius: 12,
          boxShadow: '0 18px 48px rgba(0,0,0,0.25)',
        }}
      >
        {/* Header. min-width:0 on the text block: without it the flex row
            keeps the subtitle's full natural width, which stretches the
            whole dialog past 560px. */}
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, padding: '16px 20px', borderBottom: '1px solid var(--line)' }}>
          <div style={{ flex: '1 1 auto', minWidth: 0, overflowWrap: 'break-word' }}>
            <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--ink)' }}>New BOQ</div>
            <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>One document, many items — every item below saves under the same BOQ number.</div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" style={{ background: 'none', border: 'none', fontSize: 18, lineHeight: 1, cursor: 'pointer', color: 'var(--muted)', padding: 2 }}>×</button>
        </div>

        {/* The scrolling body: the header and footer stay pinned, only this
            region scrolls when the items outgrow the viewport. */}
        <div style={{ padding: '18px 20px', display: 'grid', gap: 18, flex: 1, overflowY: 'auto', minHeight: 0 }}>
          {error ? <Notice>{error}</Notice> : null}

          {/* Document header: project / number. */}
          <div style={{ display: 'grid', gap: 14 }}>
            {field('Project', (
              <Picker
                value={projectId}
                onChange={setProjectId}
                options={projectList.map((p) => ({ value: p.id, label: p.name }))}
                placeholder={projectList.length ? 'Select a project…' : 'No projects available'}
              />
            ), true)}
            {field('BOQ number', (
              <input value={boqNo} onChange={(e) => setBoqNo(e.target.value)} placeholder="e.g. BOQ-2026-014" style={inputStyle} />
            ), true)}
          </div>

          {/* The items: one labelled card per product/material, carrying the
              full per-line field set. */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>Items ({items.length})</span>
              <Button
                variant="primary"
                onClick={() => {
                  setItems((prev) => [...prev, EMPTY_ITEM]);
                  setItemFiles((prev) => [...prev, null]);
                }}
              >
                + Add item
              </Button>
            </div>

            <div style={{ display: 'grid', gap: 12 }}>
              {items.map((row, i) => (
                <div key={i} style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 14, display: 'grid', gap: 12, background: 'var(--panel-2, #f9faf8)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--muted)', letterSpacing: 0.3 }}>Item {i + 1}</span>
                    {items.length > 1 ? (
                      <button
                        type="button"
                        onClick={() => {
                          setItems((prev) => prev.filter((_, j) => j !== i));
                          setItemFiles((prev) => prev.filter((_, j) => j !== i));
                        }}
                        aria-label={`Remove item ${i + 1}`}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 15, lineHeight: 1, padding: 2 }}
                      >
                        ×
                      </button>
                    ) : null}
                  </div>

                  {field('Description', (
                    <input
                      value={row.description}
                      onChange={(e) => setItem(i, 'description', e.target.value)}
                      placeholder="What is this item?"
                      style={inputStyle}
                    />
                  ), true)}

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    {field('Trade / discipline', (
                      <Picker
                        value={row.trade}
                        onChange={(v) => setItem(i, 'trade', v)}
                        options={[...tradeOptions.map((o) => ({ value: o, label: o })), { value: '', label: '—' }]}
                        placeholder="—"
                      />
                    ))}
                    {field('Unit', (
                      <Picker
                        value={row.unit}
                        onChange={(v) => setItem(i, 'unit', v)}
                        options={[...unitOptions.map((o) => ({ value: o, label: o })), { value: '', label: '—' }]}
                        placeholder="—"
                      />
                    ), true)}
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    {field('BOQ qty', (
                      <input
                        value={row.quantity}
                        onChange={(e) => setItem(i, 'quantity', e.target.value)}
                        inputMode="decimal"
                        placeholder="0"
                        style={{ ...inputStyle, textAlign: 'right' }}
                      />
                    ))}
                    {field('Rate (₹) — optional', (
                      <input
                        value={row.rate}
                        onChange={(e) => setItem(i, 'rate', e.target.value)}
                        inputMode="decimal"
                        placeholder="—"
                        style={{ ...inputStyle, textAlign: 'right' }}
                      />
                    ))}
                  </div>

                  {field('Reference (task / activity / WBS code)', (
                    <Picker
                      value={row.wbsRef}
                      onChange={(v) => setItem(i, 'wbsRef', v)}
                      options={[...wbsOptions.map((o) => ({ value: o, label: o })), { value: '', label: '—' }]}
                      placeholder="—"
                    />
                  ))}

                  <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 12 }}>
                    {field('DSR (site day this item is for)', (
                      <Picker
                        value={row.dsrRef}
                        onChange={(v) => setItem(i, 'dsrRef', v)}
                        disabled={!projectId}
                        options={dsrRows.map((r) => ({ value: r.ref, label: dsrLabel(r) }))}
                        placeholder={dsrRows.length === 0 ? (projectId ? 'No DSRs for this project yet' : 'Pick a project first') : '—'}
                      />
                    ))}
                    {field('Revision', (
                      <input
                        value={row.revision}
                        onChange={(e) => setItem(i, 'revision', e.target.value)}
                        placeholder="Rev-A"
                        style={inputStyle}
                      />
                    ))}
                  </div>

                  {field('Attachment (Excel / PDF / Word / image)', (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <label style={{ display: 'inline-flex', cursor: 'pointer' }}>
                        <span style={{ fontSize: 12.5, color: 'var(--accent)', border: '1px solid var(--line)', borderRadius: 6, padding: '6px 10px', background: '#fff' }}>
                          {itemFiles[i] ? 'Replace file' : 'Choose a file'}
                        </span>
                        <input
                          type="file"
                          className="sr-only"
                          tabIndex={-1}
                          aria-hidden="true"
                          onChange={(e) => { setItemFile(i, e.target.files?.[0] ?? null); e.target.value = ''; }}
                        />
                      </label>
                      {itemFiles[i] ? (
                        <span style={{ fontSize: 12, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 180 }}>
                          {itemFiles[i]?.name}
                        </span>
                      ) : null}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>

        </div>

        {/* Footer — pinned to the dialog's bottom edge, outside the scrolling
            body, so Cancel/Save stay reachable no matter how many items. */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, padding: '12px 20px', borderTop: '1px solid var(--line)' }}>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : `Save ${items.filter((r) => r.description.trim()).length} item(s)`}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
