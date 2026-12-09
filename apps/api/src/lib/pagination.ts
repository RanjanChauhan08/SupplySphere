import { z } from 'zod';
import { badRequest } from './errors.js';

/** Keyset pagination: the cursor encodes the last row's sort key, so pages stay stable while data changes. */
export const pageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(200).optional(),
});

export interface Cursor {
  createdAt: string;
  id: string;
}

export function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify(c)).toString('base64url');
}

export function decodeCursor(raw: string | undefined): Cursor | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (typeof value?.createdAt === 'string' && typeof value?.id === 'string') return value;
  } catch {
    /* fall through */
  }
  throw badRequest('Invalid pagination cursor.', { cursor: ['Invalid cursor.'] });
}

/**
 * Takes limit+1 rows and returns the page plus the next cursor.
 * Queries should also select `created_at::text AS cursor_ts`: PostgreSQL keeps microseconds but a JS
 * Date keeps milliseconds, and a millisecond cursor silently skips rows that share a timestamp
 * (e.g. several audit events written in one transaction).
 */
export function paginate<T extends { created_at: Date | string; id: string | number; cursor_ts?: string }>(rows: T[], limit: number) {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];
  const nextCursor =
    hasMore && last ? encodeCursor({ createdAt: last.cursor_ts ?? new Date(last.created_at).toISOString(), id: String(last.id) }) : null;
  return { items: items.map(({ cursor_ts: _c, ...rest }) => rest as unknown as T), nextCursor };
}
