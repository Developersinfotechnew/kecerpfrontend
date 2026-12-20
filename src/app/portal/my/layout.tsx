'use client';

import { useSession } from '@/app/session';

export default function ClientLayout({ children }: { children: React.ReactNode }) {
  const { user, logout } = useSession();

  return (
    <div className="min-h-screen grid grid-cols-1 lg:grid-cols-[220px_1fr]">
      <aside className="flex flex-col lg:sticky lg:top-0 lg:h-screen lg:overflow-y-auto" style={{ background: '#0f172a', color: '#e2e8f0' }}>
        <div className="px-4 pt-5 pb-3" style={{ borderBottom: '1px solid rgba(255,255,255,.08)' }}>
          <div className="flex items-center gap-2">
            <div className="h-9 w-9 rounded flex items-center justify-center text-lg font-bold text-white" style={{ background: '#6366f1' }}>K</div>
            <div>
              <h1 className="text-sm font-semibold text-white">Client Portal</h1>
              <p className="text-[10px]" style={{ color: '#94a3b8' }}>KEC Agritech</p>
            </div>
          </div>
        </div>
        <nav className="flex-1 px-3 pt-4 pb-6" aria-label="Client menu">
          <NavLink href="/portal/my" label="Dashboard" icon="◉" />
          <NavLink href="/portal/my/updates" label="Updates" icon="📋" />
          <NavLink href="/portal/my/gallery" label="Site Gallery" icon="📷" />
          <NavLink href="/portal/my/approvals" label="Approvals" icon="✓" />
        </nav>
        <div className="mt-auto border-t px-3 pt-3 pb-4" style={{ borderColor: 'rgba(255,255,255,.08)' }}>
          <p className="px-3 text-[11px] truncate" style={{ color: '#94a3b8' }}>{user?.email}</p>
          <button onClick={logout} className="mt-2 w-full rounded-md px-3 py-1.5 text-left text-xs" style={{ color: '#94a3b8', border: '1px solid rgba(255,255,255,.08)' }}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="mx-auto w-full max-w-5xl flex-1 px-6 pt-6 pb-14">{children}</main>
    </div>
  );
}

function NavLink({ href, label, icon }: { href: string; label: string; icon: string }) {
  return (
    <a href={href} className="mb-1 flex items-center gap-2.5 rounded-md px-3 py-2 text-[13px] no-underline" style={{ background: 'transparent', color: '#cbd5e1' }}>
      <span className="text-base">{icon}</span>
      <span>{label}</span>
    </a>
  );
}
