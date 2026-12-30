import express, { type Express } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import type { Env } from './config/env';
import type { AppContext } from './context';
import { markPushSkipped } from './jobs/handlers/push';
import { markWhatsAppSkipped } from './services/whatsapp/status';
import { NoopJobQueue, type JobQueue } from './jobs/queue';
import { createNutritionAi } from './services/diet/ai/factory';
import type { NutritionAi } from './services/diet/ai/types';
import { createInsightsAi } from './services/progress/ai/factory';
import type { InsightsAi } from './services/progress/ai/types';
import { Notifier } from './services/notifier';
import { LocalDiskMediaStore } from './services/media/local-store';
import { createMediaStore } from './services/media/factory';
import type { MediaStore } from './services/media/store';
import { writeLimit } from './services/feed/write-limit';
import { feedRouters } from './routes/feed';
import { avatarRouter } from './routes/avatar';
import { dietRouter } from './routes/diet';
import { mediaFilesRouter, mediaRouter } from './routes/media';
import { createLogger } from './lib/logger';
import { csrfProtection } from './middleware/csrf';
import { errorHandler, notFoundHandler } from './middleware/error';
import { attendanceRouter } from './routes/attendance';
import { authRouter } from './routes/auth';
import { checkInsRouter } from './routes/check-ins';
import { adminAbsencesRouter } from './routes/admin-absences';
import { adminAiCallsRouter } from './routes/admin-ai-calls';
import { adminClubRouter } from './routes/admin-club';
import { adminCommunityRouter } from './routes/admin-community';
import { adminAnalyticsRouter } from './routes/admin-analytics';
import { adminEventsRouter } from './routes/admin-events';
import { adminFinanceRouter } from './routes/admin-finance';
import { adminInquiriesRouter } from './routes/admin-inquiries';
import { adminKpisRouter } from './routes/admin-kpis';
import { adminTeamRouter } from './routes/admin-team';
import { staffWorkRouter } from './routes/staff-work';
import { adminSafetyRouter } from './routes/admin-safety';
import { blocksRouter } from './routes/blocks';
import { buddyRouter } from './routes/buddy';
import { callHooksRouter } from './routes/call-hooks';
import { eventsRouter } from './routes/events';
import { healthRouter } from './routes/health';
import { membersRouter } from './routes/members';
import { notificationsRouter } from './routes/notifications';
import { passRouter } from './routes/pass';
import { publicRouter } from './routes/public';
import { gymsRouter } from './routes/gyms';
import { startUnscoped } from './lib/gym-context';
import { adminMeasurementsRouter, progressRouter } from './routes/progress';
import { planRouter } from './routes/plan';
import { pushRouter } from './routes/push';
import { rbacProbeRouter } from './routes/rbac-probe';
import { requestsRouter } from './routes/requests';
import { rosterRouter } from './routes/roster';
import { settingsRouter } from './routes/settings';
import { shiftTypesRouter } from './routes/shift-types';
import { reportsRouter } from './routes/reports';
import { trainerClientsRouter } from './routes/trainer-clients';
import { usersRouter } from './routes/users';
import { waterRouter } from './routes/water';
import { whatsappHooksRouter } from './routes/whatsapp-hooks';

export interface AppDeps {
  env: Env;
  logger?: Logger;
  /** Background job queue. Injected in code only, never from HTTP. */
  queue?: JobQueue;
  /** Current time. Injected in code only so tests can control it. */
  clock?: () => Date;
  /** Photo storage. Injected in code only; defaults to local disk. */
  store?: MediaStore;
  /** Photo meal estimates. Injected in code only; defaults from the environment (tests inject a fake). */
  nutritionAi?: NutritionAi;
  /** Progress insights. Injected in code only; defaults from the environment (tests inject a fake). */
  insightsAi?: InsightsAi;
  /** Real lead imports allowed per staff member per hour (default 10). Injected in code only, for tests. */
  importsPerHour?: number;
}

