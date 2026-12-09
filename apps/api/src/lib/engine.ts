/** Clients for the Python services: MRP planning, operations analytics and the SANDBOX supplier/shipping providers. Hard timeouts; failures become safe 503s. */
import { env } from '../config/env.js';
import { AppError } from './errors.js';
import { fetchWithRetry } from './http-client.js';
import { providerCalls } from './metrics.js';
import { signServiceToken } from './service-token.js';

export class ProviderUnavailable extends AppError {}

/** `retry` is only for READS and pure calculations. Booking calls carry an idempotency key, so they are safe to repeat. */
async function call<T>(base: string, target: string, path: string, body: unknown, opts: { method?: string; retry?: boolean } = {}): Promise<T> {
  const method = opts.method ?? 'POST';
  try {
    const res = await fetchWithRetry(
      `${base}${path}`,
      { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await signServiceToken('supplysphere-api')}` }, body: method === 'POST' && body !== undefined ? JSON.stringify(body) : undefined },
      { timeoutMs: env.PROVIDER_TIMEOUT_MS, retries: opts.retry === false ? 0 : 1, baseDelayMs: 150 },
    );
    providerCalls.inc({ target, outcome: 'ok' });
    return (await res.json()) as T;
  } catch (err) {
    providerCalls.inc({ target, outcome: 'error' });
    const status = (err as { status?: number }).status;
    if (status === 404) throw new AppError(404, 'PROVIDER_NOT_FOUND', 'The provider has no record of this.');
    if (status === 422) throw new AppError(422, 'SERVICE_REJECTED', 'The request was rejected by the processing service.');
    throw new ProviderUnavailable(503, `${target.toUpperCase()}_UNAVAILABLE`, 'A supporting service is unavailable. Nothing was changed; please retry later.');
  }
}

export interface Shortage { itemId: string; sku: string; shortBy: number; explain: string; leadTimeDays: number; late: boolean }
export interface MrpResult {
  horizonDays: number;
  forecasts: { itemId: string; sku: string; avgDailyDemand: number; forecast: number; explain: string }[];
  plannedProduction: { itemId: string; sku: string; plannedQty: number; unscaledQty: number }[];
  purchaseSuggestions: { itemId: string; sku: string; orderQty: number; orderByDay: number; late: boolean }[];
  shortages: Shortage[];
  capacity: Record<string, unknown>;
  notes: string[];
  assumptions: string[];
  reorderPointAlerts: { itemId: string; sku: string; available: number; reorderPoint: number }[];
}

export const mrp = { run: (b: Record<string, unknown>) => call<MrpResult>(env.MRP_URL, 'mrp', '/v1/mrp', b) };
export const ops = { analytics: (b: Record<string, unknown>) => call<Record<string, unknown>>(env.OPS_URL, 'ops', '/v1/analytics', b) };
export const providers = {
  /** Idempotent by key at the provider, so retrying is safe. */
  supplierOrder: (b: { idempotencyKey: string; supplierCode: string; poNumber: string; lines: { sku: string; qty: number }[] }) =>
    call<{ supplierRef: string; status: string }>(env.PROVIDERS_URL, 'providers', '/v1/supplier/orders', b),
  shipment: (b: { idempotencyKey: string; carrier: string; reference: string; parcels?: number }) =>
    call<{ trackingNo: string; status: string }>(env.PROVIDERS_URL, 'providers', '/v1/shipments', b),
};
