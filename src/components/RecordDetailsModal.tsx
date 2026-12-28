'use client';

import { useState, type ReactNode } from 'react';
import type { ChipTone } from '@/components/ui';
import { Chip } from '@/components/ui';
import { Lightbox } from '@/components/Lightbox';
import type { FileValue, RecordField, RecordRow, RecordType } from '@/lib/types';

/**
 * The full record view for a register row, opened by the row's Details
 * button or by clicking the row itself.
 *
 * Every field in the register's catalogue is shown — empty ones carry a
 * muted placeholder, document fields say "No document uploaded" — so a
 * reader sees the complete record: which documents are attached and which
 * are still missing. Images open in the in-app lightbox; everything else
 * opens its signed download url in a new tab.
 */
export function RecordDetailsModal({
  type,
  row,
  onClose,
}: {
  type: RecordType;
  row: RecordRow;
  onClose: () => void;
}) {
  const fields = [...type.fields].sort((a, b) => a.sortOrder - b.sortOrder);
  const title = String(row.data[type.titleField] ?? '') || row.ref;

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center p-4"
      style={{ background: 'rgba(15, 23, 41, 0.45)' }}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="flex max-h-[92vh] w-full max-w-2xl flex-col rounded"
        style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}
      >
        <div
          className="flex items-center justify-between px-4 py-3"
          style={{ borderBottom: '1px solid var(--line-2)' }}
        >
          <div>
            <h3 className="m-0 text-[14px] font-semibold">
              {row.ref} · {title}
            </h3>
            <p className="mb-0 mt-0.5 text-[11.5px]" style={{ color: 'var(--muted)' }}>
              {type.label} · updated {new Date(row.updatedAt).toLocaleString('en-IN')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[18px] leading-none"
            style={{ color: 'var(--muted)' }}
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          <div className="grid gap-2 text-[12.5px]">
            {fields.map((f) => {
              const value = row.data[f.key];
              return (
                <div key={f.key} className="grid gap-0.5" style={{ gridTemplateColumns: '11rem 1fr' }}>
                  <span className="pt-0.5" style={{ color: 'var(--muted)' }}>
                    {f.label}
                  </span>
                  <span className="min-w-0 break-words">{renderFieldValue(f, value)}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function isEmptyValue(v: unknown): boolean {
  if (v === null || v === undefined || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') {
    const o = v as FileValue;
    // A file descriptor missing its url is dead weight, not content.
    if ('url' in o) return !o.url;
  }
  return false;
}

function Muted({ children }: { children: ReactNode }) {
  return <span style={{ color: 'var(--faint)' }}>{children}</span>;
}

/** Normalise a `file` / `files` value to the live document descriptors. */
function asDocs(value: unknown): FileValue[] {
  const list = Array.isArray(value) ? value : value == null ? [] : [value];
  return list.filter((d): d is FileValue => !!d && typeof d === 'object' && !!(d as FileValue).url);
}

function renderFieldValue(field: RecordField, value: unknown): ReactNode {
  switch (field.type) {
    case 'date': {
      if (isEmptyValue(value)) return <Muted>—</Muted>;
      const d = new Date(String(value));
      if (Number.isNaN(d.getTime())) return <span>{String(value)}</span>;
      return (
        <span className="num">
          {d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
        </span>
      );
    }
    case 'status': {
      if (isEmptyValue(value)) return <Muted>—</Muted>;
      return <Chip tone={statusTone(String(value))}>{String(value)}</Chip>;
    }
    // Several chosen words (multiSelect): an array of strings — join. A
    // legacy single string reads back as a one-item list, so the same
    // normalisation covers both.
    case 'multiSelect': {
      const list = (Array.isArray(value) ? value : value == null ? [] : [value]).map((m) => String(m).trim()).filter(Boolean);
      return list.length === 0 ? <Muted>—</Muted> : <span>{list.join(', ')}</span>;
    }
    case 'currency':
      return isEmptyValue(value) ? <Muted>—</Muted> : <span className="num">₹{Number(value).toLocaleString('en-IN')}</span>;
    case 'number':
      return isEmptyValue(value) ? <Muted>—</Muted> : <span className="num">{Number(value).toLocaleString('en-IN')}</span>;
    case 'percent':
      return isEmptyValue(value) ? <Muted>—</Muted> : <span className="num">{Number(value)}%</span>;
    case 'boolean':
      return <span>{value ? 'Yes' : 'No'}</span>;
    case 'file':
    case 'files':
      return <DocLinks docs={asDocs(value)} />;
    case 'table': {
      const rows: Array<Record<string, unknown>> = Array.isArray(value) ? value : [];
      return <TableBlock field={field} rows={rows} />;
    }
    default:
      return isEmptyValue(value) ? <Muted>—</Muted> : <span>{String(value)}</span>;
  }
}

function statusTone(value: string): ChipTone {
  const v = value.toLowerCase();
  if (/(not attached|missing|failed|rejected|reversed|returned|expired|overdue)/.test(v)) return 'bad';
  if (/(pending|not applicable|under approval|awaiting|open|in progress)/.test(v)) return 'warn';
  if (/(attached|verified|approved|active|passed|achieved|cleared|published|answered|valid|done|complete|closed)/.test(v)) return 'ok';
  return 'info';
}

/**
 * A batch of document descriptors. Each image is a thumbnail that opens the
 * in-app lightbox; every other document is a link to its signed download
 * url (opens in a new tab). Empty batches say "No document uploaded" so a
 * missing document is visible in the record, not silently absent.
 */
function DocLinks({ docs }: { docs: FileValue[] }) {
  const [lightbox, setLightbox] = useState<{ src: string; name: string } | null>(null);
  if (docs.length === 0) {
    return <Muted>No document uploaded</Muted>;
  }
  return (
    <>
      <span className="flex flex-wrap gap-1.5">
        {docs.map((doc, i) =>
          doc.mimetype?.startsWith('image/') ? (
            <button
              key={`${doc.url}-${i}`}
              type="button"
              onClick={() => setLightbox({ src: doc.url, name: doc.name })}
              title={`View ${doc.name}`}
              style={{ border: 'none', padding: 0, background: 'none', cursor: 'pointer', lineHeight: 0 }}
            >
              <img
                src={doc.url}
                alt={doc.name}
                width={44}
                height={44}
                style={{ objectFit: 'cover', borderRadius: 4, border: '1px solid var(--line)' }}
              />
            </button>
          ) : (
            <a
              key={`${doc.url}-${i}`}
              href={doc.url}
              target="_blank"
              rel="noreferrer"
              style={{ color: 'var(--accent)', textDecoration: 'underline' }}
            >
              {doc.name || 'Document'}
            </a>
          ),
        )}
      </span>
      {lightbox ? <Lightbox src={lightbox.src} name={lightbox.name} onClose={() => setLightbox(null)} /> : null}
    </>
  );
}

/**
 * A nested `table` field's rows (the client KYC persons list): one block per
 * row — the row label + its first non-empty cell as the heading, then every
 * spec's value, with document cells rendered as links and empty document
 * cells marked "No document uploaded".
 */
function TableBlock({ field, rows }: { field: RecordField; rows: Array<Record<string, unknown>> }) {
  const specs = field.tableColumnSpecs ?? [];
  const rowLabel = field.tableRowLabel ?? 'Row';
  if (rows.length === 0) {
    return <Muted>No {rowLabel.toLowerCase()}s added</Muted>;
  }
  return (
    <div className="flex flex-col gap-2">
      {rows.map((r, i) => {
        const heading =
          field.tableColumns?.find((k) => String(r[k] ?? '').trim() !== '') ?? specs[0]?.key;
        const headingValue = heading ? String(r[heading] ?? '').trim() : '';
        return (
          <div
            key={i}
            className="rounded p-2.5"
            style={{ background: 'var(--panel-2, #f9faf8)', border: '1px solid var(--line)' }}
          >
            <div className="mb-1 text-[12.5px] font-medium">
              {i + 1}. {headingValue ? `${headingValue} — ` : ''}
              {rowLabel.toLowerCase()} {i + 1}
            </div>
            <div className="grid gap-1 text-[12px]">
              {specs.map((s) => {
                const v = r[s.key];
                const docs = asDocs(v);
                return (
                  <div key={s.key} className="flex gap-2">
                    <span className="w-44 flex-none" style={{ color: 'var(--muted)' }}>
                      {s.label ?? s.key}
                    </span>
                    <span className="min-w-0 break-words">
                      {s.type === 'files' ? (
                        <DocLinks docs={docs} />
                      ) : s.type === 'subtasks' ? (
                        (() => {
                          // New rows: the on-demand sub-task list. Older rows
                          // keep their legacy level keys — read both so an
                          // existing DSR's sub tasks still show here.
                          const legacy = ['subTask', 'subTaskL2', 'subTaskL3', 'subTaskL4', 'activity']
                            .map((k) => String(r[k] ?? '').trim())
                            .filter((s2) => s2 !== '');
                          const names = [
                            ...(Array.isArray(v)
                              ? (v as unknown[]).map((x) => String(x ?? '').trim()).filter((x) => x !== '')
                              : []),
                            ...legacy,
                          ];
                          const uniq = [...new Set(names)];
                          return uniq.length > 0 ? <span>{uniq.join(' · ')}</span> : <Muted>—</Muted>;
                        })()
                      ) : isEmptyValue(v) ? (
                        <Muted>—</Muted>
                      ) : (
                        <span>{String(v)}</span>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
