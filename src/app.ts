import { fileURLToPath } from 'node:url';
import express, { type Express } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import type { Env } from './config/env';
import { NoopJobQueue, type JobQueue } from './jobs/queue';
import { createLogger } from './lib/logger';
import { csrfProtection } from './middleware/csrf';
import { errorHandler, notFoundHandler } from './middleware/error';
import { authRouter } from './routes/auth';
import { healthRouter } from './routes/health';
import { rbacProbeRouter } from './routes/rbac-probe';
import { rosterRouter } from './routes/roster';
import { settingsRouter } from './routes/settings';
import { shiftTypesRouter } from './routes/shift-types';
import { usersRouter } from './routes/users';

export interface AppDeps {
  env: Env;
  logger?: Logger;
  /** Background job queue. Injected in code only, never from HTTP. */
  queue?: JobQueue;
  /** Current time. Injected in code only so tests can control it. */
  clock?: () => Date;
}

export function createApp({
  env,
  logger = createLogger(env),
  queue = new NoopJobQueue(logger),
  clock = () => new Date(),
}: AppDeps): Express {
  void queue;
  void clock;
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
  // Cross-origin web app: only allowlisted origins get CORS headers (with credentials).
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !!origin && env.WEB_ORIGINS.includes(origin)),
      credentials: true,
      allowedHeaders: ['Content-Type', 'X-CSRF-Token'],
      methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    }),
  );
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  const api = express.Router();
  api.use(csrfProtection);
  api.use(healthRouter);
  api.use('/auth', authRouter(env));
  api.use('/users', usersRouter(env));
  api.use('/shift-types', shiftTypesRouter(env));
  api.use('/settings', settingsRouter(env));
  api.use('/roster', rosterRouter(env));
  if (env.NODE_ENV === 'test') api.use('/_rbac', rbacProbeRouter(env));
  app.use('/api', api);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
