'use client';

import { useEffect, useState } from 'react';
import { clientPortal } from '@/lib/client-api';
import type { ClientUpdate } from '@/lib/client-api';

export default function ClientUpdatesPage() {
  const [updates, setUpdates] = useState<ClientUpdate[]>([]);
  const [loading, setLoading] = useState(true);
  const [posting, setPosting] = useState(false);

  useEffect(() => { clientPortal.updates().then(setUpdates).finally(() => setLoading(false)); }, []);

  async function postUpdate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const title = String(fd.get('title') || '').trim();
    const body = String(fd.get('body') || '').trim();
    if (!title || !body) return;
    setPosting(true);
    try {
      const update = await clientPortal.postUpdate({ projectId: 'current', title, body });
      setUpdates((p) => [update, ...p]);
      e.currentTarget.reset();
    } finally {
      setPosting(false);
    }
  }

  if (loading) return <p className="text-sm" style={{ color: 'var(--muted)' }}>Loading…</p>;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold" style={{ color: 'var(--ink)' }}>Project Updates</h1>
        <p className="mt-1 text-xs" style={{ color: 'var(--muted)' }}>Latest updates from the KEC team.</p>
      </div>

      <form onSubmit={postUpdate} className="rounded-lg p-4 space-y-3" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
        <h2 className="text-sm font-medium" style={{ color: 'var(--ink)' }}>Post an Update</h2>
        <input name="title" placeholder="Title" required className="w-full rounded-md px-3 py-2 text-sm" style={{ border: '1px solid var(--line)', background: 'var(--panel-2)', color: 'var(--text)' }} />
        <textarea name="body" placeholder="What's the update?" required rows={3} className="w-full rounded-md px-3 py-2 text-sm" style={{ border: '1px solid var(--line)', background: 'var(--panel-2)', color: 'var(--text)' }} />
        <button type="submit" disabled={posting} className="rounded-md px-4 py-2 text-sm font-semibold text-white disabled:opacity-60" style={{ background: 'var(--accent)' }}>
          {posting ? 'Posting…' : 'Post Update'}
        </button>
      </form>

      <div className="space-y-3">
        {updates.length === 0 ? <p className="text-sm" style={{ color: 'var(--muted)' }}>No updates yet.</p> : null}
        {updates.map((u) => (
          <div key={u._id} className="rounded-lg p-4" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
            <div className="flex items-start justify-between">
              <h3 className="text-sm font-medium" style={{ color: 'var(--ink)' }}>{u.title}</h3>
              {u.isPinned && <span className="text-[10px] px-1.5 py-0.5 rounded" style={{ background: 'var(--accent)', color: '#fff' }}>Pinned</span>}
            </div>
            <p className="mt-1 text-xs leading-relaxed whitespace-pre-wrap" style={{ color: 'var(--muted)' }}>{u.body}</p>
            <p className="mt-2 text-[11px]" style={{ color: 'var(--faint)' }}>{new Date(u.createdAt).toLocaleDateString('en-IN')} · {u.postedByName}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
