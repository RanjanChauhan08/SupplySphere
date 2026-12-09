import type { Response } from 'express';

export interface Page {
  limit: number;
  cursor?: string;
}

/** Success shape: { data } or { data, page: { nextCursor } }. Errors use { error: { code, message, requestId } }. */
const camelKey = (k: string) => k.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
/** Rows come from PostgreSQL in snake_case; the API speaks camelCase. */
export function camel(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(camel);
  if (v && typeof v === 'object' && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [camelKey(k), camel(x)]));
  return v;
}

export function sendData(res: Response, data: unknown, status = 200) {
  res.status(status).json({ data: camel(data) });
}

export function sendPage(res: Response, items: unknown[], nextCursor: string | null) {
  res.json({ data: camel(items), page: { nextCursor } });
}
