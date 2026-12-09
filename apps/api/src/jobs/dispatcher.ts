import { pool } from '../db/pool.js';
import { withTransaction } from '../db/tx.js';
import { getQueue, queueFor } from './queues.js';

/**
 * Transactional outbox dispatcher. Claims undispatched rows with SKIP LOCKED (several workers can run),
 * enqueues one job per row and marks them dispatched. Job ids are derived from the row (id + creation
 * time, since ids restart after a restore), so a re-enqueue after a crash is ignored by BullMQ.
 */
export async function dispatchOutbox(batchSize = 100): Promise<number> {
  return withTransaction(async (db) => {
    const { rows } = await db.query<{ id: number; type: string; payload: Record<string, unknown>; created_at: Date }>(
      `SELECT id, type, payload, created_at FROM outbox_events WHERE dispatched_at IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [batchSize],
    );
    if (!rows.length) return 0;
    for (const r of rows) {
      const queue = queueFor(r.type);
      const jobId = r.type === 'notify' ? `notify-${r.payload.notificationId}` : `outbox-${r.id}-${r.created_at.getTime()}`;
      await getQueue(queue).add(r.type === 'notify' ? 'send' : r.type, r.payload, { jobId });
    }
    await db.query('UPDATE outbox_events SET dispatched_at = now() WHERE id = ANY($1)', [rows.map((r) => r.id)]);
    return rows.length;
  });
}

export async function outboxBacklog(): Promise<number> {
  const { rows } = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM outbox_events WHERE dispatched_at IS NULL');
  return rows[0]!.n;
}
