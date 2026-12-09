import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { httpRequestDuration } from '../lib/metrics.js';

const SAFE_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** Accepts a caller's X-Request-Id when it looks safe, otherwise makes one. Echoed back on every response. */
export const requestContext: RequestHandler = (req, res, next) => {
  const incoming = req.header('x-request-id');
  req.requestId = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
  req.valid = {};
  res.setHeader('X-Request-Id', req.requestId);
  const end = httpRequestDuration.startTimer();
  res.on('finish', () => {
    const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : 'unmatched';
    end({ method: req.method, route, status: String(res.statusCode) });
  });
  next();
};
