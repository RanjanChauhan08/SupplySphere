/**
 * Rebuilds the database from scratch: drop everything, run all migrations, load the demo seed.
 * For local development and end-to-end tests only; it refuses to run in production.
 */
import { env, redisEnabled } from '../config/env.js';
import { ensureDatabase } from './ensure-database.js';
import { migrate } from './migrate.js';
import { pool } from './pool.js';
import { seed } from './seed.js';
import { closeQueues, getQueue, QUEUES } from '../jobs/queues.js';
import { closeRedis } from '../lib/redis.js';

if (env.NODE_ENV === 'production') {
  console.error('db:reset refuses to run with NODE_ENV=production');
  process.exit(1);
}
// Create the database on first use (e.g. a fresh E2E database), via the server's default database.
await ensureDatabase(env.DATABASE_URL, env.DATABASE_ADMIN_URL ?? env.DATABASE_URL.replace(/\/[^/?]+(\?|$)/, '/postgres$1'));
const client = await pool.connect();
try {
  await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(client, (m) => console.log(m));
} finally {
  client.release();
}
await seed();
// Old jobs would refer to rows that no longer exist.
if (redisEnabled) for (const name of Object.values(QUEUES)) await getQueue(name).obliterate({ force: true });
console.log('database and job queues reset with demo data');
await closeQueues();
await closeRedis();
await pool.end();
