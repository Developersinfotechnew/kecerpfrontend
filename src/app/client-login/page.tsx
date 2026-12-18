'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { auth } from '@/lib/services';
import { PasswordField } from '@/components/PasswordField';

export default function ClientLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await auth.login(email.trim(), password);
      router.replace('/client-portal');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen grid place-items-center px-4" style={{ background: 'var(--canvas)' }}>
      <div
        className="w-full max-w-sm rounded-xl p-7"
        style={{ background: 'var(--panel)', border: '1px solid var(--line)', boxShadow: '0 1px 3px rgba(15,23,41,.06)' }}
      >
        <div className="mb-6 flex items-center gap-3">
          <Image src="/images/logo/logo.png" alt="KEC" width={64} height={40} priority className="h-10 w-16 rounded object-contain" />
          <div>
            <h1 className="text-base font-semibold" style={{ color: 'var(--ink)' }}>Client Portal</h1>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>KEC Agritech</p>
          </div>
        </div>

        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <div>
            <label htmlFor="email" className="mb-1.5 block text-xs font-medium" style={{ color: 'var(--ink-3)' }}>Email</label>
            <input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-md px-3 py-2 text-sm" style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }} />
          </div>
          <PasswordField id="password" label="Password" required value={password} onChange={setPassword} />
          {error && <p role="alert" className="rounded-md px-3 py-2 text-xs" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}>{error}</p>}
          <button type="submit" disabled={busy}
            className="w-full rounded-md px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
            style={{ background: 'var(--accent)' }}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    </main>
  );
}
