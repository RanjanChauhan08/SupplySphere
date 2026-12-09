import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';
import { redisEnabled } from '../config/env.js';
import { getRedis } from '../lib/redis.js';
import { logger } from '../lib/logger.js';

/**
 * Fixed-window limiter in Redis, so the limit holds across API instances. If Redis is down the request
 * is allowed and a warning is logged: availability of sign-in is preferred over strict limiting.
 */
const memory = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(opts: {
  name: string;
  max: number;
  windowSeconds: number;
  key: (req: Parameters<RequestHandler>[0]) => string;
}): RequestHandler {
  return async (req, res, next) => {
    const key = `rl:${opts.name}:${opts.key(req)}`;
    if (!redisEnabled) {
      // Inline mode (single instance, no Redis): same fixed window, kept in this process's memory.
      const now = Date.now();
      let w = memory.get(key);
      if (!w || w.resetAt <= now) memory.set(key, (w = { count: 0, resetAt: now + opts.windowSeconds * 1000 }));
      w.count++;
      if (memory.size > 50_000) for (const [k, v] of memory) if (v.resetAt <= now) memory.delete(k);
      if (w.count > opts.max) {
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil((w.resetAt - now) / 1000))));
        return next(new AppError(429, 'RATE_LIMITED', 'Too many attempts. Please wait and try again.'));
      }
      return next();
    }
    try {
      const redis = getRedis();
      if (redis.status !== 'ready' && redis.status !== 'connecting' && redis.status !== 'connect') throw new Error(`redis ${redis.status}`);
      const count = await redis.incr(key);
      if (count === 1) await redis.expire(key, opts.windowSeconds);
      if (count > opts.max) {
        const ttl = await redis.ttl(key);
        res.setHeader('Retry-After', String(Math.max(ttl, 1)));
        return next(new AppError(429, 'RATE_LIMITED', 'Too many attempts. Please wait and try again.'));
      }
    } catch (err) {
      logger.warn({ err: (err as Error).message, limiter: opts.name }, 'rate limiter unavailable; allowing request');
    }
    next();
  };
}
