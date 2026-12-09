import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from './logger.js';

let client: Redis | null = null;

/** Shared connection for commands (rate limits, publishing). BullMQ and subscribers open their own. */
export function getRedis(): Redis {
  if (!client) {
    client = new Redis(env.REDIS_URL!, { maxRetriesPerRequest: 2, connectTimeout: 2_000 });
    client.on('error', (err) => logger.warn({ err: err.message }, 'redis error'));
  }
  return client;
}

export function newRedisConnection(): Redis {
  // BullMQ requires maxRetriesPerRequest: null on its connections.
  return new Redis(env.REDIS_URL!, { maxRetriesPerRequest: null });
}

export async function closeRedis() {
  if (client) {
    await client.quit().catch(() => undefined);
    client = null;
  }
}
