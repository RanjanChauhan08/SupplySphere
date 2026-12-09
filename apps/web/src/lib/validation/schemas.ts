import { z } from 'zod';

/** Client-side checks for fast feedback. The API validates everything again; these are not security controls. */
export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().min(1, 'Email is required.').email('Enter a valid email address.'),
  password: z.string().min(1, 'Password is required.'),
});
export const otpSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code.'),
});

export const receiptLineSchema = z.object({
  qty: z.coerce.number({ message: 'Enter a quantity.' }).positive('Quantity must be above zero.').max(100_000_000),
  unit: z.string().min(1, 'Choose a unit.'),
  deliveryNote: z.string().trim().min(1, 'Enter the delivery note number.').max(60),
});
export const completeSchema = z.object({ outputQty: z.coerce.number({ message: 'Enter the output quantity.' }).positive('Output must be above zero.').max(100_000_000) });
export const reasonSchema = z.object({ reason: z.string().trim().min(3, 'Give a reason (at least 3 characters).').max(200) });
