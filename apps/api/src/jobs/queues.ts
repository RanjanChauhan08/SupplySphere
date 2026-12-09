import { Queue, type JobsOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import { newRedisConnection } from '../lib/redis.js';

export const QUEUES = { events: 'events', notifications: 'notifications', providers: 'providers', maintenance: 'maintenance' } as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export const DEFAULT_JOB_OPTIONS: Record<QueueName, JobsOptions> = {
  events: { attempts: 5, backoff: { type: 'exponential', delay: 1_000 }, removeOnComplete: 1_000, removeOnFail: 5_000 },
  notifications: { attempts: 5, backoff: { type: 'exponential', delay: 2_000 }, removeOnComplete: 1_000, removeOnFail: 5_000 },
  providers: { attempts: 6, backoff: { type: 'exponential', delay: 3_000 }, removeOnComplete: 1_000, removeOnFail: 5_000 },
  maintenance: { attempts: 3, backoff: { type: 'exponential', delay: 5_000 }, removeOnComplete: 100, removeOnFail: 500 },
};

const queues = new Map<QueueName, { queue: Queue; connection: Redis }>();

export function getQueue(name: QueueName): Queue {
  let entry = queues.get(name);
  if (!entry) {
    const connection = newRedisConnection();
    entry = { queue: new Queue(name, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS[name] }), connection };
    queues.set(name, entry);
  }
  return entry.queue;
}

/** BullMQ does not close connections it was given, so they are closed here; otherwise shutdown hangs. */
export async function closeQueues() {
  await Promise.all(
    [...queues.values()].map(async ({ queue, connection }) => {
      await queue.close();
      await connection.quit().catch(() => undefined);
    }),
  );
  queues.clear();
}

/** Which queue an outbox event goes to. */
const PROVIDER_EVENTS = new Set<string>(['notify_supplier', 'book_shipment']);
export const queueFor = (type: string): QueueName =>
  type === 'notify' ? 'notifications' : PROVIDER_EVENTS.has(type) ? 'providers' : 'events';
