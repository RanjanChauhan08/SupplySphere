import type { RequestHandler } from 'express';
import { pool } from '../db/pool.js';
import { sha256 } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';

const KEY = /^[A-Za-z0-9_-]{8,100}$/;

/**
 * Optional Idempotency-Key support for create endpoints. Replaying the same key with the same body
 * returns the stored response instead of creating a duplicate; a different body is rejected.
 */
export const idempotent: RequestHandler = async (req, res, next) => {
  const key = req.header('idempotency-key');
  if (!key || !req.auth) return next();
  if (!KEY.test(key)) return next(new AppError(400, 'VALIDATION_ERROR', 'Idempotency-Key must be 8–100 letters, digits, - or _.'));

  const requestHash = sha256(`${req.method} ${req.originalUrl} ${JSON.stringify(req.body ?? {})}`);
  const inserted = await pool.query(
    `INSERT INTO idempotency_keys (user_id, key, request_hash) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING key`,
    [req.auth.userId, key, requestHash],
  );

  if (inserted.rowCount === 0) {
    const { rows } = await pool.query<{ request_hash: string; response_status: number | null; response_body: unknown }>(
      'SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE user_id = $1 AND key = $2',
      [req.auth.userId, key],
    );
    const stored = rows[0]!;
    if (stored.request_hash !== requestHash) {
      return next(new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request.'));
    }
    if (stored.response_status === null) {
      return next(new AppError(409, 'REQUEST_IN_PROGRESS', 'The original request is still being processed. Retry shortly.'));
    }
    res.setHeader('Idempotent-Replayed', 'true');
    res.status(stored.response_status).json(stored.response_body);
    return;
  }

  // Store the response once it is produced. Failed (5xx) attempts release the key so the client can retry.
  const originalJson = res.json.bind(res);
  res.json = (body: unknown) => {
    const status = res.statusCode;
    const save =
      status >= 500
        ? pool.query('DELETE FROM idempotency_keys WHERE user_id = $1 AND key = $2', [req.auth!.userId, key])
        : pool.query('UPDATE idempotency_keys SET response_status = $3, response_body = $4 WHERE user_id = $1 AND key = $2', [
            req.auth!.userId,
            key,
            status,
            JSON.stringify(body),
          ]);
    save.catch(() => undefined).finally(() => originalJson(body));
    return res;
  };
  next();
};
