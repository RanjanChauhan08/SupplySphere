import type { Db } from '../db/pool.js';
import { emit } from './outbox.js';

export interface NotificationRequest {
  userId: string;
  template: string;
  subject: string;
  body: string;
  dedupeKey: string;
}

/**
 * Queues an email. dedupe_key makes this idempotent: a retried job or replayed event that asks for the
 * same email again gets the existing one instead of a second message.
 */
export async function queueNotification(db: Db, n: NotificationRequest) {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO notifications (user_id, template, subject, body, dedupe_key) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    [n.userId, n.template, n.subject, n.body, n.dedupeKey],
  );
  if (rows[0]) await emit(db, 'notify', { notificationId: rows[0].id });
  return rows[0]?.id ?? null;
}
