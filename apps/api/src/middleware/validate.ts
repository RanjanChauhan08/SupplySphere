import type { RequestHandler } from 'express';
import type { ZodError, ZodTypeAny } from 'zod';
import { badRequest } from '../lib/errors.js';

interface Schemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

/** Field errors keyed by dotted path ("vitals.spo2", "lines.0.quantity"); form-level issues under "_form". */
export function fieldErrors(error: ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of error.issues.slice(0, 50)) {
    const key = issue.path.length ? issue.path.join('.') : '_form';
    (out[key] ??= []).push(issue.message);
  }
  return out;
}

/** Validates untrusted input on the server. Parsed values land on req.valid; raw input is never trusted. */
export function validate(schemas: Schemas): RequestHandler {
  return (req, _res, next) => {
    for (const part of ['params', 'query', 'body'] as const) {
      const schema = schemas[part];
      if (!schema) continue;
      const result = schema.safeParse(req[part] ?? {});
      if (!result.success) {
        if (part === 'params') return next(badRequest('Invalid identifier in the URL.', fieldErrors(result.error)));
        return next(badRequest('Please check the highlighted fields.', fieldErrors(result.error)));
      }
      req.valid[part] = result.data;
    }
    next();
  };
}
