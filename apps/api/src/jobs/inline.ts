/**
 * Inline job runner: the same outbox, processors and failed-job records as the BullMQ runner, but
 * without Redis. Used with JOB_BACKEND=inline on single-instance hosting (Render free plan allows one
 * free Key Value per workspace). Guarantees kept: rows are claimed with FOR UPDATE SKIP LOCKED, every
 * processor is idempotent, each job gets bounded retries with back-off, and exhausted jobs land in
 * failed_jobs for a controlled retry. Trade-off: jobs share the API process and are not distributed.
 */
import { pool } from '../db/pool.js';
import { withTransaction } from '../db/tx.js';
import { logger } from '../lib/logger.js';
import { jobsProcessed } from '../lib/metrics.js';
import { MAINTENANCE_SCHEDULE, markNotificationFailed, processEvent, runMaintenance, sendNotification } from './processors.js';
import { queueFor, type QueueName } from './queues.js';

const ATTEMPTS = 5;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function recordFailure(queue: QueueName, jobId: string, name: string, data: unknown, err: Error) {
  await pool
    .query(
      `INSERT INTO failed_jobs (queue, job_id, job_name, data, error, attempts) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (queue, job_id) DO UPDATE SET error = EXCLUDED.error, attempts = EXCLUDED.attempts, failed_at = now(), retried_at = NULL`,
      [queue, jobId, name, JSON.stringify(data), err.message.slice(0, 1000), ATTEMPTS],
    )
    .catch((e) => logger.error({ err: e.message }, 'could not record failed job'));
}

export async function runInlineJob(queue: QueueName, name: string, data: Record<string, unknown>, attempt = 1) {
  if (queue === 'notifications') return sendNotification(String(data.notificationId), attempt);
  if (queue === 'maintenance') return runMaintenance(name);
  return processEvent(name, data, attempt, ATTEMPTS);
}

/** Runs one job with retries and exponential back-off, recording it if every attempt fails. */
async function runWithRetries(queue: QueueName, jobId: string, name: string, data: Record<string, unknown>) {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      await runInlineJob(queue, name, data, attempt);
      jobsProcessed.inc({ queue, outcome: 'completed' });
      return;
    } catch (err) {
      jobsProcessed.inc({ queue, outcome: 'failed' });
      const unrecoverable = (err as Error).name === 'UnrecoverableError';
      logger.warn({ queue, jobId, attempt, err: (err as Error).message }, 'inline job failed');
      if (attempt === ATTEMPTS || unrecoverable) {
        await recordFailure(queue, jobId, name, data, err as Error);
        if (queue === 'notifications') await markNotificationFailed(String(data.notificationId)).catch(() => undefined);
        return;
      }
      await sleep(500 * 2 ** (attempt - 1));
    }
  }
}

export async function startInlineRunner() {
  let stopping = false;
  const running = new Set<Promise<void>>();
  const track = (p: Promise<void>) => {
    running.add(p);
    void p.finally(() => running.delete(p));
  };

  const loop = (async () => {
    while (!stopping) {
      try {
        const rows = await withTransaction(async (db) => {
          const { rows } = await db.query<{ id: number; type: string; payload: Record<string, unknown>; created_at: Date }>(
            `SELECT id, type, payload, created_at FROM outbox_events WHERE dispatched_at IS NULL ORDER BY id LIMIT 50 FOR UPDATE SKIP LOCKED`,
          );
          if (rows.length) await db.query('UPDATE outbox_events SET dispatched_at = now() WHERE id = ANY($1)', [rows.map((r) => r.id)]);
          return rows;
        });
        for (const r of rows) {
          if (r.type === 'notify') track(runWithRetries('notifications', `notify-${r.payload.notificationId}`, 'send', r.payload));
          else track(runWithRetries(queueFor(r.type), `outbox-${r.id}-${r.created_at.getTime()}`, r.type, r.payload));
        }
        if (!rows.length) await sleep(500);
      } catch (err) {
        logger.error({ err: (err as Error).message }, 'inline dispatcher error');
        await sleep(2_000);
      }
    }
  })();
  const timers = Object.entries(MAINTENANCE_SCHEDULE).map(([name, every]) => {
    const t = setInterval(() => void runWithRetries('maintenance', `${name}-${Date.now()}`, name, {}), every);
    t.unref();
    return t;
  });

  logger.info('inline job runner started (no Redis)');
  return {
    async stop() {
      stopping = true;
      timers.forEach(clearInterval);
      await loop;
      await Promise.allSettled([...running]);
    },
  };
}
