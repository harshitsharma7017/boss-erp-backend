import { fileURLToPath } from 'node:url';
import express, { type Express } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import type { Env } from './config/env';
import { createLogger } from './lib/logger';
import { csrfProtection } from './middleware/csrf';
import { errorHandler, notFoundHandler } from './middleware/error';
import { ConsoleOtpSender, type OtpSender } from './lib/otp-sender';
import { authRouter } from './routes/auth';
import { healthRouter } from './routes/health';
import { rbacProbeRouter } from './routes/rbac-probe';

export interface AppDeps {
  env: Env;
  logger?: Logger;
  otpSender?: OtpSender;
}

export function createApp({
  env,
  logger = createLogger(env),
  otpSender = new ConsoleOtpSender(logger),
}: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(pinoHttp({ logger }));
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  // Placeholder images for the seeded feed; development and test only.
  if (env.NODE_ENV !== 'production') {
    app.use(
      '/media/seed',
      express.static(fileURLToPath(new URL('../seed-media', import.meta.url))),
    );
  }
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  const api = express.Router();
  api.use(csrfProtection);
  api.use(healthRouter);
  api.use('/auth', authRouter(env, otpSender));
  if (env.NODE_ENV === 'test') api.use('/_rbac', rbacProbeRouter(env));
  app.use('/api', api);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
