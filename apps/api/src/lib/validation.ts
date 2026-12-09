import { z } from 'zod';

export const uuid = z.string().uuid('Invalid identifier.');
export const idParams = z.object({ id: uuid });
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD.');
export const instant = z.string().datetime({ offset: true, message: 'Use an ISO 8601 date-time with a time zone offset.' });
export const phone = z
  .string()
  .trim()
  .regex(/^\+[0-9]{8,15}$/, 'Use international format, e.g. +919800000000.');
export const shortText = (max: number) => z.string().trim().min(1).max(max);
export const reason = z.string().trim().min(3, 'Give a reason.').max(200);
export const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lowercase letters, digits and single hyphens.')
  .max(80);
/** Money is always integer minor units (paise). 100 = ₹1.00. */
export const cents = z.coerce.number().int('Use whole paise.').min(100, 'At least ₹1.00.').max(100_000_000, 'Too large.');
export const idempotencyKey = z.string().regex(/^[A-Za-z0-9_-]{8,100}$/, 'Use 8–100 letters, digits, - or _.');
export const pincode = z.string().regex(/^[1-9][0-9]{5}$/, 'Enter a 6-digit PIN code.');
export const address = z.object({
  name: z.string().trim().min(2).max(80),
  line1: z.string().trim().min(3).max(120),
  line2: z.string().trim().max(120).optional(),
  city: z.string().trim().min(2).max(60),
  state: z.string().trim().min(2).max(60),
  pincode,
  phone,
});
export type Address = z.infer<typeof address>;

export const formatInr = (c: number) => `₹${(c / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
