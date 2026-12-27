'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import { records as recordService } from '@/lib/services';
import { useRowApprovals } from '@/lib/row-approvals';

/**
 * DSR and DCI never show Delete — a report and a document index row are
 * settled facts, not throwaway entries. While a row's approval chain is in
 * flight its Edit hides too: the submit that created it already sent the
 * record into approval, so the register shows Details, not Send buttons.
 */
const NO_DELETE_KEYS = new Set(['dsr_entries', 'dci_documents']);
import { ApprovalDetailsModal } from '@/components/ApprovalDetailsModal';
import type { FileValue, RecordField, RecordRow, RecordType } from '@/lib/types';
import { useSession } from '@/app/session';
import { Button, Chip, DataTable, Notice, PageHead, Panel } from '@/components/ui';
import type { ChipTone } from '@/components/ui';
import { RecordForm } from '@/components/RecordForm';
import { RecordDetailsModal } from '@/components/RecordDetailsModal';
import { Lightbox } from '@/components/Lightbox';

/**
 * Generic register screen.
 *
 * Takes a type key and renders the whole register: table, search, create, edit
 * and delete. It reads the type's field metadata to decide every column, every
 * input and every validation hint. It never hardcodes a field of any specific
 * register, which is what lets one file serve compliance, risks, actions, and
 * any register an admin adds later.
 *
 * The three permissions are read from the session, but only to decide which
 * buttons render. The API enforces the same three independently.
 */

interface RegisterProps {
  typeKey: string;
  title: string;
  description?: string;
  /** Hide the create button even when the user may create. */
  readOnly?: boolean;
  /** Field keys to hide from the create/edit form (the Project field for onboarding). */
  excludeFields?: string[];
}

