/**
 * Simulated multi-factor authentication: a 6-digit one-time code "sent" by email through the sandbox
 * channel (Mailpit locally). Only an HMAC of the code is stored; codes expire after 5 minutes and allow 5 attempts.
 * With MFA_DEV_ECHO=true (demo/test only) the code is also returned in the API response.
 */
import { randomInt } from 'node:crypto';
import { env } from '../config/env.js';
import type { Db } from '../db/pool.js';
import { hmacSha256, safeEqual } from './crypto.js';
import { AppError } from './errors.js';
import { queueNotification } from './notify.js';

const TTL_SECONDS = 300;
const MAX_ATTEMPTS = 5;
export type MfaPurpose = 'login';

const hashCode = (challengeId: string, code: string) => hmacSha256(env.JWT_ACCESS_SECRET, `${challengeId}:${code}`);

export async function createChallenge(db: Db, userId: string, purpose: MfaPurpose, targetId: string | null, message: string) {
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO mfa_challenges (user_id, purpose, target_id, code_hash, expires_at)
     VALUES ($1, $2, $3, 'pending', now() + make_interval(secs => $4)) RETURNING id`,
    [userId, purpose, targetId, TTL_SECONDS],
  );
  const id = rows[0]!.id;
  await db.query('UPDATE mfa_challenges SET code_hash = $2 WHERE id = $1', [id, hashCode(id, code)]);
  await queueNotification(db, {
    userId,
    template: `mfa.${purpose}`,
    subject: 'SupplySphere sign-in code',
    body: `${message} Your SupplySphere code is ${code}. It expires in 5 minutes. (Sandbox email)`,
    dedupeKey: `mfa:${id}`,
  });
  return { challengeId: id, channel: 'email' as const, expiresInSeconds: TTL_SECONDS, ...(env.MFA_DEV_ECHO ? { devCode: code } : {}) };
}

/** Verifies and consumes a code. Locks the challenge row so two concurrent submissions cannot both succeed. */
export async function verifyChallenge(db: Db, challengeId: string, code: string, purpose: MfaPurpose, userId?: string) {
  const { rows } = await db.query<{
    id: string;
    user_id: string;
    purpose: string;
    target_id: string | null;
    code_hash: string;
    attempts: number;
    expired: boolean;
    consumed_at: Date | null;
  }>(`SELECT *, expires_at < now() AS expired FROM mfa_challenges WHERE id = $1 FOR UPDATE`, [challengeId]);
  const c = rows[0];
  if (!c || c.purpose !== purpose || (userId && c.user_id !== userId))
    throw new AppError(400, 'MFA_INVALID', 'This verification request is not valid. Start again.');
  if (c.consumed_at) throw new AppError(400, 'MFA_ALREADY_USED', 'This code was already used.');
  if (c.expired) throw new AppError(400, 'MFA_EXPIRED', 'The code has expired. Request a new one.');
  if (c.attempts >= MAX_ATTEMPTS) throw new AppError(429, 'MFA_TOO_MANY_ATTEMPTS', 'Too many wrong codes. Request a new one.');
  if (!/^\d{6}$/.test(code) || !safeEqual(hashCode(c.id, code), c.code_hash)) {
    await db.query('UPDATE mfa_challenges SET attempts = attempts + 1 WHERE id = $1', [c.id]);
    return { ok: false as const, attemptsLeft: MAX_ATTEMPTS - c.attempts - 1 };
  }
  await db.query('UPDATE mfa_challenges SET consumed_at = now() WHERE id = $1', [c.id]);
  return { ok: true as const, userId: c.user_id, targetId: c.target_id };
}
