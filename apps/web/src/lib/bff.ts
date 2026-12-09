import type { ApiErrorBody } from './http';

/** Error from the API, carrying the safe code/message/fields it returned. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly fields?: Record<string, string[] | undefined>,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface Paged<T> {
  data: T[];
  page: { nextCursor: string | null };
}

interface Options {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  idempotencyKey?: string;
  ifMatch?: number;
  /** A raw file upload (image or CSV): sent as-is with its own content type. */
  file?: { body: Blob; contentType: string; name?: string };
}

/** Calls the API through the same-origin proxy. Tokens stay in httpOnly cookies on the server side. */
export async function bff<T>(path: string, opts: Options = {}): Promise<T> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (opts.file) {
    headers['Content-Type'] = opts.file.contentType;
    if (opts.file.name) headers['X-File-Name'] = opts.file.name.replace(/[^\w.\- ]/g, '_');
    body = opts.file.body;
  } else if (opts.body instanceof FormData) body = opts.body;
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
  if (opts.ifMatch !== undefined) headers['If-Match'] = `"${opts.ifMatch}"`;

  let res: Response;
  try {
    res = await fetch(`/api/bff/${path}`, { method: opts.method ?? 'GET', headers, body });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server. Check your connection and try again.');
  }
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const e: Partial<ApiErrorBody> & { details?: Record<string, unknown> } = json?.error ?? {};
    if (res.status === 401 && typeof window !== 'undefined') window.location.assign('/login');
    throw new ApiError(res.status, e.code ?? 'UNKNOWN_ERROR', e.message ?? 'Something went wrong. Please try again.', e.fields, e.details);
  }
  return json as T;
}

export const newIdempotencyKey = () =>
  (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(/[^A-Za-z0-9_-]/g, '');
