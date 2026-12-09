import type pg from 'pg';
import { logger } from '../lib/logger.js';
import { pool } from './pool.js';

const hooks = new WeakMap<object, (() => Promise<unknown> | unknown)[]>();

/** Runs fn inside one transaction: everything commits together or nothing does. */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  hooks.set(client, []);
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    const after = hooks.get(client) ?? [];
    hooks.delete(client);
    for (const h of after)
      await Promise.resolve(h()).catch((err) => logger.warn({ err: (err as Error).message }, 'after-commit hook failed'));
    return result;
  } catch (err) {
    hooks.delete(client);
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Runs `fn` once the surrounding transaction has COMMITTED (immediately when `db` is not in one).
 * Used for cache invalidation: bumping the catalog version before commit lets a concurrent search
 * re-cache the old rows under the new version (incident INC-2, stale stock).
 */
export function afterCommit(db: unknown, fn: () => Promise<unknown> | unknown) {
  const list = db && typeof db === 'object' ? hooks.get(db) : undefined;
  if (list) list.push(fn);
  else void Promise.resolve(fn()).catch((err) => logger.warn({ err: (err as Error).message }, 'after-commit hook failed'));
}
