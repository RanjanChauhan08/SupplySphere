import pino from 'pino';
import { env } from '../config/env.js';

/** Structured JSON logs. Secrets and credentials are redacted wherever they appear. */
export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
  base: { service: 'supplysphere-api' },
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-sandpay-signature"]',
      'req.headers["x-sandship-signature"]',
      'req.headers["x-sandbox-key"]',
      '*.cardNumber',
      '*.cvc',
      '*.code',
      '*.otp',
      '*.password',
      '*.refreshToken',
      '*.token',
      '*.secret',
    ],
    censor: '[redacted]',
  },
});