export function Register({ typeKey, title, description, readOnly, excludeFields }: RegisterProps) {
  const { can } = useSession();

  const [type, setType] = useState<RecordType | null>(null);
  const [rows, setRows] = useState<RecordRow[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<RecordRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  // The row the record Details modal shows: every field value plus every
  // uploaded document. Distinct from the approval-chain modal above, which
  // shows where an in-flight / settled chain stands.
  const [detailRow, setDetailRow] = useState<RecordRow | null>(null);
  // An approved record is a settled fact: the row shows Details only, no Edit.
  // While the chain is in flight the row shows Details only as well — the
  // submit already sent it into approval.
  const { isApproved, hasChain, inApproval, openDetail, detail, setDetail, detailBusy, states } =
    useRowApprovals(typeKey, rows);
  // Client KYC onboarding: the Ref column is hidden, and the Status cell
  // reads the live approval chain instead of the stored word.
  const hideRefColumn = typeKey === 'client_onboarding';

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const t = await recordService.type(typeKey);
      setType(t);
      const page = await recordService.list(typeKey, { search, limit: 200 });
      setRows(page.items);
      setTotal(page.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load register');
    } finally {
      setLoading(false);
    }
  }, [typeKey, search]);

  useEffect(() => {
    void load();
  }, [load]);

  const listFields = useMemo(
    () =>
      (type?.fields ?? [])
        .filter((f) => f.listColumn)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [type],
  );

  const module = type?.permissionModule ?? '';
  const mayCreate = !readOnly && can(`${module}:create`);
  const mayUpdate = !readOnly && can(`${module}:update`);
  const mayDelete = !readOnly && can(`${module}:delete`);

  // Deep link (?new=1, e.g. Clients → "Onboard new client"): open the create
  // form as soon as the type loads — the exact work of the "Add record"
  // button, without the user having to click it. One-shot: the flag is
  // stripped from the URL so a reload or re-mount does not re-open it.
  useEffect(() => {
    if (!type || typeof window === 'undefined') return;
    const qs = new URLSearchParams(window.location.search);
    if (!qs.has('new') || !mayCreate) return;
    setCreating(true);
    window.history.replaceState(null, '', window.location.pathname);
  }, [type, mayCreate]);

  const columns = useMemo(() => {
    const cols = listFields.map((f) => ({
      key: f.key,
      label: f.label,
      align: f.align,
    }));
    if (!hideRefColumn) cols.push({ key: 'ref', label: 'Ref', align: 'left' });
    // The actions column is always present: every row carries a Details
    // button that opens the record's full view (values + document links).
    // Edit / Delete join it only when the session may update / delete.
    cols.push({ key: '_actions', label: '', align: 'right' });
    return cols;
  }, [listFields, hideRefColumn]);

  async function remove(row: RecordRow): Promise<void> {
    if (!window.confirm(`Delete ${row.ref}? This cannot be undone.`)) return;
    setBusyId(row.id);
    setError(null);
    try {
      await recordService.remove(typeKey, row.id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusyId(null);
    }
  }

  async function submit(body: Record<string, unknown>): Promise<void> {
    if (editing) {
      await recordService.update(typeKey, editing.id, body);
    } else {
      await recordService.create(typeKey, body);
    }
    setEditing(null);
    setCreating(false);
    await load();
  }

  const tableRows = rows.map((row) => {
    const cells = listFields.map((f) => {
      // Client onboarding: the status chip reflects the approval chain —
      // Approved once onboarding_approval clears, Pending otherwise.
      if (typeKey === 'client_onboarding' && f.type === 'status') {
        const chainApproved = states[row.ref]?.status === 'approved';
        return (
          <span key={f.key}>
            <Chip tone={chainApproved ? 'ok' : 'warn'}>{chainApproved ? 'Approved' : 'Pending'}</Chip>
          </span>
        );
      }
      return <span key={f.key}>{renderCell(f, row.data[f.key])}</span>;
    });

    if (!hideRefColumn) {
      cells.push(
        <span key="ref" className="num text-[12px]" style={{ color: 'var(--muted)' }}>
          {row.ref}
        </span>,
      );
    }

    // Client log: a task the PM has approved is locked. Edit and delete both
    // hide; the only move out is reopening it (status → Reopened), which the
    // backend allows and this UI re-enables on the next load.
    const lockedTask =
      typeKey === 'tasks' && String(row.data.status ?? '') === 'Approved by PM';
    const approved = isApproved(row.ref);
    // Approval rule: while the chain is in flight, or after it approves, the
    // row is Details-only — the submit already sent the record into approval
    // (the engine's in-flight stamp on the row, or its live pending state),
    // and the backend freezes an approved record for every user. Drafts
    // before any chain and rework words (Rejected, Returned) keep Edit so
    // the raiser can fix the record and resubmit it.
    const inFlight = inApproval(row.ref);
    // The approval-chain modal (ApprovalDetailsModal) shows where an in-flight
    // or settled chain stands; clicking anywhere else on the row opens the
    // full-record view (RecordDetailsModal) with every field and document.
    const approval = approved || hasChain(row.ref) || inFlight;
    const showEdit = !approved && !inFlight && mayUpdate && !lockedTask;
    const showDelete = !approved && mayDelete && !lockedTask && !NO_DELETE_KEYS.has(typeKey);
    // The action cell stops row clicks: Edit / Delete / Approval keep their
    // own behaviour, they do not also open the record modal.
    cells.push(
      <span
        key="_actions"
        className="flex justify-end gap-2"
        onClick={(e) => e.stopPropagation()}
      >
        <Button variant="primary" className="min-w-[90px] justify-center" onClick={() => setDetailRow(row)}>
          Details
        </Button>
        {approval ? (
          <Button variant="primary" className="min-w-[90px] justify-center" disabled={detailBusy} onClick={() => void openDetail(row.ref)}>
            Approval
          </Button>
        ) : null}
        {showEdit ? (
          <Button variant="primary" className="min-w-[90px] justify-center" onClick={() => setEditing(row)}>
            Edit
          </Button>
        ) : null}
        {showDelete ? (
          <Button
            variant="small"
            onClick={() => void remove(row)}
            className={busyId === row.id ? 'opacity-50' : ''}
          >
            Delete
          </Button>
        ) : null}
      </span>,
    );

    return cells;
  });

  return (
    <>
      <PageHead
        title={title}
        description={description ?? type?.description}
        actions={
          <>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search…"
              className="rounded px-2.5 py-1.5 text-[13px]"
              style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}
            />
            {mayCreate ? (
              <Button variant="primary" onClick={() => setCreating(true)}>
                Add record
              </Button>
            ) : null}
          </>
        }
      />

      {error ? <Notice>{error}</Notice> : null}

      <Panel
        title={type?.label ?? title}
        sub={loading ? undefined : `${total} record${total === 1 ? '' : 's'}`}
        bodyless
      >
        {loading ? (
          <div className="px-4 py-10 text-center text-[13px]" style={{ color: 'var(--muted)' }}>
            Loading…
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={tableRows}
            onRowClick={(i) => setDetailRow(rows[i] ?? null)}
            empty="No records yet. Use Add record to create the first one."
          />
        )}
      </Panel>

      {type && (creating || editing) ? (
        <RecordForm
          type={type}
          record={editing}
          onCancel={() => {
            setCreating(false);
            setEditing(null);
          }}
          onSubmit={submit}
          excludeFields={excludeFields}
        />
      ) : null}

      {detail ? <ApprovalDetailsModal state={detail} onClose={() => setDetail(null)} /> : null}

      {detailRow && type ? (
        <RecordDetailsModal type={type} row={detailRow} onClose={() => setDetailRow(null)} />
      ) : null}
    </>
  );
}

