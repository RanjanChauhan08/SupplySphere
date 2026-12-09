import { NextResponse, type NextRequest } from 'next/server';
import { ACCESS_COOKIE, REFRESH_COOKIE } from '@/lib/auth/session';
import { callApi, clearTokenCookies } from '@/lib/upstream';

/** Revokes the session in the API, then clears the cookies even if the API could not be reached. */
export async function POST(req: NextRequest) {
  const access = req.cookies.get(ACCESS_COOKIE)?.value;
  const refreshToken = req.cookies.get(REFRESH_COOKIE)?.value;
  await callApi('/auth/logout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(access ? { Authorization: `Bearer ${access}` } : {}) },
    body: JSON.stringify(refreshToken ? { refreshToken } : {}),
    timeoutMs: 5_000,
  }).catch(() => undefined);
  const res = NextResponse.json({ data: { loggedOut: true } });
  clearTokenCookies(res);
  return res;
}
