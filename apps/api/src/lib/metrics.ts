import client from 'prom-client';

export const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });

export const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [registry],
});

export const jobsProcessed = new client.Counter({
  name: 'jobs_processed_total',
  help: 'Background jobs processed, by queue and outcome',
  labelNames: ['queue', 'outcome'] as const,
  registers: [registry],
});

export const webhookEvents = new client.Counter({
  name: 'supplysphere_webhook_events_total',
  help: 'Provider webhooks by provider and outcome (applied, duplicate, ignored, rejected, failed)',
  labelNames: ['provider', 'outcome'] as const,
  registers: [registry],
});

export const providerCalls = new client.Counter({
  name: 'supplysphere_provider_calls_total',
  help: 'Outbound calls to sandbox providers and internal services by target and outcome',
  labelNames: ['target', 'outcome'] as const,
  registers: [registry],
});

export const notificationLag = new client.Histogram({
  name: 'supplysphere_notification_delivery_seconds',
  help: 'Seconds from an email being queued to being sent',
  buckets: [1, 5, 15, 60, 300, 900, 3800],
  registers: [registry],
});

export const stockMovements = new client.Counter({
  name: 'supplysphere_stock_movements_total',
  help: 'Stock ledger postings by kind (receipt, issue, output, adjustment, dispatch)',
  labelNames: ['kind'] as const,
  registers: [registry],
});
export const reservationOutcomes = new client.Counter({
  name: 'supplysphere_reservations_total',
  help: 'Material reservation attempts by outcome (reserved, insufficient)',
  labelNames: ['outcome'] as const,
  registers: [registry],
});
export const receiptOutcomes = new client.Counter({
  name: 'supplysphere_goods_receipts_total',
  help: 'Goods receipt attempts by outcome (posted, duplicate, rejected)',
  labelNames: ['outcome'] as const,
  registers: [registry],
});
