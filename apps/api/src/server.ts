import { createApp } from './app.js';
import { env } from './config/env.js';
import { pool } from './db/pool.js';
import { ensureDatabase } from './db/ensure-database.js';
import { migrate } from './db/migrate.js';
import { seed } from './db/seed.js';
import { closeQueues } from './jobs/queues.js';
import { startJobRunner, type JobRunner } from './jobs/runner.js';
import { logger } from './lib/logger.js';
import { closeRedis } from './lib/redis.js';

// Hosts without a release step can migrate and seed at startup. The migration runner holds an
// advisory lock, so several instances starting together are safe.
if (env.DATABASE_ADMIN_URL) await ensureDatabase(env.DATABASE_URL, env.DATABASE_ADMIN_URL);
if (env.MIGRATE_ON_START) {
  const client = await pool.connect();
  try {
    await migrate(client, (m) => logger.info(m));
  } finally {
    client.release();
  }
}
if (env.SEED_DEMO_DATA) {
  await seed();
  logger.info('demo data seeded (synthetic)');
}

let runner: JobRunner | null = null;
if (env.RUN_JOBS_IN_API) runner = await startJobRunner();

const server = createApp().listen(env.PORT, () => logger.info({ port: env.PORT, appEnv: env.APP_ENV }, 'api listening'));
server.keepAliveTimeout = 65_000; // longer than the proxy's idle timeout

/** Graceful shutdown: stop accepting connections, finish in-flight requests, then close pools. */
async function shutdown(signal: string) {
  logger.info({ signal }, 'api shutting down');
  const force = setTimeout(() => process.exit(1), 15_000);
  force.unref();
  server.close(async () => {
    await runner?.stop();
    await closeQueues();
    await closeRedis();
    await pool.end();
    process.exit(0);
  });
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => logger.error({ err: (err as Error)?.message }, 'unhandled rejection'));
