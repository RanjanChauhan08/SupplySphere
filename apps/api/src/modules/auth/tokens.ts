import { SignJWT, jwtVerify } from 'jose';
import { env } from '../../config/env.js';
import { ROLES, type Role } from '../../lib/permissions.js';

const ISSUER = 'supplysphere-api';
const AUDIENCE = 'supplysphere';
const key = new TextEncoder().encode(env.JWT_ACCESS_SECRET);

export interface AccessClaims {
  userId: string;
  sessionId: string;
  email: string;
  name: string;
  /** For UI routing only. The API re-reads the role from the database before authorizing. */
  role: Role;
}

export async function signAccessToken(c: AccessClaims): Promise<string> {
  return new SignJWT({ sid: c.sessionId, email: c.email, name: c.name, role: c.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(c.userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${env.ACCESS_TOKEN_TTL_SECONDS}s`)
    .sign(key);
}

export async function verifyAccessToken(token: string): Promise<AccessClaims | null> {
  try {
    const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'], issuer: ISSUER, audience: AUDIENCE });
    if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string' || typeof payload.email !== 'string') return null;
    if (!ROLES.includes(payload.role as Role)) return null;
    return {
      userId: payload.sub,
      sessionId: payload.sid,
      email: payload.email,
      name: String(payload.name ?? ''),
      role: payload.role as Role,
    };
  } catch {
    return null;
  }
}
