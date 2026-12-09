import { NextResponse, type NextRequest } from 'next/server';
import { loginSchema } from '@/lib/validation/schemas';
import { finishSignIn as finish } from '@/lib/auth/finish';
import { apiError, readJson } from '@/lib/http';
import { callApi, unavailable, type TokenPair } from '@/lib/upstream';

/**
 * Step 1 of sign-in. Customers get httpOnly cookies straight away. Staff get an MFA challenge back
 * (no tokens yet) and finish at /api/auth/mfa.
 */
export async function POST(req: NextRequest) {
  const parsedBody = await readJson(req);
  if (!parsedBody.ok) return apiError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
  const parsed = loginSchema.safeParse(parsedBody.body);
  if (!parsed.success) return apiError(400, 'VALIDATION_ERROR', 'Please check the highlighted fields.', parsed.error.flatten().fieldErrors);

  let upstream: Response;
  try {
    upstream = await callApi('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': req.headers.get('x-forwarded-for') ?? '' },
      body: JSON.stringify(parsed.data),
    });
  } catch {
    return unavailable();
  }
  const body = await upstream.json().catch(() => null);
  if (!upstream.ok)
    return NextResponse.json(body ?? { error: { code: 'UNKNOWN_ERROR', message: 'Something went wrong. Please try again.' } }, {
      status: upstream.status,
    });

  if (body.data.mfaRequired) {
    const { challengeId, channel, expiresInSeconds, devCode } = body.data;
    return NextResponse.json({ data: { mfaRequired: true, challengeId, channel, expiresInSeconds, ...(devCode ? { devCode } : {}) } });
  }
  return finish(body.data as TokenPair);
}
