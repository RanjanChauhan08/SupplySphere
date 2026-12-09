import { NextResponse, type NextRequest } from 'next/server';
import { ACCESS_COOKIE, REFRESH_COOKIE, verifyAccessToken } from '@/lib/auth/session';
import { canAccess, homeFor, isProtectedPath } from '@/lib/auth/roles';

export async function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const session = await verifyAccessToken(req.cookies.get(ACCESS_COOKIE)?.value);
  const hasRefresh = Boolean(req.cookies.get(REFRESH_COOKIE)?.value);

  if (pathname === '/') return NextResponse.redirect(new URL(session ? homeFor(session.role) : '/login', req.url)); // each role has its own home; never send everyone to /dashboard
  if (pathname === '/login' || pathname === '/register')
    return session ? NextResponse.redirect(new URL(homeFor(session.role), req.url)) : NextResponse.next();
  if (!isProtectedPath(pathname)) return NextResponse.next();
  if (!session) {
    if (hasRefresh) {
      const url = new URL('/api/auth/refresh', req.url);
      url.searchParams.set('next', `${pathname}${search}`);
      return NextResponse.redirect(url);
    }
    const login = new URL('/login', req.url);
    login.searchParams.set('next', `${pathname}${search}`);
    return NextResponse.redirect(login);
  }
  if (!canAccess(session.role, pathname)) return NextResponse.redirect(new URL('/forbidden', req.url));
  return NextResponse.next();
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico|api/).*)'] };
