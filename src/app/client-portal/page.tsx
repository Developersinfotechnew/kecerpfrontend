'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { clientPortal } from '@/lib/client-api';
import type { ClientUpdate, ClientGalleryImage, ClientApproval } from '@/lib/client-api';

export default function ClientDashboard() {
  const [updates, setUpdates] = useState<ClientUpdate[]>([]);
  const [gallery, setGallery] = useState<ClientGalleryImage[]>([]);
  const [approvals, setApprovals] = useState<ClientApproval[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([
      clientPortal.updates().catch(() => [] as ClientUpdate[]),
      clientPortal.gallery().catch(() => [] as ClientGalleryImage[]),
      clientPortal.approvals().catch(() => [] as ClientApproval[]),
    ]).then(([u, g, a]) => { setUpdates(u); setGallery(g); setApprovals(a); setLoading(false); });
  }, []);

  if (loading) {
    return <div className="grid min-h-[300px] place-items-center"><p className="text-sm" style={{ color: 'var(--muted)' }}>Loading…</p></div>;
  }

  const pending = approvals.filter(a => a.status === 'pending').length;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-xl font-semibold" style={{ color: 'var(--ink)' }}>Welcome to your Client Portal</h1>
        <p className="mt-1 text-sm" style={{ color: 'var(--muted)' }}>Project updates, approvals, and site images in one place.</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Updates" value={updates.length} href="/client-portal/updates" color="#6366f1" />
        <StatCard label="Site Images" value={gallery.length} href="/client-portal/gallery" color="#10b981" />
        <StatCard label="Pending Approvals" value={pending} href="/client-portal/approvals" color={pending > 0 ? '#f59e0b' : '#6366f1'} />
      </div>

      <section>
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold" style={{ color: 'var(--ink)' }}>Recent Updates</h2>
          <Link href="/client-portal/updates" className="text-xs" style={{ color: 'var(--accent)' }}>View all →</Link>
        </div>
        {updates.length === 0 ? (
          <p className="mt-3 text-sm" style={{ color: 'var(--muted)' }}>No updates yet.</p>
        ) : (
          <div className="mt-3 space-y-3">
            {updates.slice(0, 5).map((u) => (
              <div key={u._id} className="rounded-lg p-4" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
                <div className="flex items-start justify-between">
                  <h3 className="text-sm font-medium" style={{ color: 'var(--ink)' }}>{u.title}</h3>
                  {u.isPinned && <span className="text-[10px] px-1.5 py-0.5 rounded" style={{ background: 'var(--accent)', color: '#fff' }}>Pinned</span>}
                </div>
                <p className="mt-1 text-xs leading-relaxed line-clamp-2" style={{ color: 'var(--muted)' }}>{u.body}</p>
                <p className="mt-2 text-[11px]" style={{ color: 'var(--faint)' }}>{new Date(u.createdAt).toLocaleDateString('en-IN')} · {u.postedByName}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function StatCard({ label, value, href, color }: { label: string; value: number; href: string; color: string }) {
  return (
    <Link href={href} className="block rounded-lg p-4 no-underline" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
      <div className="text-2xl font-bold" style={{ color }}>{value}</div>
      <div className="text-xs" style={{ color: 'var(--muted)' }}>{label}</div>
    </Link>
  );
}
