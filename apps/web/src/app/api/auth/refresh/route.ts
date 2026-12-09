import { NextResponse, type NextRequest } from 'next/server';
import { REFRESH_COOKIE, safeNext } from '@/lib/auth/session';
import { clearTokenCookies, refreshTokens, setTokenCookies } from '@/lib/upstream';

/** The middleware sends page requests here when the access token has expired. */
export async function GET(req: NextRequest) {
  const next = safeNext(req.nextUrl.searchParams.get('next'));
  const result = await refreshTokens(req.cookies.get(REFRESH_COOKIE)?.value);
  if (result === 'race') return NextResponse.redirect(new URL(next, req.url));
  if (!result) {
    const res = NextResponse.redirect(new URL('/login', req.url));
    clearTokenCookies(res);
    return res;
  }
  const res = NextResponse.redirect(new URL(next, req.url));
  setTokenCookies(res, result);
  return res;
}
