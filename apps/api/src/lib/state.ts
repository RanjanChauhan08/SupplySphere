import { AppError } from './errors.js';

/** Explicit state machines. Every status change goes through assertTransition and the UPDATE also matches the old status. */
export const PO = {
  draft: ['submitted', 'cancelled'],
  submitted: ['approved', 'draft', 'cancelled'],
  approved: ['partially_received', 'received', 'cancelled'],
  partially_received: ['received'],
  received: [],
  cancelled: [],
} as const;
export const WORK_ORDER = { planned: ['released', 'cancelled'], released: ['in_progress', 'cancelled'], in_progress: ['completed'], completed: [], cancelled: [] } as const;
export const BATCH = { quarantine: ['released', 'rejected'], released: ['held'], held: ['released', 'rejected'], rejected: [] } as const;
export const DISPATCH = { draft: ['ready', 'cancelled'], ready: ['shipped', 'draft', 'cancelled'], shipped: [], cancelled: [] } as const;
export const BOM = { draft: ['active'], active: ['retired'], retired: [] } as const;

type Machine = Record<string, readonly string[]>;
export const canTransition = (machine: Machine, from: string, to: string): boolean => (machine[from] ?? []).includes(to);

export function assertTransition(machine: Machine, entity: string, from: string, to: string) {
  if (!canTransition(machine, from, to))
    throw new AppError(409, 'INVALID_TRANSITION', `This ${entity} is ${from.replace(/_/g, ' ')} and cannot be moved to ${to.replace(/_/g, ' ')}.`, {
      from,
      to,
      allowed: machine[from] ?? [],
    });
}
