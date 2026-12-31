'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { PasswordField } from '@/components/PasswordField';
import { auth } from '@/lib/services';
import Image from 'next/image';

/**
 * Reset password via a single OTP delivered to both email and phone.
 *
 * Two stages on one screen:
 *   1. request  — enter the account email, the same 6-digit code is sent to
 *                 the email and the registered phone.
 *   2. verify   — enter that code plus a new password. On success every other
 *                 session for the account is killed.
 *
 * The screen never reveals which emails exist: a valid-but-unknown email and
 * a known one both read "a code has been sent", so the form is not an
 * enumeration oracle.
 */
type Stage = 'request' | 'verify';

export default function ResetPasswordPage() {
  const router = useRouter();

  const [stage, setStage] = useState<Stage>('request');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  /** Present only when the backend has no transport configured (dev). */
  const [devOtp, setDevOtp] = useState<string | null>(null);

  async function onRequest(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await auth.resetRequest(email.trim());
      setSentTo(email.trim());
      setDevOtp(res.devOtp ?? null);
      setStage('verify');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send the code');
    } finally {
      setBusy(false);
    }
  }

  async function onVerify(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);

    if (password !== confirm) {
      setError('The two passwords do not match');
      return;
    }

    setBusy(true);
    try {
      await auth.resetVerify(sentTo ?? email.trim(), code.trim(), password);
      router.replace('/login?reset=1');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reset the password');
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
          <Image
            src="/images/logo/logo.png"
            alt="KEC Agritech logo"
            width={80}
            height={50}
            priority
            className="h-[50px] w-[80px] rounded-md object-contain"
          />
          <div>
            <h1 className="m-0 text-[17px] font-semibold" style={{ color: 'var(--ink)' }}>
              Reset password
            </h1>
            <p className="mt-0.5 text-[12.5px]" style={{ color: 'var(--muted)' }}>
              One code, sent to your email and phone
            </p>
          </div>
        </div>

        {stage === 'request' ? (
          <form onSubmit={onRequest} className="space-y-4" noValidate>
            <div>
              <label htmlFor="reset-email" className="mb-1.5 block text-[13px] font-medium" style={{ color: 'var(--ink-3)' }}>
                Email
              </label>
              <input
                id="reset-email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                className="w-full rounded-md px-3 py-2 text-[14px]"
                style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
              />
            </div>

            {error ? (
              <p role="alert" className="rounded-md px-3 py-2 text-[13px]" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}>
                {error}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={busy || email.trim() === ''}
              className="w-full rounded-md px-4 py-2.5 text-[14px] font-semibold text-white transition-colors disabled:opacity-60"
              style={{ background: 'var(--accent)' }}
            >
              {busy ? 'Sending code…' : 'Send code'}
            </button>
          </form>
        ) : null}

        {stage === 'verify' ? (
          <form onSubmit={onVerify} className="space-y-4" noValidate>
            <p className="m-0 text-[13px]" style={{ color: 'var(--muted)' }}>
              Enter the 6-digit code we sent to <strong style={{ color: 'var(--ink)' }}>{sentTo}</strong> by email and SMS.
            </p>

            {devOtp ? (
              <p className="rounded-md px-3 py-2 text-[13px]" style={{ background: 'var(--ok-soft)', color: 'var(--ok)' }}>
                Development echo: your code is <strong className="num" style={{ letterSpacing: 2 }}>{devOtp}</strong> (no delivery service configured).
              </p>
            ) : null}

            <div>
              <label htmlFor="reset-code" className="mb-1.5 block text-[13px] font-medium" style={{ color: 'var(--ink-3)' }}>
                Code
              </label>
              <input
                id="reset-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                required
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, ''))}
                className="w-full rounded-md px-3 py-2 text-[18px] tracking-[0.4em]"
                style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)' }}
              />
            </div>

            <PasswordField
              id="new-password"
              label="New password"
              autoComplete="new-password"
              required
              value={password}
              onChange={setPassword}
            />

            <PasswordField
              id="confirm-password"
              label="Confirm new password"
              autoComplete="new-password"
              required
              value={confirm}
              onChange={setConfirm}
            />

            {error ? (
              <p role="alert" className="rounded-md px-3 py-2 text-[13px]" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}>
                {error}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-md px-4 py-2.5 text-[14px] font-semibold text-white transition-colors disabled:opacity-60"
              style={{ background: 'var(--accent)' }}
            >
              {busy ? 'Resetting…' : 'Reset password'}
            </button>

            <button
              type="button"
              onClick={() => setStage('request')}
              className="w-full rounded-md px-4 py-2 text-[13px]"
              style={{ border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--ink-3)' }}
            >
              Use a different email
            </button>
          </form>
        ) : null}

        <p className="mt-5 text-center text-[11.5px]" style={{ color: 'var(--faint)' }}>
          <button
            type="button"
            onClick={() => router.replace('/login')}
            style={{ color: 'var(--accent)', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
          >
            Back to sign in
          </button>
        </p>
      </div>
    </main>
  );
}
