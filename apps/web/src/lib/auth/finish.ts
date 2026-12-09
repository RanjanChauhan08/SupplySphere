import 'server-only';
import { NextResponse } from 'next/server';
import { apiError } from '@/lib/http';
import { setTokenCookies, type TokenPair } from '@/lib/upstream';
import { homeFor } from './roles';
import { verifyAccessToken } from './session';

/** Stores the tokens in httpOnly cookies and tells the browser where to go. */
export async function finishSignIn(tokens: TokenPair) {
  const session = await verifyAccessToken(tokens.accessToken);
  if (!session) return apiError(500, 'BAD_TOKEN', 'Sign-in failed. Please try again.');
  const res = NextResponse.json({ data: { role: session.role, redirectTo: homeFor(session.role) } });
  setTokenCookies(res, tokens);
  return res;
}