export function createApp({
  env,
  logger = createLogger(env),
  queue = new NoopJobQueue(logger, markPushSkipped, markWhatsAppSkipped),
  clock = () => new Date(),
  store = createMediaStore(env),
  nutritionAi = createNutritionAi(env, logger),
  insightsAi = createInsightsAi(env, logger),
  importsPerHour,
}: AppDeps): Express {
  const ctx: AppContext = {
    env,
    logger,
    queue,
    notifier: new Notifier(queue, logger, { whatsapp: env.whatsapp !== null }),
    clock,
    store,
    nutritionAi,
    insightsAi,
    importsPerHour,
  };
  const app = express();
  app.disable('x-powered-by');
  app.use(startUnscoped); // every request starts with no gym (docs/multi-gym-plan.md)
  // The media token (?mt=) and Meta's webhook verify token ride in URLs; keep them out of logs.
  app.use(
    pinoHttp({
      logger,
      serializers: {
        req: (req: { url?: string }) => ({
          ...req,
          url: req.url?.replace(/([?&](?:mt|hub\.verify_token)=)[^&]*/g, '$1[redacted]'),
        }),
      },
    }),
  );
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.set('trust proxy', env.TRUST_PROXY);
  // The public website form: its own CORS (no credentials) and 4 kB parser, no cookies or CSRF.
  app.use('/api/public', publicRouter(ctx));
  // Signed call-provider webhooks: raw body for the signature, no CORS, cookies or CSRF.
  app.use('/api/hooks/calls', callHooksRouter(ctx));
  // WhatsApp delivery webhook: the same, signed by Meta.
  app.use('/api/hooks/whatsapp', whatsappHooksRouter(ctx));
  // Cross-origin web app: only allowlisted origins get CORS headers (with credentials).
  app.use(
    cors({
      origin: (origin, cb) =>
        cb(
          null,
          !!origin && (env.WEB_ORIGINS.includes(origin) || env.NATIVE_ORIGINS.includes(origin)),
        ),
      credentials: true,
      allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'Authorization', 'X-Boss-Client'],
      methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    }),
  );
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  if (env.MEDIA_STORE === 'local' && store instanceof LocalDiskMediaStore) {
    app.use('/media/u', mediaFilesRouter(env, store.rootDir));
  }

  const api = express.Router();
  api.use(csrfProtection);
  api.use(healthRouter);
  api.use('/auth', authRouter(env));
  // Own profile photo; before /users, whose router is owner/admin only.
  api.use('/users/me/avatar', avatarRouter(ctx, writeLimit(10)));
  api.use('/users', usersRouter(ctx));
  api.use('/gyms', gymsRouter(ctx));
  api.use('/shift-types', shiftTypesRouter(ctx));
  api.use('/settings', settingsRouter(env));
  api.use('/roster', rosterRouter(ctx));
  api.use('/attendance', attendanceRouter(ctx));
  api.use('/check-ins', checkInsRouter(ctx));
  api.use('/events', eventsRouter(ctx));
  // Own water log; before /members, whose router answers every other /members/me path.
  api.use('/members/me/water', waterRouter(ctx));
  api.use('/members/me/plan', planRouter(ctx));
  api.use('/members/me/pass', passRouter(ctx));
  // Own progress, measurements, badges and insights; each route is guarded, so others fall through.
  api.use('/members/me', progressRouter(ctx));
  api.use('/members', membersRouter(ctx));
  api.use('/trainer', trainerClientsRouter(ctx));
  api.use('/diet', dietRouter(ctx));
  api.use('/requests', requestsRouter(ctx));
  api.use('/notifications', notificationsRouter(env));
  api.use('/push', pushRouter(env));
  api.use('/buddy', buddyRouter(ctx));
  api.use('/blocks', blocksRouter(ctx));
  api.use('/reports', reportsRouter(ctx));
  api.use('/admin', adminSafetyRouter(ctx));
  api.use('/admin', adminCommunityRouter(ctx));
  api.use('/admin', adminEventsRouter(ctx));
  api.use('/admin', adminInquiriesRouter(ctx));
  api.use('/admin', adminFinanceRouter(ctx));
  api.use('/admin', adminAnalyticsRouter(ctx));
  api.use('/admin', adminKpisRouter(ctx));
  api.use('/admin', adminTeamRouter(ctx));
  api.use('/staff', staffWorkRouter(ctx));
  api.use('/admin', adminClubRouter(ctx));
  api.use('/admin', adminAbsencesRouter(ctx));
  api.use('/admin', adminAiCallsRouter(ctx));
  api.use('/admin', adminMeasurementsRouter(ctx));
  const feedWrites = writeLimit(60); // uploads, posts and stories count together
  api.use('/media', mediaRouter(ctx, feedWrites));
  const community = feedRouters(ctx, feedWrites);
  api.use('/feed', community.feed);
  api.use('/posts', community.posts);
  api.use('/saved', community.saved);
  api.use('/stories', community.stories);
  if (env.NODE_ENV === 'test') api.use('/_rbac', rbacProbeRouter(env));
  app.use('/api', api);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
