import bcrypt from 'bcryptjs';
import type pg from 'pg';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { recordAudit } from '../../lib/audit.js';
import { randomToken, sha256 } from '../../lib/crypto.js';
import { AppError, unauthenticated } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { createChallenge, verifyChallenge } from '../../lib/mfa.js';
import type { Role } from '../../lib/permissions.js';
import { signAccessToken } from './tokens.js';

const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10); // equal timing for unknown emails
export const REFRESH_RACE_GRACE_SECONDS = 30;
export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;

export interface ClientInfo {
  userAgent: string | null;
  ip: string | null;
  requestId: string;
}

interface UserRow {
  id: string;
  email: string;
  full_name: string;
  role: Role;
  password_hash: string;
  mfa_enabled: boolean;
  failed_logins: number;
  locked: boolean;
  disabled_at: Date | null;
}

const publicUser = (u: Pick<UserRow, 'id' | 'email' | 'full_name' | 'role' | 'mfa_enabled'>) => ({
  id: u.id,
  email: u.email,
  name: u.full_name,
  role: u.role,
  mfaEnabled: u.mfa_enabled,
});

async function findUser(db: Pick<pg.Pool, 'query'>, where: 'email' | 'id', value: string) {
  const { rows } = await db.query<UserRow>(
    `SELECT *, coalesce(locked_until > now(), false) AS locked FROM users WHERE ${where === 'email' ? 'email' : 'id'} = $1`,
    [value],
  );
  return rows[0] ?? null;
}

async function issueTokens(db: pg.PoolClient, user: UserRow, client: ClientInfo, method: string) {
  const { rows } = await db.query<{ id: string }>(
    'INSERT INTO sessions (user_id, user_agent, ip, reauth_at) VALUES ($1, $2, $3, now()) RETURNING id',
    [user.id, client.userAgent?.slice(0, 300) ?? null, client.ip],
  );
  const sessionId = rows[0]!.id;
  await recordAudit(
    db,
    { actorId: user.id, actorRole: user.role, requestId: client.requestId, ip: client.ip ?? undefined },
    {
      action: 'auth.login',
      entityType: 'session',
      entityId: sessionId,
      after: { method },
    },
  );
  return tokensFor(db, user, sessionId);
}

async function tokensFor(db: pg.PoolClient, user: UserRow, sessionId: string) {
  const refreshToken = randomToken(48);
  await db.query(`INSERT INTO refresh_tokens (session_id, token_hash, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))`, [
    sessionId,
    sha256(refreshToken),
    env.REFRESH_TOKEN_TTL_DAYS,
  ]);
  const accessToken = await signAccessToken({ userId: user.id, sessionId, email: user.email, name: user.full_name, role: user.role });
  return { accessToken, refreshToken, expiresIn: env.ACCESS_TOKEN_TTL_SECONDS, user: publicUser(user) };
}

