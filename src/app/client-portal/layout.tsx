'use client';

import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import { useSession } from '../session';

const NAV = [
  { href: '/client-portal', label: 'Dashboard', icon: '◉' },
  { href: '/client-portal/updates', label: 'Updates', icon: '📋' },
  { href: '/client-portal/gallery', label: 'Site Gallery', icon: '📷' },
  { href: '/client-portal/approvals', label: 'Approvals', icon: '✓' },
];

export default function ClientPortalLayout({ children }: { children: React.ReactNode }) {
  const { user, logout } = useSession();
  const pathname = usePathname();
  const router = useRouter();

  if (!user) return null;

  const initials = user.name.split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase();

  return (
    <div className="min-h-screen grid grid-cols-1 lg:grid-cols-[220px_1fr]">
      <aside className="no-print flex flex-col lg:sticky lg:top-0 lg:h-screen lg:overflow-y-auto" style={{ background: '#0f172a', color: '#e2e8f0' }}>
        <div className="px-4 pt-4 pb-3" style={{ borderBottom: '1px solid rgba(255,255,255,.08)' }}>
          <div className="flex items-center gap-2">
            <Image src="/images/logo/logo.png" alt="KEC" width={56} height={36} className="h-9 w-14 rounded object-contain" />
            <div>
              <h1 className="text-sm font-semibold text-white">Client Portal</h1>
              <p className="text-[10px]" style={{ color: '#94a3b8' }}>KEC Agritech</p>
            </div>
          </div>
        </div>
        <nav className="flex-1 px-3 pt-4 pb-6" aria-label="Client menu">
          {NAV.map((item) => {
            const active = pathname === item.href || (item.href !== '/client-portal' && pathname.startsWith(item.href));
            return (
              <Link key={item.href} href={item.href}
                className="mb-1 flex items-center gap-2.5 rounded-md px-3 py-2 text-[13px] no-underline"
                style={{ background: active ? 'rgba(255,255,255,.08)' : 'transparent', color: active ? '#fff' : '#cbd5e1' }}>
                <span className="text-base">{item.icon}</span>
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto border-t px-3 pt-3 pb-4" style={{ borderColor: 'rgba(255,255,255,.08)' }}>
          <div className="flex items-center gap-2.5 rounded-md px-3 py-2">
            <div className="grid h-7 w-7 place-items-center rounded-full text-[10px] font-bold text-white" style={{ background: '#6366f1' }}>{initials}</div>
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-white">{user.name}</div>
              <div className="text-[10px]" style={{ color: '#94a3b8' }}>{user.email}</div>
            </div>
          </div>
          <button onClick={() => { void logout(); router.replace('/client-login'); }}
            className="mt-2 w-full rounded-md px-3 py-1.5 text-left text-xs" style={{ color: '#94a3b8', border: '1px solid rgba(255,255,255,.08)' }}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="mx-auto w-full max-w-5xl flex-1 px-6 pt-6 pb-14">{children}</main>
    </div>
  );
}
