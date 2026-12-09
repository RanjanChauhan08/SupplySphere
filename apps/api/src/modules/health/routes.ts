import { Router, type Request, type Response } from 'express';
import { pool } from '../../db/pool.js';
import { redisEnabled } from '../../config/env.js';
import { getRedis } from '../../lib/redis.js';
import { registry } from '../../lib/metrics.js';

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);

export const healthRoutes = Router();

/** Liveness: the process is up. Does not touch dependencies, so a database outage does not restart it. */
healthRoutes.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
});

/** Readiness: can this instance serve traffic right now? */
healthRoutes.get('/ready', async (_req: Request, res: Response) => {
  const checks: Record<string, 'ok' | 'fail' | 'disabled'> = {};
  if (!redisEnabled) checks.redis = 'disabled';
  await Promise.all([
    withTimeout(pool.query('SELECT 1'), 2_000).then(
      () => (checks.database = 'ok'),
      () => (checks.database = 'fail'),
    ),
    (redisEnabled ? withTimeout(getRedis().ping(), 2_000) : Promise.reject(new Error('disabled'))).then(
      () => (checks.redis = 'ok'),
      () => (checks.redis = redisEnabled ? 'fail' : 'disabled'),
    ),
  ]);
  // Redis only affects jobs, notifications and rate limiting; ERP work needs only PostgreSQL; the AI service is optional (degrades).
  const ready = checks.database === 'ok';
  res.status(ready ? 200 : 503).json({ status: ready ? (checks.redis === 'fail' ? 'degraded' : 'ready') : 'not_ready', checks });
});

healthRoutes.get('/metrics', async (_req: Request, res: Response) => {
  res.setHeader('Content-Type', registry.contentType);
  res.send(await registry.metrics());
});
