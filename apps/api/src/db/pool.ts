import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';

// Return DATE columns as 'YYYY-MM-DD' strings instead of JS Dates shifted by the server's time zone.
pg.types.setTypeParser(1082, (v) => v);
// bigserial ids come back as strings; they fit safely in a JS number for this project's scale.
pg.types.setTypeParser(20, (v) => Number(v));

export const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 10_000,
});

pool.on('error', (err) => logger.error({ err: err.message }, 'idle database client error'));

/** Either the pool or a client inside a transaction. Repositories accept both. */
export type Db = Pick<pg.Pool, 'query'> | pg.PoolClient;
