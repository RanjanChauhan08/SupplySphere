import 'server-only';
import { NextResponse } from 'next/server';
import { ACCESS_COOKIE, REFRESH_COOKIE, REFRESH_MAX_AGE, cookieOptions } from './auth/session';

export const API_URL = () => process.env.API_URL ?? 'http://localhost:4000';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

/** Calls the Express API from the server. Times out instead of hanging the page. */
export async function callApi(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const { timeoutMs = 60_000, ...rest } = init; // generous: free hosting tiers can take ~1 min to wake
  return fetch(`${API_URL()}/api/v1${path}`, { ...rest, cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
}

export function setTokenCookies(res: NextResponse, t: TokenPair) {
  res.cookies.set(ACCESS_COOKIE, t.accessToken, cookieOptions(t.expiresIn));
  res.cookies.set(REFRESH_COOKIE, t.refreshToken, cookieOptions(REFRESH_MAX_AGE));
}

export function clearTokenCookies(res: NextResponse) {
  res.cookies.set(ACCESS_COOKIE, '', cookieOptions(0));
  res.cookies.set(REFRESH_COOKIE, '', cookieOptions(0));
}

/** Rotates the refresh token. Returns null when the session is over. */
export async function refreshTokens(refreshToken: string | undefined): Promise<TokenPair | 'race' | null> {
  if (!refreshToken) return null;
  try {
    const res = await callApi('/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
      timeoutMs: 5_000,
    });
    if (res.status === 409) return 'race'; // another tab refreshed first; its cookies win
    if (!res.ok) return null;
    return (await res.json()).data as TokenPair;
  } catch {
    return null;
  }
}

export const unavailable = () =>
  NextResponse.json(
    { error: { code: 'API_UNAVAILABLE', message: 'The server is not responding. Please try again shortly.' } },
    { status: 503 },
  );
