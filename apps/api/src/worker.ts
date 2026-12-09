import { pool } from './db/pool.js';
import { startJobRunner } from './jobs/runner.js';
import { closeQueues } from './jobs/queues.js';
import { logger } from './lib/logger.js';
import { closeRedis } from './lib/redis.js';

const runner = await startJobRunner();
logger.info('worker started');

/** Graceful shutdown: stop taking work, let running jobs finish, then close connections. */
async function shutdown(signal: string) {
  logger.info({ signal }, 'worker shutting down');
  await runner.stop();
  await closeQueues();
  await closeRedis();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
