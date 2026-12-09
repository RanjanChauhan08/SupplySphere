/** Outbound HTTP with a hard timeout and bounded, jittered retries. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface RetryOptions {
  timeoutMs: number;
  retries: number;
  baseDelayMs?: number;
  /** Retrying is only safe for idempotent calls. */
  retryOn?: (err: unknown) => boolean;
}

export const isRetryable = (err: unknown) => !(err instanceof HttpError) || err.status >= 500 || err.status === 429 || err.status === 408;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function fetchWithRetry(url: string, init: RequestInit, opts: RetryOptions): Promise<Response> {
  const retryOn = opts.retryOn ?? isRetryable;
  let attempt = 0;
  for (;;) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(opts.timeoutMs) });
      if (!res.ok) throw new HttpError(res.status, `HTTP ${res.status}`);
      return res;
    } catch (err) {
      if (attempt >= opts.retries || !retryOn(err)) throw err;
      const delay = (opts.baseDelayMs ?? 200) * 2 ** attempt * (0.5 + Math.random());
      attempt++;
      await sleep(delay);
    }
  }
}
