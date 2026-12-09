import type { Response } from 'express';
import type { Db } from '../db/pool.js';
import { decodeCursor, paginate } from './pagination.js';
import { sendPage } from './http.js';

/**
 * Keyset-paginated list: `sql` is a SELECT whose WHERE clause is already open (ends with a condition),
 * `alias` the table alias with created_at and id. Newest first; stable while rows are added.
 */
export async function sendList(res: Response, db: Db, sql: string, params: unknown[], alias: string, q: { limit: number; cursor?: string }) {
  const c = decodeCursor(q.cursor);
  const n = params.length;
  const text = `${sql}${c ? ` AND (${alias}.created_at, ${alias}.id::text) < ($${n + 1}::timestamptz, $${n + 2})` : ''}
    ORDER BY ${alias}.created_at DESC, ${alias}.id::text DESC LIMIT ${q.limit + 1}`;
  const { rows } = await db.query(text.replace(/^SELECT /, `SELECT ${alias}.created_at::text AS cursor_ts, `), c ? [...params, c.createdAt, c.id] : params);
  const page = paginate(rows, q.limit);
  sendPage(res, page.items, page.nextCursor);
}
