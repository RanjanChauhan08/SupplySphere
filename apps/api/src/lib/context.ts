import type { Request } from 'express';
import type { Role } from './permissions.js';
import type { AuditContext } from './audit.js';

/** Who is acting. Services receive this instead of the raw request. */
export interface Actor extends AuditContext {
  actorId: string;
  role: Role;
  sessionId: string;
}

export function actor(req: Request): Actor {
  return {
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    role: req.auth!.role,
    sessionId: req.auth!.sessionId,
    requestId: req.requestId,
    ip: req.ip ?? undefined,
  };
}
