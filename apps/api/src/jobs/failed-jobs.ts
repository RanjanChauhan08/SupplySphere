import type { Job } from 'bullmq';
import { pool } from '../db/pool.js';
import { redisEnabled } from '../config/env.js';
import { getQueue, type QueueName } from './queues.js';

/** Called when a job has used all its attempts. Gives operators a record and a controlled retry. */
export async function recordFailedJob(queue: QueueName, job: Job, error: Error) {
  await pool.query(
    `INSERT INTO failed_jobs (queue, job_id, job_name, data, error, attempts) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (queue, job_id) DO UPDATE SET error = EXCLUDED.error, attempts = EXCLUDED.attempts, failed_at = now(), retried_at = NULL`,
    [queue, job.id, job.name, JSON.stringify(job.data), error.message.slice(0, 1000), job.attemptsMade],
  );
}

/** Re-enqueues a failed job under a new id. Processors are idempotent, so a retry cannot duplicate work. */
export async function retryFailedJob(id: string) {
  const { rows } = await pool.query<{ queue: QueueName; job_id: string; job_name: string; data: unknown; retried_at: Date | null }>(
    'SELECT queue, job_id, job_name, data, retried_at FROM failed_jobs WHERE id = $1 FOR UPDATE',
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  if (!redisEnabled) {
    const { runInlineJob } = await import('./inline.js');
    await runInlineJob(row.queue, row.job_name, row.data as Record<string, unknown>);
    await pool.query('UPDATE failed_jobs SET retried_at = now() WHERE id = $1', [id]);
    return { queue: row.queue, newJobId: `inline-${Date.now()}` };
  }
  const job = await getQueue(row.queue).add(row.job_name, row.data, { jobId: `${row.job_id}-retry-${Date.now()}` });
  await pool.query('UPDATE failed_jobs SET retried_at = now() WHERE id = $1', [id]);
  return { queue: row.queue, newJobId: job.id };
}
