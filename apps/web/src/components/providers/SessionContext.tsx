'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { Role } from '@/lib/auth/roles';

/** Non-secret session fields for client components. Tokens never reach the browser. */
export interface ClientSession {
  userId: string;
  name: string;
  role: Role;
}

const Ctx = createContext<ClientSession | null>(null);
export const SessionProvider = ({ value, children }: { value: ClientSession | null; children: ReactNode }) => (
  <Ctx.Provider value={value}>{children}</Ctx.Provider>
);
export function useSession(): ClientSession {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSession must be used inside SessionProvider');
  return s;
}

/** For pages anyone can open (the storefront): null when nobody is signed in. */
export const useOptionalSession = (): ClientSession | null => useContext(Ctx);
