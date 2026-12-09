import type { ApiErrorBody } from './http';

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; error: ApiErrorBody };

const GENERIC_ERROR: ApiErrorBody = { code: 'UNKNOWN_ERROR', message: 'Something went wrong. Please try again.' };

export async function postJson<T>(url: string, body: unknown): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return {
      ok: false,
      status: 0,
      error: { code: 'NETWORK_ERROR', message: 'Could not reach the server. Check your connection and try again.' },
    };
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) return { ok: false, status: res.status, error: json?.error ?? GENERIC_ERROR };
  return { ok: true, data: json?.data as T };
}
