import type { Db } from '../db/pool.js';

export interface AuditContext {
  actorId: string | null;
  actorRole?: string;
  requestId?: string;
  ip?: string;
}

/** Records an important change. Call it inside the same transaction as the change itself. */
export async function recordAudit(
  db: Db,
  ctx: AuditContext,
  entry: { action: string; entityType: string; entityId?: string; before?: unknown; after?: unknown },
) {
  await db.query(
    `INSERT INTO audit_events (actor_id, actor_role, action, entity_type, entity_id, org_id, before, after, request_id, ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      ctx.actorId,
      ctx.actorRole ?? null,
      entry.action,
      entry.entityType,
      entry.entityId ?? null,
      null,
      entry.before === undefined ? null : JSON.stringify(entry.before),
      entry.after === undefined ? null : JSON.stringify(entry.after),
      ctx.requestId ?? null,
      ctx.ip ?? null,
    ],
  );
}
