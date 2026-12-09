/**
 * Sandbox email channel. Email goes to an SMTP sandbox (Mailpit in Docker Compose: nothing leaves the
 * machine) when SMTP_URL is set, otherwise it is only logged. No real customer is ever contacted.
 */
import { randomBytes } from 'node:crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../config/env.js';
import { logger } from './logger.js';

let transport: { url: string; t: Transporter } | null = null;

export interface OutgoingMessage {
  to: string;
  subject: string;
  body: string;
}

export async function sendEmail(m: OutgoingMessage): Promise<string> {
  if (env.FAULT_INJECTION && m.body.includes('[notify-fail]')) throw new Error('Notification provider outage (injected)');
  if (!env.SMTP_URL) {
    logger.info({ channel: 'email', to: m.to.replace(/^(.).*@/, '$1***@'), subject: m.subject }, 'email (log-only sandbox)');
    return `log_${randomBytes(6).toString('hex')}`;
  }
  if (transport?.url !== env.SMTP_URL)
    transport = { url: env.SMTP_URL, t: nodemailer.createTransport(env.SMTP_URL, { connectionTimeout: 5_000, socketTimeout: 10_000 }) };
  const info = await transport.t.sendMail({
    from: env.MAIL_FROM,
    to: m.to,
    subject: `[SANDBOX] ${m.subject}`,
    text: `${m.body}\n\nThis is a SupplySphere training environment. All data is synthetic; no real customer is contacted.`,
  });
  return info.messageId;
}
