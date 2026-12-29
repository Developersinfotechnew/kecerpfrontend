'use client';

import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';

import { projects as projectService, records, uploads as uploadService } from '@/lib/services';
import { latestPlanJson, plannerChildrenFor } from '@/lib/planner/plan';
import type { RecordField, RecordRow, RecordType } from '@/lib/types';
import { Button } from '@/components/ui';

// ---------------------------------------------------------------------------
// WidthSelect — a custom dropdown whose menu matches the trigger width.
// Replaces native <select>/<datalist> so we can control overflow.
// ---------------------------------------------------------------------------
function WidthSelect({
  value,
  onChange,
  options,
  placeholder = 'Pick...',
  className = '',
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  placeholder?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`${TASK_CELL_CLASS} ${className}`}
        style={{
          border: '1px solid var(--line)',
          background: '#fff',
          textAlign: 'left',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          cursor: 'pointer',
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {value || <span style={{ color: 'var(--muted)' }}>{placeholder}</span>}
        </span>
        <span style={{ color: 'var(--muted)', marginLeft: 8, fontSize: 10, flexShrink: 0 }}>▼</span>
      </button>
      {open && (
        <ul
          style={{
            position: 'absolute',
            top: '100%',
            left: 0,
            right: 0,
            zIndex: 1000,
            maxHeight: '280px',
            overflowY: 'auto',
            border: '1px solid var(--line)',
            background: '#fff',
            boxShadow: '0 4px 12px rgba(0,0,0,.1)',
            borderRadius: 4,
            padding: 2,
            marginTop: 2,
            listStyle: 'none',
          }}
        >
          {options.map((o) => (
            <li
              key={o}
              onMouseDown={(e) => {
                e.preventDefault();
                onChange(o);
                setOpen(false);
              }}
              style={{
                padding: '6px 10px',
                borderRadius: 3,
                cursor: 'pointer',
                fontSize: 12,
                background: o === value ? 'var(--accent-soft, #eef1f7)' : 'transparent',
                color: o === value ? 'var(--accent)' : 'inherit',
                whiteSpace: 'normal',
                wordBreak: 'break-word',
              }}
              onMouseEnter={(e) => {
                if (o !== value) (e.target as HTMLElement).style.background = 'var(--panel-2, #f4f5f7)';
              }}
              onMouseOut={(e) => {
                if (o !== value) (e.target as HTMLElement).style.background = 'transparent';
              }}
            >
              {o}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface PlannerOptions {
  all: string[];
  children: Record<string, string[]>;
  parentOf: Record<string, string>;
  idByName: Record<string, number>;
  idToNode: Record<number, { id: number; p: number | null; name: string }>;
  roots: string[];
}

interface RecordFormProps {
  type: RecordType;
  record: RecordRow | null;
  initialValues?: Record<string, unknown>;
  initialProjectId?: string;
  excludeFields?: string[];
  deriveFrom?: (changed: string, values: Record<string, unknown>) => Record<string, unknown> | null;
  /** A strip rendered under the modal's title row (e.g. the PO draft's
   *  on-screen totals: basic, GST, freight, total and total in words). */
  headerNote?: ReactNode;
  /**
   * Per-field render override: the field still lives in the form's value
   * store under its key — the override receives the current value and writes
   * back through onChange — but its UI is the element this function returns.
   * The PO draft's terms field renders the 5.3 clause editor instead of the
   * plain input.
   */
  fieldOverrides?: Record<string, (args: { value: string; onChange: (v: string) => void }) => ReactElement>;
  onCancel: () => void;
  onSubmit: (body: Record<string, unknown>) => Promise<void>;
}

export function RecordForm({ type, record, initialValues, initialProjectId, onCancel, onSubmit, excludeFields, deriveFrom, headerNote, fieldOverrides }: RecordFormProps) {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [projectId, setProjectId] = useState<string>('');
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Record<string, File | File[]>>({});
  const pendingFilesFor = (key: string): File[] => {
    const p = pending[key];
    if (!p) return [];
    if (Array.isArray(p)) return p;
    return [p];
  };
  const [uploadingKey, setUploadingKey] = useState<string | null>(null);
  const [liveOptions, setLiveOptions] = useState<Record<string, string[]>>({});
  const [liveRows, setLiveRows] = useState<Record<string, Array<{ title: string; data: Record<string, unknown> }>>>({});
  const [scopedReload, setScopedReload] = useState(0);

  const hidden = new Set(excludeFields ?? []);
  const fields = [...type.fields]
    .filter((f) => !hidden.has(f.key))
    .sort((a, b) => a.sortOrder - b.sortOrder);

  const globalKeys = [
    ...new Set(fields.filter((f) => f.optionsFrom && f.optionsFromScope !== 'project').map((f) => f.optionsFrom as string)),
  ];
  const scopedKeys = [
    ...new Set(fields.filter((f) => f.optionsFrom && f.optionsFromScope === 'project').map((f) => f.optionsFrom as string)),
  ];

  const loadSource = useCallback(
    (key: string, projectId?: string): (() => void) => {
      let cancelled = false;
      void (async () => {
        try {
          const [t, firstPage] = await Promise.all([
            records.type(key),
            records.list(key, projectId ? { projectId, limit: 500 } : { limit: 500 }),
          ]);
          if (cancelled) return;
          const items = [...firstPage.items];
          for (let skip = 500; skip < 5000 && firstPage.items.length === 500; skip += 500) {
            const page = await records.list(key, {
              ...(projectId ? { projectId } : {}),
              limit: 500,
              skip,
            });
            items.push(...page.items);
            if (page.items.length < 500) break;
          }
          const rows = items
            .map((r) => ({
              title: String(r.data[t.titleField] ?? r.ref),
              data: (r.data ?? {}) as Record<string, unknown>,
            }))
            .filter((r) => r.title !== '')
            .map((r) => ({ ...r, title: r.title.trim() }));
          const seen = new Set<string>();
          const dedup = rows.filter((r) => (seen.has(r.title) ? false : (seen.add(r.title), true)));
          setLiveOptions((prev) => ({ ...prev, [key]: dedup.map((r) => r.title) }));
          setLiveRows((prev) => ({ ...prev, [key]: dedup }));
        } catch { }
      })();
      return () => { cancelled = true; };
    },
    [],
  );

  useEffect(() => {
    const unloads = globalKeys.map((key) => loadSource(key));
    return () => { for (const u of unloads) u(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type.key, globalKeys.length, loadSource]);

  useEffect(() => {
    if (scopedKeys.length === 0) return;
    if (!projectId) {
      for (const key of scopedKeys) {
        setLiveOptions((prev) => ({ ...prev, [key]: [] }));
        setLiveRows((prev) => ({ ...prev, [key]: [] }));
      }
      return;
    }
    const unloads = scopedKeys.map((key) => loadSource(key, projectId));
    return () => { for (const u of unloads) u(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type.key, scopedKeys.length, projectId, loadSource, scopedReload]);

  const plannerTables = fields.filter(
    (f) => f.type === 'table' && (f.tableColumnSpecs ?? []).some((s) => s.optionsFrom === 'planner'),
  );
  const [plannerTasks, setPlannerTasks] = useState<PlannerOptions | null>(null);

  useEffect(() => {
    if (plannerTables.length === 0) return;
    let cancelled = false;
    if (!projectId) { setPlannerTasks(null); return; }
    void (async () => {
      try {
        const page = await records.list('project_planner', { projectId, limit: 1, sort: '-updatedAt' });
        const json = latestPlanJson(page.items);
        console.log('[PlannerDBG] jsonLen=' + (json?.length ?? 0));
        if (cancelled) return;
        if (!json) { setPlannerTasks(null); return; }
        let nodes: Array<{ id: number; p: number | null; name: string }>;
        try { nodes = JSON.parse(json); }
        catch (err) { console.error('RecordForm: failed to parse plan JSON', err); setPlannerTasks(null); return; }
        const norm = <T extends { id: number | string; p?: number | string | null }>(n: T) => {
          const id = typeof n.id === 'number' ? n.id : Number(n.id);
          const p = n.p == null ? null : typeof n.p === 'number' ? n.p : Number(n.p);
          return { ...n, id, p } as unknown as T;
        };
        const safeNodes = nodes.map(norm) as Array<{ id: number; p: number | null; name: string }>;
        console.log('[PlannerDBG] safeNodes=' + safeNodes.length + ' sample=' + JSON.stringify(safeNodes.slice(0,2)) + ' has659=' + (safeNodes.find((n) => n.id === 659) ? 'yes' : 'no') + ' childrenOf659=' + safeNodes.filter((n) => n.p === 659).length);
        const byId = new Map<number, (typeof safeNodes)[number]>();
        for (const n of safeNodes) byId.set(n.id, n);
        const allNames: string[] = [];
        const idByName: Record<string, number> = {};
        const idToNode: Record<number, (typeof safeNodes)[number]> = {};
        // Normalise names once so lookups don't depend on exact whitespace.
        const normName = (s: string) => s.replace(/\s+/g, ' ').trim();
        for (const n of safeNodes) {
          const raw = String(n.name ?? '');
          const name = normName(raw);
          if (!name) continue;
          allNames.push(name);
          // Keep the first occurrence so phase roots stay stable.
          if (!(name in idByName)) idByName[name] = n.id;
          idToNode[n.id] = n;
        }
        const children: Record<string, string[]> = {};
        const parentOf: Record<string, string> = {};
        for (const n of safeNodes) {
          const name = normName(String(n.name ?? ''));
          if (!name || n.p === null) continue;
          const parent = byId.get(n.p);
          if (!parent) continue;
          const parentName = normName(String(parent.name ?? ''));
          if (!parentName) continue;
          parentOf[name] = parentName;
          if (!children[parentName]) children[parentName] = [];
          if (!children[parentName].includes(name)) children[parentName].push(name);
        }
        const roots = allNames.filter((name) => {
          const nid = idByName[name];
          const n = safeNodes.find((x) => x.id === nid);
          return n ? (n.p === null || !byId.has(n.p)) : false;
        });
        const summaryNames = new Set<string>();
        for (const kids of Object.values(children)) {
          for (const k of kids) summaryNames.add(k);
        }
        const allWithSummaries = [
          ...allNames,
          ...roots.filter((r) => !allNames.includes(r)),
          ...Array.from(summaryNames).filter((n) => !allNames.includes(n)),
        ];
        setPlannerTasks({ all: allWithSummaries, children, parentOf, idByName, idToNode, roots });
      } catch { if (!cancelled) setPlannerTasks(null); }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type.key, projectId, scopedReload, plannerTables.length]);

  const CHAIN_TYPES = new Set(['boq_register', 'purchase_requirements', 'purchase_orders', 'ra_bills']);
  const requiresProject = CHAIN_TYPES.has(type.key);

  useEffect(() => {
    if (record) {
      setValues({ ...record.data });
      setProjectId(record.projectId ?? '');
    } else {
      const initial: Record<string, unknown> = {};
      for (const f of fields) {
        if (f.defaultValue) initial[f.key] = f.defaultValue;
      }
      if (initialValues) {
        for (const [k, v] of Object.entries(initialValues)) {
          if (v !== undefined && v !== null) initial[k] = v;
        }
      }
      setValues(initial);
      setProjectId(initialProjectId ?? '');
    }
    setPending({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record, type.id]);

  useEffect(() => {
    projectService.list().then((list) => setProjects(list)).catch(() => setProjects([]));
  }, []);

  function set(key: string, value: unknown): void {
    setValues((v) => ({ ...v, [key]: value }));
  }

  function clearField(key: string): void {
    setValues((v) => { const next = { ...v }; delete next[key]; return next; });
    setPending((p) => { const next = { ...p }; delete next[key]; return next; });
  }

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    if (requiresProject && !projectId) {
      setError('Pick the project this record belongs to before saving.');
      return;
    }
    const fileFields = fields.filter((f) => f.type === 'file' || f.type === 'files');
    const toUpload = fileFields.filter((f) => pending[f.key] !== undefined);
    setBusy(true);
    setError(null);
    try {
      const resolved = { ...values };
      for (const f of toUpload) {
        setUploadingKey(f.key);
        const picked = pendingFilesFor(f.key);
        const descriptors: Array<{ url: string; name: string; size: number; mimetype: string }> = [];
        for (const file of picked) {
          descriptors.push(await uploadService.upload(file, `${type.permissionModule}:create`));
        }
        if (f.type === 'files') {
          const prev = Array.isArray(resolved[f.key])
            ? (resolved[f.key] as Array<{ url?: string; name?: string }>)
            : resolved[f.key] ? [resolved[f.key] as { url?: string; name?: string }] : [];
          resolved[f.key] = [...prev, ...descriptors];
        } else {
          resolved[f.key] = descriptors[0] ?? null;
        }
      }
      setUploadingKey(null);
      const body: Record<string, unknown> = { data: resolved };
      if (projectId) body.projectId = projectId;
      await onSubmit(body);
    } catch (err) {
      setUploadingKey(null);
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center p-4"
      style={{ background: 'rgba(15, 23, 41, 0.45)' }}
      role="dialog"
      aria-modal="true"
      aria-label={record ? `Edit ${type.label}` : `New ${type.label}`}
    >
      <form onSubmit={submit} className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
        <header className="flex items-center justify-between px-4 py-3" style={{ borderBottom: '1px solid var(--line-2)' }}>
          <h3 className="m-0 text-[14px] font-semibold">{record ? `Edit ${record.ref}` : `New ${type.label}`}</h3>
          <button type="button" onClick={onCancel} className="text-[18px] leading-none" style={{ color: 'var(--muted)' }} aria-label="Close">x</button>
        </header>

        {headerNote ? (
          <div className="px-4 py-2.5 text-[12px]" style={{ borderBottom: '1px solid var(--line-2)', background: 'var(--panel-2)', color: 'var(--text)' }}>
            {headerNote}
          </div>
        ) : null}

        <div className="grid gap-3 p-4">
          {error ? <p className="m-0 text-[12.5px]" style={{ color: 'var(--red)' }} role="alert">{error}</p> : null}

          {projects.length > 0 && !hidden.has('project') ? (
            <Field label="Project" required={requiresProject}>
              <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="w-full rounded px-2.5 py-1.5 text-[13px]" style={{ border: '1px solid var(--line)', background: '#fff' }}>
                <option value="" disabled={requiresProject}>{requiresProject ? 'Select a project...' : 'Not project-specific'}</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
          ) : null}

          {fields.map((f) => {
            const shown = !record && f.createOptions && f.createOptions.length > 0 && !f.optionsFrom ? { ...f, options: f.createOptions } : f;
            const liveRowsForFieldAll = f.optionsFrom ? liveRows[f.optionsFrom] ?? [] : [];
            const where = f.optionsFromWhere;
            const liveRowsForField = where
              ? liveRowsForFieldAll.filter((r) => Object.entries(where).every(([k, v]) => String(r.data[k] ?? '') === v))
              : liveRowsForFieldAll;
            const liveOptsForField = f.optionsFrom ? (where ? liveRowsForField : liveRowsForFieldAll).map((r) => r.title) : [];
            let filteredOptions: string[] | null = null;
            if (f.optionsFrom && f.optionsFromFilter) {
              const { fromField, matchField, sourceKey } = f.optionsFromFilter;
              const siblingValue = String(values[fromField] ?? '');
              const sourceRow = sourceKey ? liveRowsForField.find((r) => r.title === siblingValue) : undefined;
              const codeMatch = sourceKey && sourceRow ? String(sourceRow.data[sourceKey] ?? '') : siblingValue;
              filteredOptions = liveRowsForField.filter((r) => String(r.data[matchField] ?? '') === codeMatch).map((r) => r.title);
              if (filteredOptions.length === 0 && siblingValue !== '' && liveRowsForField.length > 0) {
                filteredOptions = liveRowsForField.filter((r) => r.title !== siblingValue).map((r) => r.title);
              }
            }
            const mergedOptions = f.optionsFrom
              ? filteredOptions !== null ? [...new Set([...filteredOptions, ...f.options])] : [...new Set([...liveOptsForField, ...f.options])]
              : shown.options;
            const override = fieldOverrides?.[f.key];
            return (
            <Field key={f.key} label={f.label} required={f.required}>
              {override ? override({
                value: String(values[f.key] ?? ''),
                onChange: (v) => {
                  set(f.key, v);
                  if (deriveFrom) {
                    const next = { ...values, [f.key]: v };
                    const derived = deriveFrom(f.key, next);
                    if (derived) setValues((s) => ({ ...s, ...derived }));
                  }
                },
              }) : (
              <Input
                field={{ ...shown, options: mergedOptions }}
                value={values[f.key]}
                planner={plannerTasks ?? undefined}
                projectId={projectId}
                onScopeBump={() => setScopedReload((n) => n + 1)}
                onChange={(v) => {
                  set(f.key, v);
                  if (deriveFrom) {
                    const next = { ...values, [f.key]: v };
                    const derived = deriveFrom(f.key, next);
                    if (derived) setValues((s) => ({ ...s, ...derived }));
                  }
                  for (const dep of fields) {
                    if (dep.optionsFromFilter && dep.optionsFromFilter.fromField === f.key) {
                      if (values[dep.key] !== undefined && values[dep.key] !== '') set(dep.key, '');
                    }
                  }
                  if (f.optionsFrom && f.optionsFromDetail && typeof v === 'string' && v) {
                    const hit = (liveRows[f.optionsFrom] ?? []).find((r) => r.title === v);
                    if (hit) {
                      for (const [target, source] of Object.entries(f.optionsFromDetail)) {
                        const reflected = hit.data[source];
                        if (reflected !== undefined && reflected !== null) set(target, String(reflected));
                      }
                    }
                  }
                }}
                pending={pending[f.key] as File | File[] | undefined}
                onPick={(picked) => {
                  setPending((prev) => {
                    const existing = prev[f.key];
                    if (f.type === 'files' && (Array.isArray(existing) || picked)) {
                      const list = Array.isArray(existing) ? existing : existing ? [existing] : [];
                      const isDup = list.some((x) => x.name === picked.name && x.size === picked.size);
                      return { ...prev, [f.key]: isDup ? list : [...list, picked] };
                    }
                    return { ...prev, [f.key]: picked };
                  });
                }}
                onPickMany={(pickedMany) => {
                  setPending((prev) => {
                    const existing = prev[f.key];
                    const list = Array.isArray(existing) ? existing : existing ? [existing] : [];
                    const merged = [...list];
                    for (const p of pickedMany) {
                      if (!merged.some((x) => x.name === p.name && x.size === p.size)) merged.push(p);
                    }
                    return { ...prev, [f.key]: merged };
                  });
                }}
                onRemoveFile={(index) => {
                  setPending((prev) => {
                    const list = prev[f.key];
                    if (!Array.isArray(list)) return prev;
                    return { ...prev, [f.key]: list.filter((_, i) => i !== index) };
                  });
                }}
                onClear={() => clearField(f.key)}
                uploading={uploadingKey === f.key}
                permissionModule={type.permissionModule}
              />
              )}
            </Field>
            );
          })}
        </div>

        <footer className="flex justify-end gap-2 px-4 py-3" style={{ borderTop: '1px solid var(--line-2)' }}>
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="primary" className={busy ? 'opacity-60' : ''}>
            {uploadingKey ? 'Uploading...' : busy ? 'Saving...' : record ? 'Save changes' : 'Create'}
          </Button>
        </footer>
      </form>
    </div>
  );
}

function Field({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[12px] font-medium" style={{ color: 'var(--muted)' }}>
        {label}{required ? <span style={{ color: 'var(--red)' }}> *</span> : null}
      </span>
      {children}
    </label>
  );
}

const INPUT_STYLE = { border: '1px solid var(--line)', background: '#fff' } as const;
const INPUT_CLASS = 'w-full rounded px-2.5 py-1.5 text-[13px]';

interface InputProps {
  field: RecordField;
  value: unknown;
  onChange: (value: unknown) => void;
  planner?: PlannerOptions;
  pending?: File | File[];
  uploading?: boolean;
  onPick: (file: File) => void;
  onPickMany?: (files: File[]) => void;
  onRemoveFile?: (index: number) => void;
  onClear: () => void;
  projectId: string;
  permissionModule: string;
  onScopeBump: () => void;
  setPending?: React.Dispatch<React.SetStateAction<Record<string, File | File[]>>>;
}

function Input({ field, value, onChange, planner, pending, uploading, onPick, onPickMany, onRemoveFile, onClear, projectId, permissionModule, onScopeBump, setPending }: InputProps) {
  const str = value === null || value === undefined ? '' : String(value);
  const pendingFiles = pending ? (Array.isArray(pending) ? pending : [pending]) : [];

  switch (field.type) {
    case 'textarea': return <textarea value={str} onChange={(e) => onChange(e.target.value)} rows={3} className={INPUT_CLASS} style={INPUT_STYLE} />;
    case 'select':
    case 'status':
      if (field.optionsFrom) return <ComboSelect key={field.key} options={field.options} value={str} onChange={onChange} />;
      return (
        <select value={str} onChange={(e) => onChange(e.target.value)} className={INPUT_CLASS} style={INPUT_STYLE}>
          <option value="">-</option>
          {field.options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      );
    case 'multiSelect': {
      // Value is a string[]; a legacy record may still hold a single string
      // (or a comma-joined cell from an Excel import) — normalise it so the
      // checkbox states are correct on load.
      const list = (Array.isArray(value)
        ? value.map((m) => String(m))
        : value === null || value === undefined || value === ''
          ? []
          : String(value).split(',')
      ).map((s) => s.trim()).filter(Boolean);
      // Register-fed pickers (a live roster, e.g. KEC employees) are a wall
      // of checkboxes — render them as a compact chip + search-dropdown box
      // instead.
      if (field.optionsFrom) {
        return <MultiComboSelect key={field.key} options={field.options} value={list} onChange={onChange} />;
      }
      const toggle = (word: string) => {
        onChange(list.includes(word) ? list.filter((w) => w !== word) : [...list, word]);
      };
      return (
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 px-2.5 py-1.5" style={INPUT_STYLE}>
          {field.options.map((o) => (
            <label key={o} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--text)' }}>
              <input
                type="checkbox"
                checked={list.includes(o)}
                onChange={() => toggle(o)}
                style={{ accentColor: 'var(--accent)' }}
              />
              {o}
            </label>
          ))}
        </div>
      );
    }
    case 'date': return <input type="date" value={toDateInput(str)} onChange={(e) => onChange(e.target.value)} className={INPUT_CLASS} style={INPUT_STYLE} />;
    case 'number':
    case 'currency':
    case 'percent': return <input type="number" value={str} onChange={(e) => onChange(e.target.value)} step={field.type === 'percent' ? '0.1' : '1'} className={INPUT_CLASS} style={INPUT_STYLE} />;
    case 'boolean': return <input type="checkbox" checked={value === true || value === 'true'} onChange={(e) => onChange(e.target.checked)} style={{ accentColor: 'var(--accent)' }} />;

    case 'table': {
      const isPlannerTable = (field.tableColumnSpecs ?? []).some((s) => s.optionsFrom === 'planner');
      // Planner-backed plan-task tables read "Task"; a generic people table
      // (Client KYC proprietor/partner/director list) reads its own row label.
      const rowLabel = field.tableRowLabel ?? (isPlannerTable ? 'Task' : 'Row');
      return (
      <TableInput
        columns={field.tableColumns ?? []}
        value={Array.isArray(value) ? (value as Array<Record<string, unknown>>) : []}
        onChange={(rows) => onChange(rows)}
        specs={field.tableColumnSpecs}
        rowLabel={rowLabel}
        showPlannerHint={isPlannerTable}
        planner={isPlannerTable
          ? (planner ?? { all: [], children: {}, parentOf: {}, idByName: {}, idToNode: {}, roots: [] })
          : undefined}
        onInjectTask={async (parentName, taskName): Promise<string> => {
          const parentId = planner ? (planner.idByName[parentName ?? ''] ?? null) : null;
          const result = await records.injectPlannerTask({ projectId, name: taskName, parentId });
          onScopeBump();
          return result.name;
        }}
        fieldKey={field.key}
        uploading={uploading}
        uploadService={uploadService}
        uploadPermission={`${permissionModule}:create`}
        onFilePick={(fk, ri, ck, files) => {
          // Inline table file uploads are handled inside TableInput (TableInput.handleFilePick);
          // top-level table fields pass through here as a no-op placeholder.
          void fk; void ri; void ck; void files;
        }}
      />
      );
    }

    case 'file': return (
      <FileInput value={value as { name?: string; url?: string } | null} pending={pendingFiles[0]} uploading={uploading} onPick={onPick} onClear={onClear} onChange={onChange} />
    );
    case 'files': return (
      <FilesInput value={value as Array<{ url?: string; name?: string }> | { url?: string; name?: string } | null} pending={pendingFiles} uploading={uploading} onPickMany={onPickMany} onRemoveFile={onRemoveFile} onChange={onChange} />
    );
    default: return <input type="text" value={str} onChange={(e) => onChange(e.target.value)} className={INPUT_CLASS} style={INPUT_STYLE} />;
  }
}

function MultiComboSelect({ options, value, onChange }: { options: string[]; value: string[]; onChange: (value: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const visible = options.filter((o) => query === '' ? true : o.toLowerCase().includes(query.toLowerCase()));
  const toggle = (word: string) => onChange(value.includes(word) ? value.filter((w) => w !== word) : [...value, word]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  return (
    <div ref={rootRef} style={{ position: 'relative' }}>
      <div className="flex flex-wrap items-center gap-1.5 rounded px-2 py-1.5" style={INPUT_STYLE}>
        {value.length > 0 ? value.map((v) => (
          <span key={v} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px]" style={{ background: 'var(--accent-soft, #eef1f7)', color: 'var(--text)' }}>
            {v}
            <button type="button" onClick={() => onChange(value.filter((w) => w !== v))} aria-label={`Remove ${v}`} style={{ cursor: 'pointer', background: 'none', border: 'none', padding: 0, color: 'var(--muted)', fontSize: 13, lineHeight: 1 }}>x</button>
          </span>
        )) : <span style={{ fontSize: 13, color: 'var(--muted)' }}>Pick one or more…</span>}
        <button type="button" onClick={() => { setQuery(''); setOpen((o) => !o); }} aria-label="Toggle options" className="ml-auto text-[12px]" style={{ cursor: 'pointer', background: 'none', border: 'none', color: 'var(--muted)' }}>
          {value.length > 0 ? `+ add` : 'add'}
        </button>
      </div>
      {open ? (
        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 30, margin: 0, maxHeight: 220, overflowY: 'auto', background: '#fff', border: '1px solid var(--line)', borderRadius: 6, boxShadow: '0 6px 16px rgba(0, 0, 0, 0.12)' }}>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search…" autoFocus
            className="w-full px-3 py-2 text-[13px]" style={{ border: 'none', borderBottom: '1px solid var(--line)', outline: 'none' }} />
          {visible.map((o) => (
            <label key={o} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', fontSize: 13, color: 'var(--text)', cursor: 'pointer', background: value.includes(o) ? 'var(--accent-soft, #eef1f7)' : '#fff' }}>
              <input type="checkbox" checked={value.includes(o)} onChange={() => toggle(o)} style={{ accentColor: 'var(--accent)' }} />
              {o}
            </label>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ComboSelect({ options, value, onChange }: { options: string[]; value: string; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [initial, setInitial] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const visible = options.filter((o) => query === initial ? true : o.toLowerCase().includes(query.toLowerCase()));
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  return (
    <div ref={rootRef} style={{ position: 'relative' }}>
      <input value={open ? query : value} onChange={(e) => { setQuery(e.target.value); onChange(e.target.value); setOpen(true); }} onFocus={() => { setQuery(value); setInitial(value); setOpen(true); }} placeholder={options.length === 0 ? 'Type a name or pick...' : 'Pick...'} className={INPUT_CLASS} style={INPUT_STYLE} />
      {open && visible.length > 0 ? (
        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 30, margin: 0, maxHeight: 220, overflowY: 'auto', background: '#fff', border: '1px solid var(--line)', borderRadius: 6, boxShadow: '0 6px 16px rgba(0, 0, 0, 0.12)' }}>
          {visible.map((o) => (
            <div key={o} role="option" aria-selected={o === value} onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(o); setOpen(false); }} style={{ padding: '6px 10px', fontSize: 13, cursor: 'pointer', background: o === value ? 'var(--accent-soft, #eef1f7)' : '#fff' }}>
              {o}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Object URLs for the pending files that are images, so a live thumbnail can render before save. */
function useObjectUrls(files: File[]): (string | undefined)[] {
  const [urls, setUrls] = useState<(string | undefined)[]>([]);
  useEffect(() => {
    const created = files.map((f) => (f.type.startsWith('image/') ? URL.createObjectURL(f) : undefined));
    setUrls(created);
    return () => created.forEach((u) => u && URL.revokeObjectURL(u));
  }, [files]);
  return urls;
}

/** True when a stored descriptor points at a file the browser can render as an image. */
function isImageName(name?: string): boolean {
  if (!name) return false;
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'].includes(ext);
}

function FilesInput({ value, pending, uploading, onPickMany, onRemoveFile, onChange }: { value: Array<{ url?: string; name?: string }> | { url?: string; name?: string } | null; pending: File[]; uploading?: boolean; onPickMany?: (files: File[]) => void; onRemoveFile?: (index: number) => void; onChange: (value: unknown) => void }) {
  const saved = Array.isArray(value) ? value : value && typeof value === 'object' && value.url ? [value] : [];
  const pendingUrls = useObjectUrls(pending);

  if (uploading) {
    return (
      <span className="inline-flex items-center gap-2 rounded px-2.5 py-1.5 text-[12.5px]" style={INPUT_STYLE}>
        <span className="inline-block h-2.5 w-2.5 animate-pulse rounded-full" style={{ background: 'var(--accent)' }} />
        Uploading {pending.length} file{pending.length === 1 ? '' : 's'}...
      </span>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      {pending.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {pending.map((f, i) => (
            <span key={`${f.name}-${i}`} className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-[12px]" style={{ border: '1px solid var(--line)', background: 'var(--panel-2, #f9faf8)' }}>
              {pendingUrls[i] ? (
                <img src={pendingUrls[i]} alt="" className="h-9 w-9 flex-none rounded object-cover" style={{ border: '1px solid var(--line)' }} />
              ) : null}
              <span className="truncate" style={{ maxWidth: 160 }}>{f.name}</span>
              <span style={{ color: 'var(--muted)' }}>({humanSize(f.size)})</span>
              <button type="button" onClick={() => onRemoveFile?.(i)} className="ml-0.5 text-[14px] leading-none" style={{ color: 'var(--muted)' }} aria-label={`Remove ${f.name}`}>x</button>
            </span>
          ))}
        </div>
      ) : null}
      {saved.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
          {saved.map((d, i) => (
            <span key={`${d.url}-${i}`} className="inline-flex items-center gap-1.5">
              {d.url && isImageName(d.name) ? (
                <img src={d.url} alt={d.name || ''} className="h-12 w-12 flex-none rounded object-cover" style={{ border: '1px solid var(--line)' }} />
              ) : null}
              <a href={d.url} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)', textDecoration: 'underline' }}>{d.name || 'Download'}</a>
            </span>
          ))}
          {pending.length === 0 ? (
            <button type="button" onClick={() => onChange(null)} className="rounded px-1.5 py-0.5 text-[12px]" style={{ border: '1px solid var(--line)', color: 'var(--muted)' }}>Clear all</button>
          ) : null}
        </div>
      ) : null}
      <label className="flex w-full cursor-pointer items-center gap-3 rounded-md px-3.5 py-3" style={{ border: '1.5px dashed var(--line)', background: 'var(--panel-2, #f9faf8)', transition: 'border-color 0.15s ease' }}>
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" className="flex-none" aria-hidden="true">
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" stroke="var(--muted)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M14 3v4a1 1 0 0 0 1 1h4" stroke="var(--muted)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="text-[12.5px]">
          <span className="font-semibold" style={{ color: 'var(--ink)' }}>Add site images</span>
          <span className="block text-[11.5px]" style={{ color: 'var(--muted)' }}>Pick several at once - uploaded on save</span>
        </span>
        <input type="file" multiple accept="image/*" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { const files = Array.from(e.target.files ?? []); if (files.length > 0) onPickMany?.(files); e.target.value = ''; }} />
      </label>
    </div>
  );
}

function useImageWidth(file: File | undefined): number | null {
  const [w, setW] = useState<number | null>(null);
  useEffect(() => {
    setW(null);
    if (!file || !file.type.startsWith('image/')) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { setW(img.naturalWidth); URL.revokeObjectURL(url); };
    img.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return w;
}

function FileInput({ value, pending, uploading, onPick, onClear, onChange }: { value: { name?: string; url?: string } | null; pending?: File; uploading?: boolean; onPick: (file: File) => void; onClear: () => void; onChange: (value: unknown) => void }) {
  const imgWidth = useImageWidth(pending);
  if (uploading) {
    return <span className="inline-flex items-center gap-2 rounded px-2.5 py-1.5 text-[12.5px]" style={INPUT_STYLE}><span className="inline-block h-2.5 w-2.5 animate-pulse rounded-full" style={{ background: 'var(--accent)' }} />Uploading...</span>;
  }
  if (pending) {
    return (
      <span className="inline-flex items-center gap-2 rounded px-2.5 py-1.5 text-[12.5px]" style={INPUT_STYLE}>
        <span className="truncate">{pending.name}</span>
        <span style={{ color: 'var(--muted)' }}>({humanSize(pending.size)})</span>
        {pending.type.startsWith('image/') && imgWidth !== null && imgWidth < 1000 ? (
          <span className="rounded px-1.5 py-0.5 text-[11px]" style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }} title={`Image is ${imgWidth}px wide - below 1000px it will look soft when zoomed`}>Low-res ({imgWidth}px)</span>
        ) : null}
        <button type="button" onClick={onClear} className="ml-1 text-[15px] leading-none" style={{ color: 'var(--muted)' }} aria-label="Remove file">x</button>
      </span>
    );
  }
  if (value && typeof value === 'object' && value.url) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2 text-[12.5px]">
        <a href={value.url} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)', textDecoration: 'underline' }}>{value.name || 'Download'}</a>
        <button type="button" onClick={() => onChange(null)} className="rounded px-1.5 py-0.5 text-[12px]" style={{ border: '1px solid var(--line)', color: 'var(--muted)' }}>Remove</button>
      </span>
    );
  }
  return (
    <label className="flex w-full cursor-pointer items-center gap-3 rounded-md px-3.5 py-3" style={{ border: '1.5px dashed var(--line)', background: 'var(--panel-2, #f9faf8)', transition: 'border-color 0.15s ease' }} onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }} onDrop={(e) => { e.preventDefault(); const file = e.dataTransfer.files?.[0]; if (file) onPick(file); }}>
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" className="flex-none" aria-hidden="true">
        <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" stroke="var(--muted)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M14 3v4a1 1 0 0 0 1 1h4" stroke="var(--muted)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="text-[12.5px]">
        <span className="font-semibold" style={{ color: 'var(--ink)' }}>Choose a document</span>
        <span className="block text-[11.5px]" style={{ color: 'var(--muted)' }}>PDF, DWG, XLSX or image - uploaded on save</span>
      </span>
      <input type="file" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { const file = e.target.files?.[0]; if (file) onPick(file); e.target.value = ''; }} />
    </label>
  );
}

/**
 * The per-row document upload inside table cards (the "Add person" PAN /
 * address-proof / photo blocks). Reads like the "Add site images" card the
 * top-level file fields use: pick several at once, uploaded on save — and
 * once a batch is on the row, the names render as links the operator can
 * click to view the document without opening the record.
 */
function RowFileCard({ label, savedFiles, isUploading, uploading, onPick }: {
  label: string;
  savedFiles: Array<{ url?: string; name?: string }>;
  isUploading: boolean;
  uploading?: boolean;
  onPick: (files: File[]) => void;
}) {
  const links = savedFiles.filter((f) => f.url);
  return (
    <div>
      <label className="flex w-full cursor-pointer items-center gap-3 rounded-md px-3.5 py-2.5" style={{ border: '1.5px dashed var(--line)', background: 'var(--panel-2, #f9faf8)', transition: 'border-color 0.15s ease' }}>
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" className="flex-none" aria-hidden="true">
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" stroke="var(--muted)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M14 3v4a1 1 0 0 0 1 1h4" stroke="var(--muted)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="text-[12.5px]">
          <span className="font-semibold" style={{ color: 'var(--ink)' }}>{isUploading ? 'Uploading…' : label}</span>
          <span className="block text-[11.5px]" style={{ color: 'var(--muted)' }}>Pick several at once - uploaded on save</span>
        </span>
        <input
          type="file"
          multiple
          disabled={uploading || isUploading}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => { const picked = Array.from(e.target.files ?? []); if (picked.length > 0) onPick(picked); e.target.value = ''; }}
        />
      </label>
      {links.length > 0 ? (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
          {links.map((f, i) => (
            <a
              key={`${f.url}-${i}`}
              href={f.url}
              target="_blank"
              rel="noreferrer"
              className="text-[12px] underline"
              style={{ color: 'var(--accent)' }}
            >
              {f.name || 'Document'}
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function TableInput({
  columns, value, onChange, specs, planner, onInjectTask, onScopeBump, fieldKey, uploading, uploadService: _uploadService, uploadPermission, onFilePick,
  rowLabel, showPlannerHint = false,
}: {
  columns: string[];
  value: Array<Record<string, unknown>>;
  onChange: (rows: Array<Record<string, unknown>>) => void;
  specs?: NonNullable<RecordField['tableColumnSpecs']>;
  planner?: PlannerOptions;
  onInjectTask?: (parentName: string | null, name: string) => Promise<string>;
  onScopeBump?: () => void;
  fieldKey: string;
  uploading?: boolean;
  uploadService: typeof uploadService;
  uploadPermission: string;
  onFilePick: (fieldKey: string, rowIdx: number, colKey: string, files: File[]) => void;
  rowLabel?: string;
  showPlannerHint?: boolean;
}) {
  const label = rowLabel ?? 'Task';
  // Hooks before any early return so the hook count never varies between
  // renders of this component.
  const [addName, setAddName] = useState('');
  const [addBusy, setAddBusy] = useState(false);
  const [uploadingRowFile, setUploadingRowFile] = useState<string | null>(null);
  if (columns.length === 0) {
    return <p className="m-0 text-[12px]" style={{ color: 'var(--faint)' }}>No columns declared for this table.</p>;
  }
  const specByKey = new Map((specs ?? []).map((s) => [s.key, s]));

  function cellOptions(col: string, row: Record<string, unknown>): string[] {
    const spec = specByKey.get(col);
    if (!spec || spec.type !== 'select' || !spec.optionsFrom || !planner) return [];
    if (spec.optionsFrom !== 'planner') return [];
    const parentKey = spec.parentCell;
    const parent = parentKey ? String(row[parentKey] ?? '').trim() : '';
    if (parent) {
      const kids = plannerChildrenFor(planner, parent);
      if (kids && kids.length > 0) return [...kids, 'Others'];
      return [];
    }
    if (!parentKey) return [...(planner.roots ?? []), 'Others'];
    return [];
  }

  function setCell(rowIdx: number, col: string, cell: unknown): void {
    const next = value.map((r, i) => (i === rowIdx ? { ...r, [col]: cell } : r));
    // Normalizing a legacy row: the first write to the sub-task column
    // retires the per-level keys so a row never carries both shapes.
    if ((specs ?? []).some((s) => s.key === col && s.type === 'subtasks')) {
      const cleared = { ...next[rowIdx] };
      for (const k of SUBTASK_LEGACY_KEYS) if (k in cleared) delete cleared[k];
      next[rowIdx] = cleared;
    }
    // Build full descendant map: for every column, which columns depend on it transitively?
    const childrenOf = new Map<string, string[]>();
    for (const s of specs ?? []) {
      // A planner select, and an on-demand sub-task list whose options follow
      // the picked parent, both break when their parent cell changes.
      if (((s.type === 'select' && s.optionsFrom === 'planner') || s.type === 'subtasks') && s.parentCell) {
        if (!childrenOf.has(s.parentCell)) childrenOf.set(s.parentCell, []);
        childrenOf.get(s.parentCell)!.push(s.key);
      }
    }
    // Cascade: clear this column and every descendant whose ancestor chain
    // is broken. Only clear descendants that already have a value — clearing
    // an empty column is pointless and breaks the parent→child read-back
    // that feeds taskOptions for the next dropdown level.
    const toClear = new Set<string>([col]);
    for (const c of toClear) {
      for (const child of childrenOf.get(c) ?? []) {
        const childVal = next[rowIdx]?.[child];
        if (childVal !== '' && childVal !== undefined && childVal !== null) toClear.add(child);
      }
    }
    for (const c of toClear) {
      if (c !== col && next[rowIdx]?.[c] !== '') {
        next[rowIdx] = { ...next[rowIdx], [c]: '' };
      }
    }
    // Validate: any child whose saved value is no longer a valid child of the new parent gets cleared.
    for (const s of specs ?? []) {
      if (s.type === 'select' && s.optionsFrom === 'planner' && s.parentCell === col && next[rowIdx]) {
        const kept = String(next[rowIdx][s.key] ?? '');
        if (kept && !cellOptions(s.key, { [col]: cell }).includes(kept)) {
          next[rowIdx] = { ...next[rowIdx], [s.key]: '' };
        }
      }
    }
    if (col === 'qtyEstimated' || col === 'qtyActual') {
      const est = Number(next[rowIdx]?.qtyEstimated);
      const act = Number(next[rowIdx]?.qtyActual);
      if (Number.isFinite(est) && est > 0 && Number.isFinite(act)) {
        next[rowIdx] = { ...next[rowIdx], percentComplete: String(Math.min(100, Math.round((act / est) * 100))) };
      }
    }
    onChange(next);
  }

  function addRow(): void {
    const blank: Record<string, unknown> = {};
    for (const c of columns) blank[c] = '';
    onChange([...value, blank]);
  }

  function removeRow(rowIdx: number): void {
    onChange(value.filter((_, i) => i !== rowIdx));
  }

  async function handleFilePick(rowIdx: number, colKey: string, files: File[]): Promise<void> {
    if (files.length === 0) return;
    const uploadKey = `${rowIdx}|${colKey}`;
    setUploadingRowFile(uploadKey);
    try {
      // Several files picked at once: upload them all, then append every
      // descriptor to the cell so a person's documents stack up like the
      // site-image batch — not one file per click.
      const descriptors = await Promise.all(files.map((f) => _uploadService.upload(f, uploadPermission)));
      const current = value[rowIdx]?.[colKey];
      const existing = Array.isArray(current)
        ? current
        : current
          ? [current]
          : [];
      const nextTable = value.map((r, i) => (i !== rowIdx ? r : { ...r, [colKey]: [...existing, ...descriptors] }));
      onChange(nextTable);
    } catch { /* upload failed: cell stays as it was */ }
    setUploadingRowFile(null);
  }

  if (specs && specs.length > 0) {
    return (
      <div>
        <div className="flex flex-col gap-2">
          {value.map((row, rowIdx) => (
            <SpecRowCard key={rowIdx} index={rowIdx + 1} row={row} columns={columns} specs={specs} planner={planner} rowLabel={label} showPlannerHint={showPlannerHint} onCell={(c, v) => setCell(rowIdx, c, v)} onRemove={() => removeRow(rowIdx)} onInjectTask={onInjectTask} onSetAddName={setAddName} addBusy={addBusy} uploading={uploading} uploadService={_uploadService} uploadPermission={uploadPermission} fieldKey={fieldKey} uploadingRowFile={uploadingRowFile} onFilePick={(fk, ri, ck, files) => void handleFilePick(ri, ck, files)} />
          ))}
          <button type="button" onClick={addRow} className="w-full rounded-md px-3 py-2 text-[12.5px] font-medium" style={{ border: '1.5px dashed var(--line)', background: 'var(--panel-2, #f9faf8)', color: 'var(--ink)' }}>+ Add {label.toLowerCase()}</button>
        </div>
        {value.length === 0 ? <p className="mt-1.5 m-0 text-[11.5px]" style={{ color: 'var(--faint)' }}>No {label.toLowerCase()}s yet.</p> : null}
      </div>
    );
  }

  return (
    <div>
      <div className="grid gap-1.5" style={{ gridTemplateColumns: `48px ${columns.map(() => '1fr').join(' ')} 32px` }}>
        <div />
        {columns.map((c) => (
          <span key={`h-${c}`} className="text-[10.5px] font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
            {specByKey.get(c)?.label ?? c.replace(/([A-Z])/g, ' $1').toLowerCase()}
          </span>
        ))}
        <span />

        {value.map((row, rowIdx) => (
          <TableRow key={rowIdx} index={rowIdx + 1} row={row} columns={columns} specs={specs} planner={planner} onCell={(c, v) => setCell(rowIdx, c, v)} onRemove={() => removeRow(rowIdx)} onInjectTask={onInjectTask} fieldKey={fieldKey} uploadingRowFile={uploadingRowFile} uploading={uploading} onFilePick={(fk, ri, ck, files) => handleFilePick(ri, ck, files)} />
        ))}

        <div className="col-span-full">
          <button type="button" onClick={addRow} className="rounded px-2.5 py-1 text-[12px] font-medium" style={{ border: '1px solid var(--line)', background: 'var(--panel-2)', color: 'var(--ink)' }}>+ Add row</button>
        </div>
      </div>
      {value.length === 0 ? <p className="mt-1.5 m-0 text-[11.5px]" style={{ color: 'var(--faint)' }}>No rows yet.</p> : null}
    </div>
  );
}

const TASK_CELL_CLASS = 'w-full rounded px-2 py-1.5 text-[12.5px]';

/* DSR plan-tasks: older rows store sub tasks on these level keys; new rows
   use the `subTasks` array. Writers normalize — clearing these on the first
   `subTasks` write so readers see one shape, not both. */
const SUBTASK_LEGACY_KEYS = ['subTask', 'subTaskL2', 'subTaskL3', 'subTaskL4', 'activity'];

function SpecRowCard({ index, row, columns, specs, planner, onCell, onRemove, onInjectTask, onSetAddName, addBusy, uploading, uploadService: _uploadService, uploadPermission, fieldKey, uploadingRowFile, onFilePick, rowLabel = 'Task', showPlannerHint = false }: { index: number; row: Record<string, unknown>; columns: string[]; specs: NonNullable<RecordField['tableColumnSpecs']>; planner?: PlannerOptions; onCell: (col: string, v: unknown) => void; onRemove: () => void; onInjectTask?: (parentName: string | null, name: string) => Promise<string>; onSetAddName: (v: string) => void; addBusy: boolean; uploading?: boolean; uploadService: typeof uploadService; uploadPermission: string; fieldKey: string; uploadingRowFile: string | null; onFilePick?: (fieldKey: string, rowIdx: number, colKey: string, files: File[]) => void; rowLabel?: string; showPlannerHint?: boolean; }) {
  const specByKey = new Map(specs.map((s) => [s.key, s]));
  const cellVal = (c: string): string => row[c] === undefined || row[c] === null ? '' : String(row[c]);
  const selectCols = columns.filter((c) => specByKey.get(c)?.type === 'select');
  const numberCols = columns.filter((c) => { const t = specByKey.get(c)?.type; return t === 'number' || t === 'percent'; });
  const filesCols = columns.filter((c) => specByKey.get(c)?.type === 'files');
  const freeCols = columns.filter((c) => { const t = specByKey.get(c)?.type; return !t || t === 'text'; });

  function taskOptions(specKey: string): string[] {
    const spec = specByKey.get(specKey);
    if (!spec || spec.type !== 'select' || !planner || !spec.optionsFrom) return ['Others'];
    const parentKey = spec.parentCell;
    const parentVal = parentKey ? cellVal(parentKey).trim() : '';
    if (parentVal) {
      const kids = plannerChildrenFor(planner, parentVal);
      if (kids && kids.length > 0) return [...kids, 'Others'];
      // No children in the plan for this task — allow adding a custom entry.
      return ['Others'];
    }
    // No parent column: the root phases are the top-level tasks.
    const unique = [...new Set(planner.roots), 'Others'];
    return unique;
  }

  const isFileCol = new Set(filesCols);
  const fileMap = new Map<string, string>();
  for (let i = 0; i < columns.length - 1; i++) {
    const next = columns[i + 1];
    if (next.startsWith('files') && isFileCol.has(next)) fileMap.set(columns[i], next);
  }

  /* On-demand sub-task list (a `subtasks` column, the DSR plan-tasks shape):
     one picker per level — the first under the row's task, each next under
     the previous level — so a task that has no sub tasks shows nothing but
     the "Add sub task" button. New rows store the picked names on `subTasks`;
     older rows keep their legacy level keys, which read back as the list so
     they stay visible and editable. */
  function subTaskList(row: Record<string, unknown>, key: string): string[] {
    const raw = row[key];
    if (Array.isArray(raw)) {
      // A '' entry is a just-added slot with nothing picked yet; it renders
      // as a picker row and must survive the read-back.
      return raw.map((x) => String(x ?? '').trim());
    }
    if (raw !== undefined && raw !== null && raw !== '') return [String(raw)];
    return SUBTASK_LEGACY_KEYS.map((k) => String(row[k] ?? '').trim()).filter((s) => s !== '');
  }
  function subTaskOptions(parentName: string): string[] {
    if (!planner || !parentName) return [];
    const kids = plannerChildrenFor(planner, parentName);
    // No children in the plan for this task — allow adding a custom entry.
    return kids && kids.length > 0 ? [...kids, 'Others'] : ['Others'];
  }
  function subTaskBlock(key: string, spec: NonNullable<RecordField['tableColumnSpecs']>[number]): ReactElement {
    const taskKey = spec.parentCell || '';
    const taskVal = taskKey ? cellVal(taskKey).trim() : '';
    const list = subTaskList(row, key);
    const setList = (next: string[]) => onCell(key, next);
    const entryParent = (i: number): string =>
      i === 0 ? taskVal : list[i - 1] !== 'Others' ? list[i - 1] : '';
    const commitEntry = async (i: number, text: string): Promise<void> => {
      const next = [...list];
      const clean = text.trim();
      if (clean !== 'Others') {
        next[i] = clean;
        setList(next);
        return;
      }
      // 'Others' sentinel: inject the typed name under its level, then store
      // the resolved plan name (the typed name when the inject fails).
      const parentName = entryParent(i);
      if (!clean || !onInjectTask || !parentName) {
        next[i] = '';
        setList(next);
        return;
      }
      try {
        next[i] = await onInjectTask(parentName, clean);
      } catch {
        next[i] = clean;
      }
      setList(next);
    };
    const attachedFile = fileMap.get(key);
    return (
      <div>
        <span className="mb-0.5 block text-[11px] font-medium" style={{ color: 'var(--muted)' }}>
          {spec.label ?? key}{list.length > 0 ? ` (${list.length})` : ''}
        </span>
        <div className="flex flex-col gap-1.5">
          {list.map((name, i) => {
            const parent = entryParent(i);
            const adding = name === 'Others';
            return (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="num text-[10.5px]" style={{ color: 'var(--faint)' }}>{i + 1}.</span>
                {adding ? (
                  <input
                    autoFocus
                    placeholder={`Add sub task under ${parent || 'the task'}...`}
                    className={TASK_CELL_CLASS}
                    style={{ flex: 1, border: '1px solid var(--accent)', background: '#fff' }}
                    onBlur={(e) => void commitEntry(i, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    }}
                  />
                ) : parent ? (
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <WidthSelect
                      value={name}
                      onChange={(v) => {
                        const next = [...list];
                        next[i] = v;
                        setList(next);
                      }}
                      options={subTaskOptions(parent)}
                      placeholder={`Pick under ${parent}...`}
                    />
                  </div>
                ) : (
                  <span className={TASK_CELL_CLASS} style={{ flex: 1, border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--faint)' }}>
                    {name || '—'} · pick the {spec.parentCell || 'task'} first
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setList(list.filter((_, j) => j !== i))}
                  className="text-[14px] leading-none"
                  style={{ color: 'var(--muted)', background: 'none', border: 'none', cursor: 'pointer', flexShrink: 0 }}
                  aria-label={`Remove sub task ${i + 1}`}
                >
                  ×
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={() => {
              // An empty slot is a just-added picker; don't stack another
              // on top of it — the user picks from the open one instead.
              if (list.length > 0 && list[list.length - 1] === '') return;
              setList([...list, '']);
            }}
            className="self-start rounded px-2 py-1 text-[11.5px] font-medium"
            style={{ border: '1px dashed var(--line)', background: 'var(--panel-2)', color: 'var(--ink)' }}
          >
            + Add sub task
          </button>
        </div>
        {attachedFile ? (() => {
          const fc = specByKey.get(attachedFile)!;
          const current = row[attachedFile] as Array<{ url?: string; name?: string }> | undefined;
          const savedFiles = Array.isArray(current) ? current : current ? [current] : [];
          const isUploading = uploadingRowFile === `${index - 1}|${attachedFile}`;
          return (
            <div style={{ marginTop: 6 }}>
              <span className="mb-0.5 flex items-center gap-1 text-[10.5px] font-medium" style={{ color: 'var(--muted)' }}>{fc.label ?? attachedFile.replace(/([A-Z])/g, ' $1').toLowerCase()}</span>
              <RowFileCard
                label={isUploading ? 'Uploading…' : `${fc.label ?? attachedFile.replace(/([A-Z])/g, ' $1').toLowerCase()}`}
                savedFiles={savedFiles}
                isUploading={isUploading}
                uploading={uploading}
                onPick={(files) => { if (onFilePick) onFilePick(fieldKey, index - 1, attachedFile, files); }}
              />
            </div>
          );
        })() : null}
      </div>
    );
  }
  // File columns that render under their previous column (DSR plan pattern).
  // Every other files column is standalone and gets its own block below.
  const attachedFiles = new Set(fileMap.values());

  const fileBlock = (colKey: string): ReactElement => {
    const fc = specByKey.get(colKey)!;
    const current = row[colKey] as Array<{ url?: string; name?: string }> | undefined;
    const savedFiles = Array.isArray(current) ? current : current ? [current] : [];
    const isUploading = uploadingRowFile === `${index - 1}|${colKey}`;
    return (
      <div style={{ marginTop: 6 }}>
        <span className="mb-0.5 flex items-center gap-1 text-[10.5px] font-medium" style={{ color: 'var(--muted)' }}>{fc.label ?? colKey.replace(/([A-Z])/g, ' $1').toLowerCase()}</span>
        <RowFileCard
          label={isUploading ? 'Uploading…' : `${fc.label ?? colKey.replace(/([A-Z])/g, ' $1').toLowerCase()}`}
          savedFiles={savedFiles}
          isUploading={isUploading}
          uploading={uploading}
          onPick={(files) => { if (onFilePick) onFilePick(fieldKey, index - 1, colKey, files); }}
        />
      </div>
    );
  };

  return (
    <div style={{ border: '1px solid var(--line)', background: 'var(--panel)', borderRadius: 6, padding: 10 }}>
      <div className="flex items-center justify-between" style={{ marginBottom: 8 }}>
        <span className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>{rowLabel} {index}</span>
        {showPlannerHint ? (
          planner ? <span style={{ fontSize: 10, color: '#888' }}>planner: {planner.roots.length} roots / {Object.keys(planner.children).length} groups / {Object.keys(planner.idToNode).length} nodes</span> : <span style={{ fontSize: 10, color: '#888' }}>no planner</span>
        ) : null}
        <button type="button" onClick={onRemove} className="text-[15px] leading-none" style={{ color: 'var(--muted)' }} aria-label={`Remove ${rowLabel.toLowerCase()} ${index}`}>x</button>
      </div>
      <div className="grid gap-3">
        {columns.map((c) => {
          if (numberCols.includes(c)) return null;
          const attachedFile = fileMap.get(c);
          const spec = specByKey.get(c);
          if (!spec) return null;
          const isSelect = spec.type === 'select';
          const isFile = isFileCol.has(c);
          const isFree = freeCols.includes(c);
          const val = cellVal(c);
          const isOther = isSelect && val === 'Others';

          if (spec.type === 'subtasks') {
            return <div key={c}>{subTaskBlock(c, spec)}</div>;
          }

          if (isFile) {
            // Attached file columns (keyed 'files…') render below their
            // previous column; the rest (KYC PAN / address-proof / photo
            // docs) get their own labeled upload block.
            if (attachedFiles.has(c)) return null;
            return <div key={c}>{fileBlock(c)}</div>;
          }

          const commitOthers = async (text: string): Promise<void> => {
            if (!text || !onInjectTask || !isSelect) { onCell(c, text); return; }
            try {
              const parentName = spec.parentCell ? cellVal(spec.parentCell) : null;
              const name = await onInjectTask(parentName, text);
              onCell(c, name);
            } catch { onCell(c, text); }
          };

          return (
            <div key={c}>
              {isSelect ? (
                <>
                  <span className="mb-0.5 block text-[11px] font-medium" style={{ color: isOther ? 'var(--accent)' : 'var(--muted)' }}>
                    {spec.label ?? c}{isOther ? ' - adding to plan' : ''}{planner ? null : <span style={{ color: 'var(--faint)' }}> - save a plan first to pick</span>}
                  </span>
                  {isOther ? (
                    <input autoFocus placeholder={`Add ${(spec.label ?? c).toLowerCase()}...`} className={TASK_CELL_CLASS} style={{ border: '1px solid var(--accent)', background: '#fff' }} onBlur={(e) => void commitOthers(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { (e.target as HTMLInputElement).blur(); } if (e.key === 'Escape') { onCell(c, ''); } }} onChange={(e) => onSetAddName(e.target.value)} />
                  ) : (
                    <WidthSelect value={val} onChange={(v) => onCell(c, v)} options={taskOptions(c)} placeholder="Pick..." />
                  )}
                </>
              ) : (
                <>
                  <span className="mb-0.5 block text-[11px] font-medium" style={{ color: 'var(--muted)' }}>{spec.label ?? c.replace(/([A-Z])/g, ' $1').toLowerCase()}</span>
                  <input value={cellVal(c)} onChange={(e) => onCell(c, e.target.value)} className={TASK_CELL_CLASS} style={{ border: '1px solid var(--line)', background: 'var(--panel)' }} />
                </>
              )}
              {attachedFile && (() => {
                const fc = specByKey.get(attachedFile)!;
                const current = row[attachedFile] as Array<{ url?: string; name?: string }> | undefined;
                const savedFiles = Array.isArray(current) ? current : current ? [current] : [];
                const isUploading = uploadingRowFile === `${index - 1}|${attachedFile}`;
                return (
                  <div style={{ marginTop: 6 }}>
                    <span className="mb-0.5 flex items-center gap-1 text-[10.5px] font-medium" style={{ color: 'var(--muted)' }}>{fc.label ?? attachedFile.replace(/([A-Z])/g, ' $1').toLowerCase()}</span>
                    <RowFileCard
                      label={isUploading ? 'Uploading…' : `${fc.label ?? attachedFile.replace(/([A-Z])/g, ' $1').toLowerCase()}`}
                      savedFiles={savedFiles}
                      isUploading={isUploading}
                      uploading={uploading}
                      onPick={(files) => { if (onFilePick) onFilePick(fieldKey, index - 1, attachedFile, files); }}
                    />
                  </div>
                );
              })()}
            </div>
          );
        })}
        {numberCols.length > 0 ? (
          <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.max(1, numberCols.length)}, 1fr)` }}>
            {numberCols.map((c) => {
              const spec = specByKey.get(c)!;
              const isPct = spec.type === 'percent';
              const auto = isPct && numberCols.includes('qtyEstimated') && numberCols.includes('qtyActual');
              const est = Number(row.qtyEstimated);
              const act = Number(row.qtyActual);
              const derived = auto && Number.isFinite(est) && est > 0 && Number.isFinite(act);
              return (
                <div key={c}>
                  <span className="mb-0.5 flex items-center gap-1 text-[11px] font-medium" style={{ color: 'var(--muted)' }}>
                    {spec.label ?? c}
                    {derived ? <span className="rounded px-1 text-[10px]" style={{ background: 'var(--accent-soft, #eef1f7)', color: 'var(--accent)' }}>from qty</span> : null}
                  </span>
                  <input type="number" min={spec.min} max={spec.max} step={isPct ? '0.1' : '1'} value={cellVal(c)} onChange={(e) => onCell(c, e.target.value)} className={`${TASK_CELL_CLASS} num`} style={{ border: '1px solid var(--line)', background: '#fff', color: derived ? 'var(--accent)' : undefined }} />
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function TableRow({ index, row, columns, onCell, onRemove, specs, planner, onInjectTask, fieldKey, uploadingRowFile, uploading, onFilePick }: { index: number; row: Record<string, unknown>; columns: string[]; onCell: (col: string, v: string) => void; onRemove: () => void; specs?: NonNullable<RecordField['tableColumnSpecs']>; planner?: PlannerOptions; onInjectTask?: (parentName: string | null, name: string) => Promise<string>; fieldKey: string; uploadingRowFile: string | null; uploading?: boolean; onFilePick?: (fieldKey: string, rowIdx: number, colKey: string, files: File[]) => void; }) {
  const specByKey = new Map((specs ?? []).map((s) => [s.key, s]));
  return (
    <>
      <span className="num text-[11.5px]" style={{ color: 'var(--faint)', paddingTop: '4px' }}>{index}</span>
      {columns.map((c) => {
        const fieldSpec = specByKey.get(c);
        // Fixed cells (spec 3.2: the L1 quote's rates lock on the PO):
        // the value shows, it never edits.
        if (fieldSpec?.readonly) {
          const v = row[c] === undefined || row[c] === null ? '' : String(row[c]);
          return (
            <span key={c} className="rounded px-1.5 py-1 num text-[12px]" style={{ border: '1px solid var(--line-2, var(--line))', background: 'var(--panel-2, var(--panel))', color: 'var(--text)', opacity: 0.85 }}>
              {v || '—'}
            </span>
          );
        }
        if (fieldSpec?.type === 'files') {
          const current = row[c] as Array<{ url?: string; name?: string }> | undefined;
          const savedFiles = Array.isArray(current) ? current : current ? [current] : [];
          const isUploading = uploadingRowFile === `${index - 1}|${c}`;
          const label = fieldSpec.label ?? c.replace(/([A-Z])/g, ' $1').toLowerCase();
          return (
            <span key={c} style={{ display: 'block' }}>
              <RowFileCard
                label={isUploading ? 'Uploading…' : label}
                savedFiles={savedFiles}
                isUploading={isUploading}
                uploading={uploading}
                onPick={(files) => { if (onFilePick) onFilePick(fieldKey, index - 1, c, files); }}
              />
            </span>
          );
        }
        const spec = specByKey.get(c);
        if (spec?.type === 'select') {
          const kids = (() => {
            if (spec.optionsFrom !== 'planner' || !planner) return undefined;
            const parent = spec.parentCell ? String(row[spec.parentCell] ?? '').trim() : '';
            if (parent) return plannerChildrenFor(planner, parent);
            return [];
          })();
          const missing = spec.optionsFrom === 'planner' && !planner;
          const rawVal = row[c] === undefined || row[c] === null ? '' : String(row[c]);
          if (rawVal === 'Others') {
            return (
              <input key={c} value="" onChange={(e) => {
                const v = e.target.value;
                if (v && onInjectTask) {
                  const spec = specByKey.get(c);
                  const parentName = spec?.parentCell ? String(row[spec.parentCell] ?? '') : null;
                  void onInjectTask(parentName || null, v).then((name) => { onCell(c, name); }).catch(() => { onCell(c, v); });
                } else { onCell(c, v); }
              }} placeholder="Type new task name to add to plan..." className="rounded px-1.5 py-1 text-[12px]" style={{ border: '1px solid var(--accent)', background: '#fff', color: 'var(--accent)' }} autoFocus />
            );
          }
          return (
            <span key={c} style={{ display: 'block' }}>
              <input list={`dl-${index}-${c}`} value={rawVal} onChange={(e) => onCell(c, e.target.value)} placeholder={missing ? 'Save a plan first' : 'Pick...'} className="w-full rounded px-1.5 py-1 text-[12px]" style={{ border: '1px solid var(--line)', background: 'var(--panel)', maxWidth: 'min(320px, 30vw)', overflow: 'hidden', textOverflow: 'ellipsis' }} />
              <datalist id={`dl-${index}-${c}`}>{kids?.map((o) => <option key={o} value={o} />)}</datalist>
            </span>
          );
        }
        if (spec?.type === 'number' || spec?.type === 'percent') {
          return <input key={c} type="number" min={spec.min} max={spec.max} step={spec.type === 'percent' ? '0.1' : '1'} value={row[c] === undefined || row[c] === null ? '' : String(row[c])} onChange={(e) => onCell(c, e.target.value)} className="rounded px-1.5 py-1 num text-[12px]" style={{ border: '1px solid var(--line)', background: 'var(--panel)' }} />;
        }
        return <input key={c} value={row[c] === undefined || row[c] === null ? '' : String(row[c])} onChange={(e) => onCell(c, e.target.value)} className="rounded px-1.5 py-1 text-[12px]" style={{ border: '1px solid var(--line)', background: 'var(--panel)' }} />;
      })}
      <button type="button" onClick={onRemove} className="text-[14px] leading-none" style={{ color: 'var(--muted)' }} aria-label="Remove row">x</button>
    </>
  );
}

function toDateInput(value: string): string {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function humanSize(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes; let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
