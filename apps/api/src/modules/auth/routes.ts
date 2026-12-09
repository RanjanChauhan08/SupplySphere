import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { sendData } from '../../lib/http.js';
import { authenticate, requireRecentReauth } from '../../middleware/auth.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { validate } from '../../middleware/validate.js';
import { authService, type ClientInfo } from './service.js';
import { verifyAccessToken } from './tokens.js';

const email = z.string().trim().toLowerCase().min(1, 'Email is required.').max(254).email('Enter a valid email address.');
const password = z.string().min(1, 'Password is required.').max(128, 'Password is too long.');
export const loginSchema = z.object({ email, password });
const mfaSchema = z.object({
  challengeId: z.string().uuid('Invalid challenge.'),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code.'),
});
const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200) });
const logoutSchema = z.object({ refreshToken: z.string().min(20).max(200).optional() });
const reauthSchema = z.object({ password });
export const newPasswordSchema = z.object({
  newPassword: z
    .string()
    .min(12, 'Use at least 12 characters.')
    .max(128)
    .regex(/[a-z]/, 'Add a lowercase letter.')
    .regex(/[A-Z]/, 'Add an uppercase letter.')
    .regex(/\d/, 'Add a number.'),
});

const client = (req: Request): ClientInfo => ({
  userAgent: req.header('user-agent') ?? null,
  ip: req.ip ?? null,
  requestId: req.requestId,
});

const optionalAuth: RequestHandler = async (req, _res, next) => {
  const header = req.header('authorization');
  if (header?.startsWith('Bearer ')) {
    const claims = await verifyAccessToken(header.slice(7));
    if (claims)
      req.auth = { userId: claims.userId, sessionId: claims.sessionId, email: claims.email, name: claims.name, role: claims.role };
  }
  next();
};

const loginLimit = rateLimit({
  name: 'login',
  max: env.LOGIN_RATE_LIMIT,
  windowSeconds: 900,
  key: (req) => `${req.ip}:${String(req.body?.email ?? req.body?.challengeId ?? '').toLowerCase()}`,
});

export const authRoutes = Router();

/** There is no self-service sign-up: ERP accounts are created by an administrator (POST /admin/users). */
authRoutes.post('/login', loginLimit, validate({ body: loginSchema }), async (req, res) => {
  const { email, password } = req.valid.body as z.infer<typeof loginSchema>;
  sendData(res, await authService.login(email, password, client(req)));
});
authRoutes.post('/mfa/verify', loginLimit, validate({ body: mfaSchema }), async (req, res) => {
  const { challengeId, code } = req.valid.body as z.infer<typeof mfaSchema>;
  sendData(res, await authService.verifyMfa(challengeId, code, client(req)));
});
authRoutes.post(
  '/refresh',
  rateLimit({ name: 'refresh', max: 60, windowSeconds: 60, key: (req) => req.ip ?? 'unknown' }),
  validate({ body: refreshSchema }),
  async (req, res) => {
    sendData(res, await authService.refresh((req.valid.body as z.infer<typeof refreshSchema>).refreshToken, client(req)));
  },
);
authRoutes.post('/logout', optionalAuth, validate({ body: logoutSchema }), async (req, res) => {
  await authService.logout(req.auth?.sessionId, (req.valid.body as z.infer<typeof logoutSchema>).refreshToken, client(req));
  sendData(res, { loggedOut: true });
});
authRoutes.post('/logout-all', authenticate, async (req, res) => {
  sendData(res, { revokedSessions: await authService.logoutAll(req.auth!.userId, client(req)) });
});
authRoutes.post(
  '/reauth',
  authenticate,
  rateLimit({ name: 'reauth', max: 10, windowSeconds: 900, key: (req) => req.auth?.userId ?? 'x' }),
  validate({ body: reauthSchema }),
  async (req, res) => {
    sendData(
      res,
      await authService.reauthenticate(
        req.auth!.userId,
        req.auth!.sessionId,
        (req.valid.body as { password: string }).password,
        client(req),
      ),
    );
  },
);
authRoutes.post('/change-password', authenticate, requireRecentReauth, validate({ body: newPasswordSchema }), async (req, res) => {
  sendData(
    res,
    await authService.changePassword(
      req.auth!.userId,
      req.auth!.sessionId,
      (req.valid.body as { newPassword: string }).newPassword,
      client(req),
    ),
  );
});
authRoutes.get('/me', authenticate, async (req, res) => {
  sendData(res, await authService.me(req.auth!.userId));
});
