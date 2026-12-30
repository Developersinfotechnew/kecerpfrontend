'use client';

import { useState } from 'react';
import type { RecordApprovalState } from '@/lib/services';
import { approvals } from '@/lib/services';
import { StepTracker } from '@/components/StepTracker';
import { Lightbox } from '@/components/Lightbox';

/**
 * What is this approval, and where is it now.
 *
 * The caller (queue card or register row) shows only the position; this
 * modal shows the substance: the underlying record's fields (what was
 * raised, by whom), the live chain with done/current/pending states, the
 * people who own the next step, and every decision made so far with its
 * note. Used by the approvals queue and by register rows that carry a
 * chain.
 */
export function ApprovalDetailsModal({
  state,
  onClose,
}: {
  state: RecordApprovalState;
  onClose: () => void;
}) {
  const [lightbox, setLightbox] = useState<{ items: Array<{ src: string; name: string }>; index: number } | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  const r = state.record;

  // Batched file previews: the DSR's "Site images" field and its plan-task
  // files arrive as structured `files` arrays the backend now carries
  // through. Group them so the reader sees big photo previews, not tiny
  // "📎 doc" links.
  const toItems = (f: { label: string; value: string; files?: Array<{ url: string; name: string; mimetype: string }> }) =>
    (f.files ?? [])
      .filter((d) => d.url)
      .map((d) => ({ src: d.url, name: d.name, mimetype: d.mimetype }));
  const siteItems = r.fields
    .filter((f) => f.files && f.files.length > 0 && /site images/i.test(f.label))
    .flatMap(toItems);
  const taskItems = r.fields
    .filter((f) => f.files && f.files.length > 0 && /plan tasks/i.test(f.label))
    .flatMap(toItems);
  // Every other field whose rows carry files — a PR requirement's line-item
  // documents (photo / drawing / quote per BQ line) — the same gallery, so
  // the approver sees them instead of a collapsed count.
  const docItems = r.fields
    .filter((f) => f.files && f.files.length > 0 && !/site images|plan tasks/i.test(f.label))
    .flatMap(toItems);

  /** The gallery grid: big square thumbnails for photos, download chips
   *  for documents, click a photo to open it full-size in the lightbox. */
  const gallery = (items: Array<{ src: string; name: string; mimetype: string }>, title: string) => (
    <div className="mt-3">
      <div className="mb-1.5 text-[12px] font-medium" style={{ color: 'var(--text)' }}>{title}</div>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {items.map((p, i) =>
          p.mimetype.startsWith('image/') ? (
            <button
              key={`${p.src}-${i}`}
              type="button"
              onClick={() => setLightbox({ items: items.map(({ src, name }) => ({ src, name })), index: i })}
              title={`View ${p.name}`}
              style={{ border: 'none', padding: 0, background: 'none', cursor: 'zoom-in', borderRadius: 8, overflow: 'hidden' }}
            >
              <img
                src={p.src}
                alt={p.name}
                style={{ width: '100%', height: 88, objectFit: 'cover', display: 'block', borderRadius: 6, border: '1px solid var(--line)' }}
              />
            </button>
          ) : (
            <a
              key={`${p.src}-${i}`}
              href={p.src}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1.5 rounded-md px-2.5 py-2 text-[12px] no-underline"
              style={{ border: '1px solid var(--line)', background: 'var(--panel-2, #f9fafb)', color: 'var(--text)', textDecoration: 'none' }}
              title={p.name}
            >
              <span aria-hidden="true">📎</span>
              <span className="truncate">{p.name}</span>
            </a>
          ),
        )}
      </div>
    </div>
  );
  const statusWord =
    state.status === 'pending'
      ? state.awaitingUser
        ? 'Returned — waiting on resubmission'
        : 'Pending'
      : state.status.charAt(0).toUpperCase() + state.status.slice(1);

  // The record object the backend returns carries no typeKey; the chain's
  // workflow key is the reliable "this is a DSR" signal.
  const isDsr = state.workflowKey === 'dsr_approval' && state.status === 'approved';
  const handleSync = async () => {
    setSyncing(true);
    setSyncMsg(null);
    try {
      const res = await approvals.syncDsrToPlanning(r.ref);
      setSyncMsg(res?.message || 'Synced successfully');
    } catch (err: unknown) {
      setSyncMsg(err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setSyncing(false);
    }
  };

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
              {r.ref} · {state.workflowLabel}
            </h3>
            <p className="mb-0 mt-0.5 text-[11.5px]" style={{ color: 'var(--muted)' }}>
              {statusWord}
              {state.amount > 0 ? ` · ₹${state.amount.toLocaleString('en-IN')}` : ''}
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
          <StepTracker
            chain={state.chain}
            actions={state.actions}
            status={state.status}
          />

          {state.status === 'pending' ? (
            <div
              className="mt-3 rounded p-2.5 text-[12.5px]"
              style={{ background: 'var(--panel-2, #f9fafb)', border: '1px solid var(--line)' }}
            >
              {state.awaitingUser ? (
                <div>
                  <strong>Waiting on the requester</strong> to fix and resubmit. It restarts at
                  step 1 when they do.
                </div>
              ) : state.nextStep ? (
                <div>
                  <strong>Now with:</strong> step {state.nextStep.order} — {state.nextStep.name} (
                  {state.nextStep.role}).{' '}
                  {state.nextOwners.length > 0 ? (
                    <>
                      <strong>Waiting for:</strong> {state.nextOwners.map((o) => o.name || o.email).join(', ')}
                    </>
                  ) : (
                    <span>No one is assigned to the {state.nextStep.role} role yet.</span>
                  )}
                </div>
              ) : (
                <div>Every step has a decision; the chain is closing.</div>
              )}
            </div>
          ) : null}

          {isDsr ? (
            <div className="mt-4">
              <button
                type="button"
                onClick={handleSync}
                disabled={syncing}
                className="rounded px-3 py-1.5 text-[12.5px] font-medium"
                style={{
                  background: 'var(--accent)',
                  color: '#fff',
                  opacity: syncing ? 0.6 : 1,
                  cursor: syncing ? 'not-allowed' : 'pointer',
                }}
              >
                {syncing ? 'Syncing…' : 'Sync to Planning & Tasks'}
              </button>
              {syncMsg ? (
                <span className="ml-3 text-[12px]" style={{ color: syncMsg.includes('fail') || syncMsg.includes('error') ? 'red' : 'green' }}>
                  {syncMsg}
                </span>
              ) : null}
            </div>
          ) : null}

          <div className="mt-4">
            <div
              className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--muted)' }}
            >
              What this approval is about
            </div>
            <div className="grid gap-1 text-[12.5px]">
              <div className="flex gap-2">
                <span className="w-44 flex-none" style={{ color: 'var(--muted)' }}>
                  Raised by
                </span>
                <span>{r.raisedByName}</span>
              </div>
              {r.raisedAt ? (
                <div className="flex gap-2">
                  <span className="w-44 flex-none" style={{ color: 'var(--muted)' }}>
                    Raised on
                  </span>
                  <span>{new Date(r.raisedAt).toLocaleString('en-IN')}</span>
                </div>
              ) : null}
              {r.fields.map((f) => {
                // Hoist the optional file descriptor so closures keep the
                // narrowing (property narrowing does not cross into callbacks).
                const fv = f.file;
                return (
                <div key={f.label} className="flex gap-2">
                  <span className="w-44 flex-none" style={{ color: 'var(--muted)' }}>
                    {f.label}
                  </span>
                  {fv ? (
                    <span className="min-w-0 break-words">
                      {fv.mimetype.startsWith('image/') ? (
                        <button
                          type="button"
                          onClick={() =>
                            setLightbox({
                              items: [{ src: fv.url, name: fv.name }],
                              index: 0,
                            })
                          }
                          title={`View ${fv.name}`}
                          style={{ border: 'none', padding: 0, background: 'none', cursor: 'zoom-in' }}
                        >
                          <img
                            src={fv.url}
                            alt={fv.name}
                            style={{
                              width: 160,
                              height: 110,
                              objectFit: 'cover',
                              borderRadius: 8,
                              border: '1px solid var(--line)',
                              display: 'block',
                            }}
                          />
                        </button>
                      ) : (
                        <a
                          href={fv.url}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: 'var(--accent)', textDecoration: 'underline' }}
                        >
                          {fv.name || fv.mimetype}
                        </a>
                      )}
                      <span className="ml-2 text-[11px]" style={{ color: 'var(--muted)' }}>
                        {fv.mimetype}
                      </span>
                    </span>
                  ) : (
                    <span className="min-w-0 break-words">
                      {(() => {
                        const raw = String(f.value ?? '');
                        // Batched uploads now arrive as structured `files`
                        // (previewed in the "Images & files" gallery above),
                        // so the value is plain text — one line per task.
                        return raw
                          .split('\n')
                          .filter((line) => line.trim() !== '')
                          .map((line, li) => <div key={li}>{line}</div>);
                      })()}
                    </span>
                  )}
                </div>
              );
              })}
            </div>
          </div>

          {/* Big previews of the DSR's own uploads — the photo batches the
              text field list above can only summarise. */}
          {siteItems.length > 0 || taskItems.length > 0 || docItems.length > 0 ? (
            <div className="mt-4">
              <div
                className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide"
                style={{ color: 'var(--muted)' }}
              >
                Images & files
              </div>
              {siteItems.length > 0 ? gallery(siteItems, `Site images (${siteItems.length})`) : null}
              {taskItems.length > 0 ? gallery(taskItems, `Task files (${taskItems.length})`) : null}
              {docItems.length > 0 ? gallery(docItems, `Documents (${docItems.length})`) : null}
            </div>
          ) : null}

          <div className="mt-4">
            <div
              className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--muted)' }}
            >
              Decisions so far
            </div>
            {state.actions.length === 0 ? (
              <p className="m-0 text-[12.5px]" style={{ color: 'var(--muted)' }}>
                No decision recorded yet — the first step is still open.
              </p>
            ) : (
              <div className="grid gap-1 text-[12px]">
                {state.actions.map((a, i) => (
                  <div key={i} className="flex flex-wrap gap-x-2">
                    <span className="font-medium">{a.actorName || a.actorEmail}</span>
                    <span style={{ color: 'var(--muted)' }}>
                      {a.action} · step {a.stepOrder} ({a.role}) ·{' '}
                      {new Date(a.at).toLocaleString('en-IN')}
                    </span>
                    {a.remark ? <span style={{ color: 'var(--muted)' }}>“{a.remark}”</span> : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
      {lightbox ? (
        <Lightbox
          src={lightbox.items[lightbox.index]?.src ?? ''}
          name={lightbox.items[lightbox.index]?.name ?? ''}
          items={lightbox.items}
          index={lightbox.index}
          onNavigate={(i) => setLightbox({ ...lightbox, index: i })}
          onClose={() => setLightbox(null)}
        />
      ) : null}
    </div>
  );
}
