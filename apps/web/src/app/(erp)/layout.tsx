import type { ReactNode } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { ROLES } from '@/lib/auth/roles';
import { requireRole } from '@/lib/auth/server-session';

export const dynamic = 'force-dynamic';

export default async function ErpLayout({ children }: { children: ReactNode }) {
  const session = await requireRole(...ROLES);
  return <AppShell session={session}>{children}</AppShell>;
}