export const authService = {
  async login(email: string, password: string, client: ClientInfo) {
    const user = await findUser(pool, 'email', email);
    const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
    if (user?.locked) throw new AppError(423, 'ACCOUNT_LOCKED', `Too many failed sign-ins. Try again in ${LOCK_MINUTES} minutes.`);
    if (!user || !ok || user.disabled_at) {
      if (user && !ok) {
        await withTransaction(async (db) => {
          const { rows } = await db.query<{ failed_logins: number }>(
            `UPDATE users SET failed_logins = failed_logins + 1,
               locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
             WHERE id = $1 RETURNING failed_logins`,
            [user.id, MAX_FAILED_LOGINS, LOCK_MINUTES],
          );
          if (rows[0]!.failed_logins >= MAX_FAILED_LOGINS)
            await recordAudit(
              db,
              { actorId: user.id, actorRole: user.role, requestId: client.requestId, ip: client.ip ?? undefined },
              {
                action: 'auth.locked',
                entityType: 'user',
                entityId: user.id,
              },
            );
        });
      }
      logger.info({ requestId: client.requestId, event: 'login_failed' }, 'login failed');
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
    }
    if (user.failed_logins > 0) await pool.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [user.id]);

    return withTransaction(async (db) => {
      if (user.mfa_enabled) {
        const challenge = await createChallenge(db, user.id, 'login', null, 'Sign-in attempt.');
        return { mfaRequired: true as const, ...challenge };
      }
      return issueTokens(db, user, client, 'password');
    });
  },

  /** Step 2 for MFA users: exchange the challenge and code for tokens. */
  async verifyMfa(challengeId: string, code: string, client: ClientInfo) {
    const outcome = await withTransaction(async (db) => {
      const result = await verifyChallenge(db, challengeId, code, 'login');
      if (!result.ok)
        return { error: new AppError(401, 'MFA_CODE_INCORRECT', 'The code is incorrect.', { attemptsLeft: result.attemptsLeft }) };
      const user = await findUser(db, 'id', result.userId);
      if (!user || user.disabled_at) return { error: unauthenticated('Please sign in again.') };
      return { tokens: await issueTokens(db, user, client, 'password+otp') };
    });
    if ('error' in outcome) throw outcome.error; // thrown after commit so the failed attempt is counted
    return outcome.tokens;
  },

  /** Re-entering the password unlocks sensitive actions on this session for a few minutes. */
  async reauthenticate(userId: string, sessionId: string, password: string, client: ClientInfo) {
    const user = await findUser(pool, 'id', userId);
    if (!user || !(await bcrypt.compare(password, user.password_hash)))
      throw new AppError(401, 'INVALID_CREDENTIALS', 'The password is incorrect.');
    await withTransaction(async (db) => {
      await db.query('UPDATE sessions SET reauth_at = now() WHERE id = $1', [sessionId]);
      await recordAudit(
        db,
        { actorId: userId, actorRole: user.role, requestId: client.requestId, ip: client.ip ?? undefined },
        {
          action: 'auth.reauthenticated',
          entityType: 'session',
          entityId: sessionId,
        },
      );
    });
    return { reauthenticatedUntil: new Date(Date.now() + env.REAUTH_WINDOW_SECONDS * 1000).toISOString() };
  },

  async changePassword(userId: string, sessionId: string, newPassword: string, client: ClientInfo) {
    const hash = await bcrypt.hash(newPassword, 12);
    return withTransaction(async (db) => {
      const { rows } = await db.query<{ role: string }>('UPDATE users SET password_hash = $2 WHERE id = $1 RETURNING role', [userId, hash]);
      const revoked = await db.query(
        `UPDATE sessions SET revoked_at = now(), revoke_reason = 'password_changed' WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`,
        [userId, sessionId],
      );
      await recordAudit(
        db,
        { actorId: userId, actorRole: rows[0]?.role, requestId: client.requestId, ip: client.ip ?? undefined },
        {
          action: 'auth.password_changed',
          entityType: 'user',
          entityId: userId,
          after: { otherSessionsRevoked: revoked.rowCount },
        },
      );
      return { otherSessionsRevoked: revoked.rowCount ?? 0 };
    });
  },

  /** Refresh-token rotation with reuse detection (a reused old token revokes the whole session). */
  async refresh(refreshToken: string, client: ClientInfo) {
    const outcome = await withTransaction(async (db) => {
      const { rows } = await db.query<{
        id: string;
        session_id: string;
        user_id: string;
        expires_at: Date;
        rotated_at: Date | null;
        revoked_at: Date | null;
      }>(
        `SELECT rt.id, rt.session_id, s.user_id, rt.expires_at, rt.rotated_at, s.revoked_at
           FROM refresh_tokens rt JOIN sessions s ON s.id = rt.session_id WHERE rt.token_hash = $1 FOR UPDATE OF rt`,
        [sha256(refreshToken)],
      );
      const row = rows[0];
      if (!row) return { error: unauthenticated('Please sign in again.', 'REFRESH_INVALID') };
      if (row.revoked_at) return { error: unauthenticated('Your session has ended. Please sign in again.', 'SESSION_REVOKED') };
      if (row.expires_at.getTime() < Date.now())
        return { error: unauthenticated('Your session has expired. Please sign in again.', 'REFRESH_EXPIRED') };
      if (row.rotated_at) {
        if ((Date.now() - row.rotated_at.getTime()) / 1000 <= REFRESH_RACE_GRACE_SECONDS)
          return { error: new AppError(409, 'REFRESH_ALREADY_ROTATED', 'This session was just refreshed by another request.') };
        await db.query(`UPDATE sessions SET revoked_at = now(), revoke_reason = 'refresh_token_reuse' WHERE id = $1`, [row.session_id]);
        await recordAudit(
          db,
          { actorId: row.user_id, requestId: client.requestId, ip: client.ip ?? undefined },
          {
            action: 'auth.refresh_token_reuse_detected',
            entityType: 'session',
            entityId: row.session_id,
          },
        );
        return { error: unauthenticated('Your session has ended. Please sign in again.', 'TOKEN_REUSED') };
      }
      const user = await findUser(db, 'id', row.user_id);
      if (!user || user.disabled_at) return { error: unauthenticated('Please sign in again.', 'REFRESH_INVALID') };
      await db.query('UPDATE refresh_tokens SET rotated_at = now() WHERE id = $1', [row.id]);
      return { tokens: await tokensFor(db, user, row.session_id) };
    });
    if ('error' in outcome) throw outcome.error;
    return outcome.tokens;
  },

  async logout(sessionId: string | undefined, refreshToken: string | undefined, client: ClientInfo) {
    await withTransaction(async (db) => {
      let sid = sessionId;
      let userId: string | null = null;
      if (!sid && refreshToken) {
        const { rows } = await db.query<{ session_id: string; user_id: string }>(
          'SELECT rt.session_id, s.user_id FROM refresh_tokens rt JOIN sessions s ON s.id = rt.session_id WHERE rt.token_hash = $1',
          [sha256(refreshToken)],
        );
        sid = rows[0]?.session_id;
        userId = rows[0]?.user_id ?? null;
      }
      if (!sid) return;
      const res = await db.query(
        `UPDATE sessions SET revoked_at = now(), revoke_reason = 'logout' WHERE id = $1 AND revoked_at IS NULL RETURNING user_id`,
        [sid],
      );
      if (res.rowCount)
        await recordAudit(
          db,
          { actorId: userId ?? res.rows[0].user_id, requestId: client.requestId, ip: client.ip ?? undefined },
          {
            action: 'auth.logout',
            entityType: 'session',
            entityId: sid,
          },
        );
    });
  },

  async logoutAll(userId: string, client: ClientInfo) {
    return withTransaction(async (db) => {
      const res = await db.query(
        `UPDATE sessions SET revoked_at = now(), revoke_reason = 'logout_all' WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId],
      );
      await recordAudit(
        db,
        { actorId: userId, requestId: client.requestId, ip: client.ip ?? undefined },
        {
          action: 'auth.logout_all',
          entityType: 'user',
          entityId: userId,
          after: { revokedSessions: res.rowCount },
        },
      );
      return res.rowCount ?? 0;
    });
  },

  async me(userId: string) {
    const user = await findUser(pool, 'id', userId);
    if (!user) throw unauthenticated();
    return publicUser(user);
  },
};
