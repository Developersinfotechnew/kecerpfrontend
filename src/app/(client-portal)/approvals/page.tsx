'use client';

import { useEffect, useState } from 'react';
import { clientPortal } from '@/lib/client-api';
import type { ClientApproval } from '@/lib/client-api';

export default function ClientApprovalsPage() {
  const [approvals, setApprovals] = useState<ClientApproval[]>([]);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState<string | null>(null);
  const [remark, setRemark] = useState('');
  const [selected, setSelected] = useState<ClientApproval | null>(null);

  useEffect(() => { clientPortal.approvals().then(setApprovals).finally(() => setLoading(false)); }, []);

  async function act(id: string, action: 'approved' | 'rejected') {
    setActing(id);
    try {
      const updated = await clientPortal.actOnApproval(id, action, remark);
      setApprovals((p) => p.map((a) => (a._id === id ? updated : a)));
      setSelected(null);
      setRemark('');
    } finally {
      setActing(null);
    }
  }

  if (loading) return <p className="text-sm" style={{ color: 'var(--muted)' }}>Loading…</p>;

  const pending = approvals.filter((a) => a.status === 'pending');
  const resolved = approvals.filter((a) => a.status !== 'pending');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold" style={{ color: 'var(--ink)' }}>Approvals</h1>
        <p className="mt-1 text-xs" style={{ color: 'var(--muted)' }}>Review and act on items shared with you.</p>
      </div>

      {pending.length === 0 && resolved.length === 0 ? (
        <div className="rounded-lg p-10 text-center text-sm" style={{ background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--muted)' }}>
          No approvals at this time.
        </div>
      ) : null}

      {pending.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold" style={{ color: '#f59e0b' }}>Awaiting Your Response ({pending.length})</h2>
          {pending.map((a) => (
            <div key={a._id} className="rounded-lg p-4" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
              <div className="flex items-start justify-between">
                <div>
                  <h3 className="text-sm font-medium capitalize" style={{ color: 'var(--ink)' }}>{a.entity.replace(/_/g, ' ')}</h3>
                  <p className="text-xs mt-1" style={{ color: 'var(--muted)' }}>Amount: ₹{a.amount.toLocaleString('en-IN')} · Project: {a.projectId}</p>
                  {a.priority && <span className="mt-1 inline-block text-[10px] px-1.5 py-0.5 rounded" style={{ background: a.priority === 'High' ? '#fecaca' : a.priority === 'Medium' ? '#fde68a' : '#e5e7eb', color: '#374151' }}>{a.priority}</span>}
                </div>
                <span className="text-[10px] px-2 py-1 rounded-full font-medium" style={{ background: '#fef3c7', color: '#92400e' }}>Pending</span>
              </div>
              {a.actions.length > 0 && (
                <div className="mt-3 space-y-1">
                  {a.actions.map((act, i) => (
                    <p key={i} className="text-[11px]" style={{ color: 'var(--faint)' }}>
                      {act.actorName} → <b className="capitalize">{act.action}</b> {act.remark ? `: "${act.remark}"` : ''} · {new Date(act.at).toLocaleDateString('en-IN')}
                    </p>
                  ))}
                </div>
              )}
              {selected?._id === a._id ? (
                <div className="mt-3 space-y-2">
                  <textarea value={remark} onChange={(e) => setRemark(e.target.value)} placeholder="Remark (optional)" rows={2} className="w-full rounded-md px-3 py-2 text-xs" style={{ border: '1px solid var(--line)', background: 'var(--panel-2)', color: 'var(--text)' }} />
                  <div className="flex gap-2">
                    <button onClick={() => act(a._id, 'approved')} disabled={acting === a._id} className="rounded-md px-3 py-1.5 text-xs font-semibold text-white" style={{ background: '#10b981' }}>{acting === a._id ? '…' : 'Approve'}</button>
                    <button onClick={() => act(a._id, 'rejected')} disabled={acting === a._id} className="rounded-md px-3 py-1.5 text-xs font-semibold text-white" style={{ background: '#ef4444' }}>{acting === a._id ? '…' : 'Reject'}</button>
                    <button onClick={() => { setSelected(null); setRemark(''); }} className="rounded-md px-3 py-1.5 text-xs" style={{ border: '1px solid var(--line)', color: 'var(--muted)' }}>Cancel</button>
                  </div>
                </div>
              ) : (
                <button onClick={() => setSelected(a)} className="mt-3 rounded-md px-3 py-1.5 text-xs font-medium" style={{ background: 'var(--accent)', color: '#fff' }}>Respond</button>
              )}
            </div>
          ))}
        </section>
      )}

      {resolved.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold" style={{ color: 'var(--muted)' }}>Resolved</h2>
          {resolved.map((a) => (
            <div key={a._id} className="rounded-lg p-4 opacity-70" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
              <div className="flex items-start justify-between">
                <div>
                  <h3 className="text-sm font-medium capitalize" style={{ color: 'var(--ink)' }}>{a.entity.replace(/_/g, ' ')}</h3>
                  <p className="text-xs mt-1" style={{ color: 'var(--muted)' }}>Amount: ₹{a.amount.toLocaleString('en-IN')}</p>
                </div>
                <span className={`text-[10px] px-2 py-1 rounded-full font-medium ${a.status === 'approved' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>{a.status}</span>
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
