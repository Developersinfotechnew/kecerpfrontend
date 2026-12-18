'use client';

import { useRouter } from 'next/navigation';
import { useSession } from './session';
import { useEffect } from 'react';

export default function Home() {
  const { user, loading } = useSession();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    if (user?.clientIds && user.clientIds.length > 0) {
      router.replace('/client-portal');
    } else if (user) {
      router.replace('/dashboard');
    }
  }, [user, loading, router]);

  return (
    <div className="grid min-h-screen place-items-center" style={{ background: 'var(--canvas)' }}>
      <p className="text-sm" style={{ color: 'var(--muted)' }}>Loading…</p>
    </div>
  );
}
