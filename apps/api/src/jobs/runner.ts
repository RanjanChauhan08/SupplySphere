import { Worker, type Job } from 'bullmq';
import { redisEnabled } from '../config/env.js';
import { startInlineRunner } from './inline.js';
import { logger } from '../lib/logger.js';
import { jobsProcessed } from '../lib/metrics.js';
import { newRedisConnection } from '../lib/redis.js';
import { dispatchOutbox } from './dispatcher.js';
import { recordFailedJob } from './failed-jobs.js';
import { MAINTENANCE_SCHEDULE, markNotificationFailed, processEvent, runMaintenance, sendNotification } from './processors.js';
import { getQueue, QUEUES, type QueueName } from './queues.js';

export interface JobRunner {
  stop(): Promise<void>;
}

/** Starts the outbox dispatcher and the BullMQ workers (standalone worker, or inside the API when RUN_JOBS_IN_API=true). */
export async function startJobRunner(): Promise<JobRunner> {
  if (!redisEnabled) return startInlineRunner();
  const workers: { worker: Worker; connection: ReturnType<typeof newRedisConnection> }[] = [];

  function start(name: QueueName, handler: (job: Job) => Promise<unknown>, concurrency = 5) {
    const connection = newRedisConnection();
    const worker = new Worker(name, handler, { connection, concurrency });
    worker.on('completed', () => jobsProcessed.inc({ queue: name, outcome: 'completed' }));
    worker.on('failed', async (job, err) => {
      jobsProcessed.inc({ queue: name, outcome: 'failed' });
      if (!job) return;
      const final = job.attemptsMade >= (job.opts.attempts ?? 1) || err.name === 'UnrecoverableError';
      logger.warn({ queue: name, jobId: job.id, attempt: job.attemptsMade, final, err: err.message }, 'job failed');
      if (final) {
        await recordFailedJob(name, job, err).catch((e) => logger.error({ err: e.message }, 'could not record failed job'));
        if (name === QUEUES.notifications) await markNotificationFailed(job.data.notificationId).catch(() => undefined);
      }
    });
    workers.push({ worker, connection });
  }

  const attempts = (job: Job) => [job.attemptsMade + 1, job.opts.attempts ?? 1] as const;
  start(QUEUES.events, (job) => processEvent(job.name, job.data, ...attempts(job)));
  start(QUEUES.notifications, (job) => sendNotification(job.data.notificationId, job.attemptsMade + 1), 10);
  start(QUEUES.providers, (job) => processEvent(job.name, job.data, ...attempts(job)), 4);
  start(QUEUES.maintenance, (job) => runMaintenance(job.name), 1);
  for (const [name, every] of Object.entries(MAINTENANCE_SCHEDULE))
    await getQueue(QUEUES.maintenance).upsertJobScheduler(name, { every }, { name });

  let stopping = false;
  const loop = (async () => {
    while (!stopping) {
      try {
        if ((await dispatchOutbox()) === 0) await new Promise((r) => setTimeout(r, 500));
      } catch (err) {
        logger.error({ err: (err as Error).message }, 'dispatcher error');
        await new Promise((r) => setTimeout(r, 2_000));
      }
    }
  })();

  logger.info('job runner started');
  return {
    async stop() {
      stopping = true;
      await loop;
      await Promise.all(
        workers.map(async ({ worker, connection }) => {
          await worker.close();
          await connection.quit().catch(() => undefined);
        }),
      );
    },
  };
}
