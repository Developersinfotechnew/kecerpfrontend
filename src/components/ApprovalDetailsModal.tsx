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
  const [lightbox, setLightbox] = useState<{ src: string; name: string } | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  const r = state.record;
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
                          onClick={() => setLightbox({ src: fv.url, name: fv.name })}
                          title={`View ${fv.name}`}
                          style={{ border: 'none', padding: 0, background: 'none', cursor: 'pointer' }}
                        >
                          <img
                            src={fv.url}
                            alt={fv.name}
                            width={72}
                            style={{ borderRadius: 4, border: '1px solid var(--line)', display: 'block' }}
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
                        // If the backend already formatted lines with 📎 markers, render them.
                        if (raw.includes('📎')) {
                          return raw.split('\n').map((line, li) => {
                            const trimmed = line.trim();
                            if (!trimmed) return null;
                            if (trimmed.startsWith('📎 ')) {
                              const urls = trimmed.slice(3).split(' | ');
                              return (
                                <div key={li} style={{ marginTop: 2 }}>
                                  {urls.map((url, ui) => (
                                    <a key={ui} href={url.trim()} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)', fontSize: 10, textDecoration: 'underline', marginRight: 8 }}>
                                      📎 doc
                                    </a>
                                  ))}
                                </div>
                              );
                            }
                            if (trimmed === '📎') return null;
                            return <div key={li}>{trimmed}</div>;
                          });
                        }
                        // Try to parse as JSON array of rows (old format).
                        try {
                          const parsed = JSON.parse(raw);
                          if (Array.isArray(parsed)) {
                            return parsed.map((row, ri) => {
                              if (!row || typeof row !== 'object') return <div key={ri}>{String(row)}</div>;
                              const r = row as Record<string, unknown>;
                              const main = String(r.mainTask ?? r.task ?? r.activity ?? '').trim();
                              // New rows carry the on-demand sub-task list; older
                              // rows keep the legacy level keys — read whichever.
                              const subs = Array.isArray(r.subTasks)
                                ? (r.subTasks as unknown[]).map((s) => String(s ?? '').trim()).filter((s) => s !== '')
                                : [String(r.subTask ?? '').trim(), String(r.activity ?? '').trim()].filter((s) => s !== '');
                              const sub = subs.join(' · ');
                              const pct = String(r.percentComplete ?? r.qtyDone ?? '').trim();
                              const parts = [main, sub ? `${main ? ' · ' : ''}${sub}` : '', pct ? `${pct}%` : ''].filter((s) => s !== '');
                              const fileKeys = ['filesTask','filesSubTask','filesSubTaskL2','filesSubTaskL3','filesSubTaskL4','files'];
                              const fileParts: string[] = [];
                              for (const k of fileKeys) {
                                const fv = r[k];
                                if (Array.isArray(fv)) {
                                  for (const file of fv as Array<{ url?: string; name?: string }>) {
                                    if (file?.url) fileParts.push(file.url);
                                  }
                                }
                              }
                              return (
                                <div key={ri} style={{ marginTop: 2 }}>
                                  {parts.join(' ')}
                                  {fileParts.length > 0 ? (
                                    <div style={{ marginTop: 2 }}>
                                      {fileParts.map((url, ui) => (
                                        <a key={ui} href={url} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)', fontSize: 10, textDecoration: 'underline', marginRight: 8 }}>
                                          📎 doc
                                        </a>
                                      ))}
                                    </div>
                                  ) : null}
                                </div>
                              );
                            });
                          }
                        } catch { /* not JSON, render as plain text below */ }
                        // Plain text fallback.
                        return raw.split('\n').map((line, li) => <div key={li}>{line.trim()}</div>);
                      })()}
                    </span>
                  )}
                </div>
              );
              })}
            </div>
          </div>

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
        <Lightbox src={lightbox.src} name={lightbox.name} onClose={() => setLightbox(null)} />
      ) : null}
    </div>
  );
}
