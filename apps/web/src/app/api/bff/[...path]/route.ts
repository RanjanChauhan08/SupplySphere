import { NextResponse, type NextRequest } from 'next/server';
import { ACCESS_COOKIE, REFRESH_COOKIE, verifyAccessToken } from '@/lib/auth/session';
import { API_URL, clearTokenCookies, refreshTokens, setTokenCookies, type TokenPair } from '@/lib/upstream';

const FORWARD_REQUEST_HEADERS = ['content-type', 'idempotency-key', 'if-match', 'x-request-id', 'x-file-name', 'x-session-key', 'accept'];
const FORWARD_RESPONSE_HEADERS = [
  'content-type',
  'content-disposition',
  'content-length',
  'etag',
  'x-request-id',
  'idempotent-replayed',
  'retry-after',
  'cache-control',
  'x-content-type-options',
  'x-cache',
];
const ALLOWED_PREFIXES = ['auth/reauth', 'me', 'warehouses', 'units', 'suppliers', 'items', 'exports', 'purchase-orders', 'goods-receipts', 'stock', 'stock-adjustments', 'batches', 'boms', 'work-orders', 'inspections', 'dispatches', 'planning', 'analytics', 'downtime', 'scan', 'audit', 'jobs'];
/** Nothing is public: every call carries the signed-in user's token. */
const PUBLIC_GET: string[] = [];

/**
 * Backend-for-frontend proxy: /api/bff/<path> → API /api/v1/<path> with the access token from the
 * httpOnly cookie. The browser never holds a token. Expired access tokens are refreshed here.
 */
async function proxy(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const path = (await params).path.join('/');
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p))) {
    return NextResponse.json({ error: { code: 'NOT_FOUND', message: 'Not found.' } }, { status: 404 });
  }

  // CSRF defence on top of SameSite=Lax cookies: state-changing calls must come from this site.
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const origin = req.headers.get('origin');
    if (!origin || new URL(origin).host !== req.headers.get('host')) {
      return NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Cross-site request blocked.' } }, { status: 403 });
    }
  }

  let access = req.cookies.get(ACCESS_COOKIE)?.value;
  let rotated: TokenPair | null = null;
  const session = await verifyAccessToken(access);
  const anonymousOk = req.method === 'GET' && PUBLIC_GET.some((p) => path.startsWith(p));
  const hasRefresh = Boolean(req.cookies.get(REFRESH_COOKIE)?.value);
  if (anonymousOk && !session && !hasRefresh) access = undefined;
  else if (!session || session.expiresAt - Date.now() < 30_000) {
    const result = await refreshTokens(req.cookies.get(REFRESH_COOKIE)?.value);
    if (result && result !== 'race') {
      rotated = result;
      access = result.accessToken;
    } else if (!session && anonymousOk) {
      access = undefined; // the session is over, but this page is public: continue as a guest
    } else if (!session) {
      const res = NextResponse.json(
        { error: { code: 'UNAUTHENTICATED', message: 'Your session has ended. Please sign in again.' } },
        { status: 401 },
      );
      if (result !== 'race') clearTokenCookies(res);
      return res;
    }
  }

  const headers = new Headers(access ? { Authorization: `Bearer ${access}` } : {});
  for (const h of FORWARD_REQUEST_HEADERS) {
    const v = req.headers.get(h);
    if (v) headers.set(h, v);
  }
  const target = `${API_URL()}/api/v1/${path}${req.nextUrl.search}`;
  const isStream = (req.headers.get('accept') ?? '').includes('text/event-stream');
  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: req.method,
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body,
      // @ts-expect-error -- Node fetch needs duplex for streamed request bodies (file uploads)
      duplex: 'half',
      cache: 'no-store',
      signal: isStream ? req.signal : AbortSignal.timeout(60_000),
    });
  } catch {
    return NextResponse.json(
      { error: { code: 'API_UNAVAILABLE', message: 'The server is not responding. Please try again shortly.' } },
      { status: 503 },
    );
  }

  const outHeaders = new Headers();
  for (const h of FORWARD_RESPONSE_HEADERS) {
    const v = upstream.headers.get(h);
    if (v) outHeaders.set(h, v);
  }
  if (isStream) outHeaders.set('X-Accel-Buffering', 'no');
  const res = new NextResponse(upstream.status === 204 ? null : upstream.body, { status: upstream.status, headers: outHeaders });
  if (rotated) setTokenCookies(res, rotated);
  return res;
}

export const GET = proxy;
export const POST = proxy;
export const PATCH = proxy;
export const PUT = proxy;
export const DELETE = proxy;
export const dynamic = 'force-dynamic';