/**
 * Renders one field value for the table.
 *
 * A date is formatted, a status becomes a chip, a boolean becomes yes/no.
 * Everything else prints as text. The goal is that a value reads at a glance
 * without the register author writing a formatter per column.
 */
function renderCell(field: RecordField, value: unknown) {
  if (value === null || value === undefined || value === '') {
    return (
      <span style={{ color: 'var(--faint)' }}>—</span>
    );
  }

  switch (field.type) {
    case 'date': {
      const d = new Date(String(value));
      if (Number.isNaN(d.getTime())) return <span>—</span>;
      return (
        <span className="num text-[12.5px]">
          {d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
        </span>
      );
    }

    case 'status':
      return <Chip tone={statusTone(String(value))}>{String(value)}</Chip>;

    case 'select':
      return <span>{String(value)}</span>;

    // Several chosen words (multiSelect): an array of strings — join for the
    // cell. A legacy single string falls through the same join unchanged.
    case 'multiSelect':
      return <span>{(Array.isArray(value) ? value : [value]).map((m) => String(m)).join(', ')}</span>;

    case 'currency':
      return <span className="num">₹{Number(value).toLocaleString('en-IN')}</span>;

    case 'number':
      return <span className="num">{Number(value).toLocaleString('en-IN')}</span>;

    case 'percent':
      return <span className="num">{Number(value)}%</span>;

    case 'boolean':
      return <span>{value ? 'Yes' : 'No'}</span>;

    // The descriptor's url carries its own signed token, so a bare anchor is
    // enough. No fetch, no proxy — the download route is addressed by token,
    // not by path.
    case 'file':
      return <FileCell value={value} />;

    // A batch of document descriptors (the KYC "… documents" columns). Each
    // file is a clickable link: images thumbnail to the lightbox, everything
    // else a download/open-in-new-tab anchor.
    case 'files':
      return <FilesCell value={value} />;

    // A nested table (client_onboarding's persons column): one compact line
    // per person — name, then that person's document links.
    case 'table':
      return <TableCell value={value} rowLabel={field.tableRowLabel} specs={field.tableColumnSpecs} />;

    default:
      return <span>{String(value)}</span>;
  }
}

/** Maps a status word to a chip tone, so the palette stays consistent. */
function statusTone(value: string): ChipTone {
  const v = value.toLowerCase();
  if (/(expired|overdue|closed|critical|high|rejected|reversed|returned)/.test(v)) {
    return v === 'closed' || v === 'expired' ? 'mute' : 'bad';
  }
  // A sanctioned HSE permit is a live clearance: Active reads green, like
  // every other "this is working" word.
  if (v === 'under approval') return 'warn';
  if (v === 'active') return 'ok';
  // An ITP hold point that cleared its chain Passed: green, like every
  // other "this one is done and good" word.
  if (v === 'passed') return 'ok';
  // A performance test whose chain cleared reads Achieved: green, like the
  // ITP Passed word. The top PR stage Mgmt approval is the cleared stage.
  if (v === 'achieved' || v === 'mgmt approval') return 'ok';
  // A pre-dispatch inspection (MDDC) that cleared its chain reads Cleared:
  // green, the dispatch is released.
  if (v === 'cleared') return 'ok';
  // An RFI whose answer chain cleared reads Answered: green, the response is
  // verified. Withdrawn is the raiser pulling it: red.
  if (v === 'answered') return 'ok';
  // A document publication that cleared its chain reads Published: green,
  // the controlled document is out on its distribution list.
  if (v === 'published') return 'ok';
  if (v === 'failed' || v === 'not achieved' || v === 'withdrawn') return 'bad';
  // Awaiting certification is an RA bill's in-flight word: amber.
  if (/(expires|soon|pending|review|application|mitigating|progress|medium|warn|claimed|awaiting)/.test(v)) {
    return 'warn';
  }
  // Issued is a material issue slip's approved word: the material released.
  // Certified is the milestone word: the client certified completion.
  if (/(valid|approved|done|complete|low|open|issued|certified)/.test(v)) return 'ok';
  return 'info';
}

/**
 * A `file` field value in a table row. Images show as a thumbnail that opens
 * the in-app lightbox (full natural size, no browser downscale — the reason
 * the DCI column read as "blurry" was the 72px link target, not the file);
 * everything else stays a download link.
 */
function FileCell({ value }: { value: unknown }) {
  const [open, setOpen] = useState(false);
  const doc = value as FileValue | null;
  if (!doc || typeof doc !== 'object' || !doc.url) {
    return <span style={{ color: 'var(--faint)' }}>—</span>;
  }
  const isImage = doc.mimetype.startsWith('image/');
  return (
    <>
      {isImage ? (
        <button
          type="button"
          // A document click inside a register row must not also fire the
          // row's click (which opens the record Details modal).
          onClick={(e) => { e.stopPropagation(); setOpen(true); }}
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
          href={doc.url}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => e.stopPropagation()}
          title={doc.name || 'Download'}
          style={{ color: 'var(--accent)', textDecoration: 'underline' }}
        >
          {doc.name || 'Download'}
        </a>
      )}
      {open && isImage ? <Lightbox src={doc.url} name={doc.name} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/**
 * A `files` field value in a table row: a batch of document descriptors.
 * Each file renders as a link the user can open in a new tab — images
 * thumbnail into the lightbox (full size), everything else opens the
 * signed download url. A record's documents are read at a glance: the
 * count shows how many are attached, every file is reachable by click.
 */
function FilesCell({ value }: { value: unknown }) {
  const docs: FileValue[] = Array.isArray(value)
    ? value
    : value && typeof value === 'object'
      ? [value as FileValue]
      : [];
  if (docs.length === 0 || !docs.some((d) => d?.url)) {
    return <span style={{ color: 'var(--faint)' }}>—</span>;
  }
  return (
    <span className="flex flex-wrap gap-1">
      {docs.map((doc, i) =>
        doc?.url ? (
          <FileCell key={i} value={doc} />
        ) : null,
      )}
    </span>
  );
}

/**
 * A nested `table` field value in a list row (client_onboarding's
 * Proprietor / partners / directors). One compact line per person: the
 * row label + number, the person's name (the table's first column), and
 * that person's document links from the `files` columns — the same
 * clickable thumbnail / open-in-new-tab links as the top-level
 * documents columns, so no one has to open the form to see them.
 */
function TableCell({ value, rowLabel, specs }: {
  value: unknown;
  rowLabel?: string;
  specs?: NonNullable<RecordField['tableColumnSpecs']>;
}) {
  const rows: Array<Record<string, unknown>> = Array.isArray(value) ? value : [];
  if (rows.length === 0) {
    return <span style={{ color: 'var(--faint)' }}>—</span>;
  }
  const label = rowLabel ?? 'Row';
  const fileCols = (specs ?? []).filter((s) => s.type === 'files');
  // The table's first column is the person's name in the onboarding seed;
  // fall back to the row label + number when a row has no name yet.
  const nameKey = (specs ?? [])[0]?.key;
  return (
    <span className="flex flex-col gap-1.5">
      {rows.map((r, i) => (
        <span key={i} className="flex flex-col gap-0.5 text-[12.5px]">
          <span>
            <span className="font-medium">
              {i + 1}. {nameKey && r[nameKey] ? String(r[nameKey]) : `${label} ${i + 1}`}
            </span>
          </span>
          {fileCols.map((c) => {
            const docs = r[c.key];
            const links = (Array.isArray(docs) ? docs : docs ? [docs] : []).filter(
              (d): d is FileValue => !!d && typeof d === 'object' && !!(d as FileValue).url,
            );
            if (links.length === 0) return null;
            return (
              <span key={c.key} className="flex flex-wrap items-center gap-1.5">
                <span style={{ color: 'var(--muted)' }}>{c.label}:</span>
                <span className="flex flex-wrap gap-1">{links.map((d, j) => <FileCell key={j} value={d} />)}</span>
              </span>
            );
          })}
        </span>
      ))}
    </span>
  );
}
