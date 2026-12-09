import pg from 'pg';
import { logger } from '../lib/logger.js';

/**
 * Creates the application database if it does not exist yet, by connecting to another database on the
 * same server (DATABASE_ADMIN_URL). Used when SupplySphere shares a PostgreSQL server with another app.
 * Idempotent and safe to run on every start.
 */
export async function ensureDatabase(databaseUrl: string, adminUrl: string) {
  const name = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) throw new Error('database name must be a plain lowercase identifier');
  const admin = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 10_000 });
  await admin.connect();
  try {
    const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (rowCount) return false;
    await admin.query(`CREATE DATABASE "${name}"`); // name validated above; identifiers cannot be parameters
    logger.info({ database: name }, 'created application database on the shared server');
    return true;
  } finally {
    await admin.end();
  }
}
