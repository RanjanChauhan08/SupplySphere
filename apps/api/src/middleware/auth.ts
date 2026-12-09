import type { RequestHandler } from 'express';
import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import { AppError, forbidden, unauthenticated } from '../lib/errors.js';
import { can, type Permission, type Role } from '../lib/permissions.js';
import { verifyAccessToken } from '../modules/auth/tokens.js';

/**
 * Verifies the Bearer access token, that its session is still live and the user still enabled.
 * The role is re-read from the database on every request, so a demotion takes effect at once.
 */
export const authenticate: RequestHandler = async (req, _res, next) => {
  const header = req.header('authorization');
  const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
  if (!token) return next(unauthenticated());
  const claims = await verifyAccessToken(token);
  if (!claims) return next(unauthenticated('Your session has expired. Please sign in again.', 'TOKEN_INVALID'));

  const { rows } = await pool.query<{ revoked_at: Date | null; disabled_at: Date | null; role: Role; email: string; full_name: string }>(
    `SELECT s.revoked_at, u.disabled_at, u.role, u.email, u.full_name
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1 AND s.user_id = $2`,
    [claims.sessionId, claims.userId],
  );
  const row = rows[0];
  if (!row || row.revoked_at || row.disabled_at)
    return next(unauthenticated('Your session has ended. Please sign in again.', 'SESSION_REVOKED'));

  req.auth = { userId: claims.userId, sessionId: claims.sessionId, email: row.email, name: row.full_name, role: row.role };
  next();
};

/** Like authenticate, but anonymous requests continue. An invalid token is still rejected. */
export const optionalAuth: RequestHandler = async (req, res, next) => {
  if (!req.header('authorization')) return next();
  return authenticate(req, res, next);
};

export function requirePermission(permission: Permission): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth || !can(req.scope?.role ?? req.auth.role, permission)) return next(forbidden());
    next();
  };
}

/**
 * Sensitive actions (creating users, closing periods, paying vendors) need the password to
 * have been re-entered on this session within REAUTH_WINDOW_SECONDS.
 */
export const requireRecentReauth: RequestHandler = async (req, _res, next) => {
  const { rows } = await pool.query<{ fresh: boolean }>(
    `SELECT coalesce(reauth_at > now() - make_interval(secs => $2), false) AS fresh FROM sessions WHERE id = $1`,
    [req.auth!.sessionId, env.REAUTH_WINDOW_SECONDS],
  );
  if (!rows[0]?.fresh) return next(new AppError(403, 'REAUTH_REQUIRED', 'Please confirm your password to continue.'));
  next();
};
