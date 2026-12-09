 
import { UnrecoverableError } from 'bullmq';
import { pool } from '../db/pool.js';
import { sendEmail } from '../lib/channels.js';
import { notificationLag } from '../lib/metrics.js';

/**
 * Sends one email. Idempotent: a row already sent is skipped, so a retried job or a duplicate dispatch
 * never emails anyone twice.
 */
export async function sendNotification(notificationId: string, attempt: number) {
  const { rows } = await pool.query<{ id: string; subject: string; body: string; status: string; created_at: Date; email: string }>(
    `SELECT n.id, n.subject, n.body, n.status, n.created_at, u.email FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.id = $1`,
    [notificationId],
  );
  const n = rows[0];
  if (!n) throw new UnrecoverableError('notification not found');
  if (n.status === 'sent') return { skipped: true };
  try {
    const providerId = await sendEmail({ to: n.email, subject: n.subject, body: n.body });
    await pool.query(
      `UPDATE notifications SET status = 'sent', attempts = $2, provider_message_id = $3, sent_at = now(), last_error = NULL WHERE id = $1 AND status <> 'sent'`,
      [n.id, attempt, providerId],
    );
    notificationLag.observe((Date.now() - new Date(n.created_at).getTime()) / 1000);
    return { sent: true };
  } catch (err) {
    await pool.query('UPDATE notifications SET attempts = $2, last_error = $3 WHERE id = $1', [n.id, attempt, (err as Error).message.slice(0, 300)]);
    throw err;
  }
}

export async function markNotificationFailed(notificationId: string) {
  await pool.query(`UPDATE notifications SET status = 'failed' WHERE id = $1 AND status = 'queued'`, [notificationId]);
}

export async function processEvent(type: string, data: Record<string, unknown>, _attempt = 1, _max = 5) {
  const svc = await import('../modules/supply/service.js');
  if (type === 'notify_supplier') return svc.notifySupplier(String(data.poId)); // idempotent; throws on a supplier outage, so the queue retries with back-off
  if (type === 'book_shipment') return svc.bookShipment(String(data.dispatchId)); // idempotent by key at the carrier
  return { ignored: type };
}

/** Periodic jobs (idempotent). */
export async function runMaintenance(name: string) {
  const svc = await import('../modules/supply/service.js');
  if (name === 'low-stock-scan') return svc.lowStockScan();
  if (name === 'release-orphan-reservations') return svc.releaseOrphanReservations();
  if (name === 'retry-shipments') return svc.retryShipments();
  return { ignored: name };
}

/** name -> interval in ms, used by both job runners. */
export const MAINTENANCE_SCHEDULE: Record<string, number> = { 'low-stock-scan': 3_600_000, 'release-orphan-reservations': 300_000, 'retry-shipments': 60_000 };
