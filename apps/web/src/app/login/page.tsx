import Link from 'next/link';
import { Suspense } from 'react';
import { LoginForm } from '@/components/auth/LoginForm';
import { SimulatedBadge } from '@/components/ui/Badge';
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from '@/lib/demo-accounts';

export const dynamic = 'force-dynamic';

export default function LoginPage() {
  const showDemo = process.env.SHOW_DEMO_ACCOUNTS === 'true';
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center p-6">
      <div className="mb-6 text-center">
        <Link href="/" className="text-2xl font-bold">
          Supply<span className="text-indigo-600">Sphere</span>
        </Link>
        <p className="mt-1 text-sm text-slate-600">Procurement, warehouse, production and quality (synthetic data)</p>
        <div className="mt-3">
          <SimulatedBadge />
        </div>
      </div>
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <Suspense>
          <LoginForm />
        </Suspense>
      </div>
      {showDemo && (
        <section className="mt-6 rounded-xl border border-slate-200 bg-white p-4 text-sm" aria-label="Demo accounts">
          <h2 className="font-medium">Demo accounts (synthetic data)</h2>
          <p className="text-slate-600">
            Password for all: <code>{DEMO_PASSWORD}</code>. The administrator account asks for a one-time code, shown on screen in demo mode.
          </p>
          <ul className="mt-2 space-y-1">
            {DEMO_ACCOUNTS.map((a) => (
              <li key={a.email} className="flex justify-between gap-2">
                <code>{a.email}</code>
                <span className="text-slate-500">{a.role}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
