'use client';

import { createContext, useCallback, useContext, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { FormAlert } from '@/components/forms/FormAlert';
import { inputClassName } from '@/components/forms/Field';
import { ApiError, bff } from '@/lib/bff';

type Run = <T>(action: () => Promise<T>) => Promise<T>;
const Ctx = createContext<Run | null>(null);

/**
 * Sensitive actions (paying settlements, creating operators...) are refused by the API
 * with REAUTH_REQUIRED unless the password was re-entered in the last few minutes. This provider
 * catches that error, asks for the password, and retries the action once.
 */
export function ReauthProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ resolve: () => void; reject: (e: unknown) => void } | null>(null);

  const run: Run = useCallback(async (action) => {
    try {
      return await action();
    } catch (err) {
      if (!(err instanceof ApiError) || err.code !== 'REAUTH_REQUIRED') throw err;
      await new Promise<void>((resolve, reject) => {
        pending.current = { resolve, reject };
        setError(null);
        setPassword('');
        setOpen(true);
      });
      return action();
    }
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await bff('auth/reauth', { method: 'POST', body: { password } });
      setOpen(false);
      pending.current?.resolve();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not confirm your password.');
    } finally {
      setBusy(false);
    }
  }

  function cancel() {
    setOpen(false);
    pending.current?.reject(new ApiError(403, 'REAUTH_CANCELLED', 'Action cancelled.'));
  }

  return (
    <Ctx.Provider value={run}>
      {children}
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="reauth-title"
            onSubmit={submit}
            className="w-full max-w-sm space-y-3 rounded-xl bg-white p-5 shadow-lg"
          >
            <h2 id="reauth-title" className="font-semibold">
              Confirm it&apos;s you
            </h2>
            <p className="text-sm text-slate-600">This is a sensitive action. Enter your password to continue.</p>
            <FormAlert message={error} />
            <label htmlFor="reauth-password" className="block text-sm font-medium">
              Password
            </label>
            <input
              id="reauth-password"
              type="password"
              autoFocus
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputClassName}
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={cancel} className="rounded-md border border-slate-300 px-3 py-1.5 text-sm">
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || !password}
                className="rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60"
              >
                {busy ? 'Checking…' : 'Confirm'}
              </button>
            </div>
          </form>
        </div>
      )}
    </Ctx.Provider>
  );
}

export function useReauth(): Run {
  const run = useContext(Ctx);
  if (!run) throw new Error('useReauth must be used inside ReauthProvider');
  return run;
}
