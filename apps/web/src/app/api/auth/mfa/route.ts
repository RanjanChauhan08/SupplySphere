import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { apiError, readJson } from '@/lib/http';
import { callApi, unavailable, type TokenPair } from '@/lib/upstream';
import { finishSignIn as finish } from '@/lib/auth/finish';

const schema = z.object({ challengeId: z.string().uuid(), code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code.') });

/** Step 2 of sign-in for MFA users: exchanges the one-time code for httpOnly session cookies. */
export async function POST(req: NextRequest) {
  const parsedBody = await readJson(req);
  if (!parsedBody.ok) return apiError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
  const parsed = schema.safeParse(parsedBody.body);
  if (!parsed.success) return apiError(400, 'VALIDATION_ERROR', 'Please check the highlighted fields.', parsed.error.flatten().fieldErrors);
  let upstream: Response;
  try {
    upstream = await callApi('/auth/mfa/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(parsed.data),
    });
  } catch {
    return unavailable();
  }
  const body = await upstream.json().catch(() => null);
  if (!upstream.ok)
    return NextResponse.json(body ?? { error: { code: 'UNKNOWN_ERROR', message: 'Something went wrong.' } }, { status: upstream.status });
  return finish(body.data as TokenPair);
}
