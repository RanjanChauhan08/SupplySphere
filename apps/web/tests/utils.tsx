import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { ReauthProvider } from '@/components/providers/ReauthProvider';
import { SessionProvider, type ClientSession } from '@/components/providers/SessionContext';

export function renderWithProviders(ui: ReactElement, session: Partial<ClientSession> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const value: ClientSession = { userId: 'user-1', name: 'Asha Kapoor', role: 'procurement_officer', ...session };
  return render(
    <QueryClientProvider client={qc}>
      <SessionProvider value={value}>
        <ReauthProvider>{ui}</ReauthProvider>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

type Handler = (init?: RequestInit) => { status: number; body?: unknown };

/** A fetch mock that answers by "METHOD /path" (query string ignored) and records every call. */
export function routeFetch(routes: Record<string, Handler>) {
  const calls: { key: string; init?: RequestInit }[] = [];
  const fn = async (url: string | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(url).split('?')[0]}`;
    calls.push({ key, init });
    const handler = routes[key];
    if (!handler) return { ok: false, status: 404, json: async () => ({ error: { code: 'NOT_FOUND', message: `no mock for ${key}` } }) };
    const { status, body } = handler(init);
    return { ok: status < 400, status, json: async () => body };
  };
  return Object.assign(fn, { calls });
}
