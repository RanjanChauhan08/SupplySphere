import type { Role } from '../lib/permissions.js';
import type { Scope } from '../lib/scope.js';

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      auth?: { userId: string; sessionId: string; email: string; name: string; role: Role };
      valid: { body?: unknown; query?: unknown; params?: unknown };
      rawBody?: Buffer;
      scope?: Scope;
    }
  }
}

export {};
