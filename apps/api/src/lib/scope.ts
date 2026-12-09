/**
 * Request scope. The role is read from the database on every request (never from the token), so a disabled account or a
 * role change takes effect immediately. Record-level rules: suppliers only see their own POs; operators only their warehouses.userId;
 * a foreign record is reported as 404, never 403, so identifiers cannot be probed.
 */
import type { RequestHandler } from 'express';
import { pool, type Db } from '../db/pool.js';
import { forbidden } from './errors.js';
import type { Role } from './permissions.js';

export interface Scope { userId: string; role: Role }

export async function loadScope(db: Db, userId: string): Promise<Scope> {
  const { rows } = await db.query('SELECT id, role FROM users WHERE id = $1 AND disabled_at IS NULL', [userId]);
  const r = rows[0];
  if (!r) throw forbidden('Unknown user.');
  return { userId: r.id, role: r.role };
}

export const withScope: RequestHandler = async (req, _res, next) => {
  try {
    req.scope = await loadScope(pool, req.auth!.userId);
    next();
  } catch (err) {
    next(err);
  }
};
