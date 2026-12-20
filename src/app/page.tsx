'use client';

import { useRouter } from 'next/navigation';
import { useSession } from './session';
import { useEffect } from 'react';

export default function Home() {
  const { user, loading } = useSession();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    if (user) {
      router.replace('/dashboard');
    }
  }, [user, loading, router]);

  return (
    <div className="grid min-h-screen place-items-center" style={{ background: 'var(--canvas)' }}>
      <p className="text-sm" style={{ color: 'var(--muted)' }}>Loading…</p>
    </div>
  );
}
