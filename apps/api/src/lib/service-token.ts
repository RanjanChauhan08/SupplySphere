import { SignJWT } from 'jose';
import { env } from '../config/env.js';

const key = new TextEncoder().encode(env.SERVICE_TOKEN_SECRET);

/** Short-lived token proving a request to the Python services comes from this API, scoped to the caller. */
export function signServiceToken(subject: string) {
  return new SignJWT({ scope: 'service:call' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('supplysphere-api')
    .setAudience('supplysphere-services')
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime('60s')
    .sign(key);
}
