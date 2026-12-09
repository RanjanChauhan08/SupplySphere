import type { Server } from 'node:http';
import { afterAll, beforeAll } from 'vitest';
import { API_PORT, TEST_ENV } from './env.js';

Object.assign(process.env, TEST_ENV);
let server: Server | null = null;

beforeAll(async () => {
  const { getRedis } = await import('../src/lib/redis.js');
  await getRedis().flushdb(); // clears rate-limit counters, caches and queues between files
  // A real listener so the provider sandbox can deliver webhooks to this test process.
  const { app } = await import('./helpers.js');
  await new Promise<void>((resolve) => {
    server = app.listen(API_PORT, '127.0.0.1', () => resolve());
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  const { closeQueues } = await import('../src/jobs/queues.js');
  const { closeRedis } = await import('../src/lib/redis.js');
  const { pool } = await import('../src/db/pool.js');
  await closeQueues();
  await closeRedis();
  await pool.end();
});
