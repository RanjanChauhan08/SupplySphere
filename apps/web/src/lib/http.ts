import { NextResponse } from 'next/server';

export interface ApiErrorBody {
  code: string;
  message: string;
  fields?: Record<string, string[] | undefined>;
}

/** Consistent error shape: { error: { code, message, fields? } }. Never includes stack traces. */
export function apiError(status: number, code: string, message: string, fields?: ApiErrorBody['fields']) {
  return NextResponse.json({ error: { code, message, ...(fields ? { fields } : {}) } }, { status });
}

export async function readJson(req: Request): Promise<{ ok: true; body: unknown } | { ok: false }> {
  try {
    return { ok: true, body: await req.json() };
  } catch {
    return { ok: false };
  }
}
