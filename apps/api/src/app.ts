import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { logger } from './lib/logger.js';
import { withScope } from './lib/scope.js';
import { authenticate } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { requestContext } from './middleware/request-context.js';
import { supplyRoutes } from './modules/supply/routes.js';
import { authRoutes } from './modules/auth/routes.js';
import { docsRoutes } from './modules/health/docs.js';
import { healthRoutes } from './modules/health/routes.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // one reverse proxy (nginx / the host's load balancer) in front
  app.use(requestContext);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).requestId,
      autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/metrics' },
      // Never log query strings or bodies (signed tokens and personal data stay out of logs).
      serializers: { req: (req) => ({ id: req.id, method: req.method, url: String(req.url).split('?')[0] }) },
    }),
  );
  app.use(helmet());
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store'); // user data must not sit in shared caches
    next();
  });
  app.use(healthRoutes);
  app.use(docsRoutes);

  const v1 = express.Router();
  v1.use(express.json({ limit: '1mb', verify: (req, _res, buf) => { (req as express.Request).rawBody = buf; } }));
  v1.use('/auth', authRoutes);
  v1.use(authenticate, withScope, supplyRoutes);

  app.use('/api/v1', v1);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
