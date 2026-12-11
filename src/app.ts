import { fileURLToPath } from 'node:url';
import express, { type Express } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import type { Env } from './config/env';
import type { AppContext } from './context';
import { markPushSkipped } from './jobs/handlers/push';
import { NoopJobQueue, type JobQueue } from './jobs/queue';
import { Notifier } from './services/notifier';
import { createLogger } from './lib/logger';
import { csrfProtection } from './middleware/csrf';
import { errorHandler, notFoundHandler } from './middleware/error';
import { attendanceRouter } from './routes/attendance';
import { authRouter } from './routes/auth';
import { adminSafetyRouter } from './routes/admin-safety';
import { blocksRouter } from './routes/blocks';
import { buddyRouter } from './routes/buddy';
import { healthRouter } from './routes/health';
import { notificationsRouter } from './routes/notifications';
import { pushRouter } from './routes/push';
import { rbacProbeRouter } from './routes/rbac-probe';
import { requestsRouter } from './routes/requests';
import { rosterRouter } from './routes/roster';
import { settingsRouter } from './routes/settings';
import { shiftTypesRouter } from './routes/shift-types';
import { reportsRouter } from './routes/reports';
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
  queue = new NoopJobQueue(logger, markPushSkipped),
  clock = () => new Date(),
}: AppDeps): Express {
  const ctx: AppContext = { env, logger, queue, notifier: new Notifier(queue, logger), clock };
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
  api.use('/users', usersRouter(ctx));
  api.use('/shift-types', shiftTypesRouter(ctx));
  api.use('/settings', settingsRouter(env));
  api.use('/roster', rosterRouter(ctx));
  api.use('/attendance', attendanceRouter(ctx));
  api.use('/requests', requestsRouter(ctx));
  api.use('/notifications', notificationsRouter(env));
  api.use('/push', pushRouter(env));
  api.use('/buddy', buddyRouter(ctx));
  api.use('/blocks', blocksRouter(ctx));
  api.use('/reports', reportsRouter(ctx));
  api.use('/admin', adminSafetyRouter(ctx));
  if (env.NODE_ENV === 'test') api.use('/_rbac', rbacProbeRouter(env));
  app.use('/api', api);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
