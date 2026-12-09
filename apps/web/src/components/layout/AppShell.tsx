import Link from 'next/link';
import type { ReactNode } from 'react';
import { LogoutButton } from '@/components/auth/LogoutButton';
import { ReauthProvider } from '@/components/providers/ReauthProvider';
import { SessionProvider } from '@/components/providers/SessionContext';
import { SimulatedBadge } from '@/components/ui/Badge';
import { ROLE_LABELS } from '@/lib/auth/roles';
import type { Session } from '@/lib/auth/session';
import { navFor } from '@/lib/navigation';
import { SideNav } from './SideNav';

/** Server component: the session is read on the server; only safe, non-secret fields reach the browser. */
export function AppShell({ session, children }: { session: Session; children: ReactNode }) {
  return (
    <SessionProvider value={{ userId: session.userId, name: session.name, role: session.role }}>
      <ReauthProvider>
        <div className="min-h-screen">
          <a
            href="#main"
            className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2"
          >
            Skip to main content
          </a>
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-3">
            <div className="flex items-center gap-3">
              <Link href="/" className="text-lg font-semibold">
                Supply<span className="text-indigo-600">Sphere</span>
              </Link>
              <span className="hidden text-sm text-slate-500 sm:inline">{ROLE_LABELS[session.role]}</span>
              <SimulatedBadge />
            </div>
            <div className="flex items-center gap-3 text-sm">
              <span>
                {session.name} <span className="text-slate-500">· {ROLE_LABELS[session.role]}</span>
              </span>
              <LogoutButton />
            </div>
          </header>
          <div className="md:flex">
            <aside className="border-b border-slate-200 bg-white md:min-h-[calc(100vh-57px)] md:w-60 md:border-b-0 md:border-r">
              <SideNav items={navFor(session.role)} />
            </aside>
            <main id="main" tabIndex={-1} className="min-w-0 flex-1 p-4 md:p-8">
              {children}
            </main>
          </div>
        </div>
      </ReauthProvider>
    </SessionProvider>
  );
}
