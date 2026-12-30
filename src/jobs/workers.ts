import { Queue, Worker, type Job } from 'bullmq';
import type { Logger } from 'pino';
import type { Env } from '../config/env';
import { createPushChannel } from '../services/push-channel';
import { handlePushJob } from './handlers/push';
import { handleWhatsAppJob } from './handlers/whatsapp';
import type { NotificationChannel } from '../domain/notifications';
import { createWhatsAppSender, type WhatsAppSender } from '../services/whatsapp/client';
import { runBuddySweep } from './handlers/buddy-sweep';
import { runMediaSweep } from './handlers/media-sweep';
import { createMediaStore } from '../services/media/factory';
import { runMissedSweep } from './handlers/missed-sweep';
import { BUSINESS_JOBS, RENEWAL_SWEEP_CRON, runBusinessJob } from './business-jobs';
import { Notifier } from '../services/notifier';
import { BullJobQueue, NOTIFICATIONS_QUEUE, createRedis } from './queue';
import { runSystem } from '../lib/gym-context';
import { forEachGym } from '../lib/gyms';

export const ATTENDANCE_QUEUE = 'attendance';
export const BUDDY_QUEUE = 'buddy';
export const FEED_QUEUE = 'feed';
export const BUSINESS_QUEUE = 'business';
export { RENEWAL_SWEEP_CRON };
export const MEDIA_SWEEP_EVERY_MS = 900_000;
export const SWEEP_EVERY_MS = 300_000;
export const BUDDY_SWEEP_EVERY_MS = 60_000;

export interface NotificationJobDeps {
  channels: NotificationChannel[];
  /** Null when WhatsApp is off: a queued job is then marked skipped. */
  sender: WhatsAppSender | null;
  sendTo: 'all' | string[];
  logger: Pick<Logger, 'warn' | 'info'>;
}

/** One job of the notifications queue, by name; an unknown name is logged and ignored. */
export async function runNotificationJob(
  job: Pick<Job<{ notificationId: string }>, 'name' | 'data' | 'attemptsMade' | 'opts'>,
  deps: NotificationJobDeps,
): Promise<void> {
  const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
  const { channels, sender, sendTo, logger } = deps;
  if (job.name === 'push') {
    await handlePushJob(job.data, { channels, logger, finalAttempt });
  } else if (job.name === 'whatsapp') {
    await handleWhatsAppJob(job.data, {
      sender,
      sendTo,
      now: new Date(),
      logger,
      finalAttempt,
    });
  } else {
    logger.warn({ job: job.name }, 'unknown notification job ignored');
  }
}

export interface RunningWorkers {
  close(): Promise<void>;
}

/**
 * Starts the notifications, attendance, buddy, feed and business workers with their schedulers
 * (5 min missed-sweep, 60 s buddy-sweep, 15 min media-sweep, hourly 09:00 to 20:00 IST renewal-sweep).
 */
export async function startWorkers(
  env: Pick<
    Env,
    | 'REDIS_URL'
    | 'pushEnabled'
    | 'VAPID_PUBLIC_KEY'
    | 'VAPID_PRIVATE_KEY'
    | 'VAPID_SUBJECT'
    | 'fcm'
    | 'apns'
    | 'whatsapp'
    | 'MEDIA_STORE'
    | 'MEDIA_DIR'
    | 'mediaPublicBase'
  >,
  logger: Logger,
  opts: { prefix?: string } = {},
): Promise<RunningWorkers> {
  if (!env.REDIS_URL) throw new Error('REDIS_URL is required to run workers');
  const connection = createRedis(env.REDIS_URL);
  const prefix = opts.prefix ? { prefix: opts.prefix } : {};
  const channels = [createPushChannel(env)];
  // The buddy sweep creates notifications, so this process needs its own queue to enqueue pushes.
  const pushQueue = new BullJobQueue(env.REDIS_URL, opts.prefix);
  const notifier = new Notifier(pushQueue, logger, { whatsapp: env.whatsapp !== null });
  const deps: NotificationJobDeps = {
    channels,
    sender: env.whatsapp ? createWhatsAppSender(env.whatsapp) : null,
    sendTo: env.whatsapp?.sendTo ?? [],
    logger,
  };

  const notifications = new Worker(
    NOTIFICATIONS_QUEUE,
    // One notification by id; notifications are personal (not gym-scoped), so no gym filter.
    (job: Job<{ notificationId: string }>) => runSystem(() => runNotificationJob(job, deps)),
    { connection, concurrency: 5, ...prefix },
  );
  const attendance = new Worker(
    ATTENDANCE_QUEUE,
    async () => {
      // Every sweep runs once per active gym (docs/multi-gym-plan.md, "Jobs").
      await forEachGym(logger, async (gymId) => {
        const marked = await runMissedSweep(new Date());
        if (marked > 0) logger.info({ marked, gymId }, 'missed sweep');
      });
    },
    { connection, concurrency: 1, ...prefix },
  );
  const buddy = new Worker(
    BUDDY_QUEUE,
    async () => {
      await forEachGym(logger, async (gymId) => {
        const r = await runBuddySweep(new Date(), { notifier });
        if (r.remindersSent + r.remindersSkipped + r.invitesExpired > 0) {
          logger.info({ ...r, gymId }, 'buddy sweep');
        }
      });
    },
    { connection, concurrency: 1, ...prefix },
  );
  const store = createMediaStore(env);
  const feed = new Worker(
    FEED_QUEUE,
    async () => {
      await forEachGym(logger, async (gymId) => {
        const r = await runMediaSweep(new Date(), { store });
        if (r.orphans + r.removed + r.expiredStories + r.expiredMeals + r.held > 0)
          logger.info({ ...r, gymId }, 'media sweep');
      });
    },
    { connection, concurrency: 1, ...prefix },
  );
  const business = new Worker(
    BUSINESS_QUEUE,
    async (job: Job) => {
      await forEachGym(logger, (gymId) =>
        runBusinessJob(job.name, new Date(), {
          notifier,
          logger: gymId ? logger.child({ gymId }) : logger,
        }),
      );
    },
    { connection, concurrency: 1, ...prefix },
  );
  for (const w of [notifications, attendance, buddy, feed, business]) {
    w.on('failed', (job, err) => logger.warn({ job: job?.id, err: err.message }, 'job failed'));
  }

  const scheduler = new Queue(ATTENDANCE_QUEUE, { connection, ...prefix });
  await scheduler.upsertJobScheduler(
    'missed-sweep',
    { every: SWEEP_EVERY_MS },
    { name: 'missed-sweep', data: {} },
  );
  const buddyScheduler = new Queue(BUDDY_QUEUE, { connection, ...prefix });
  await buddyScheduler.upsertJobScheduler(
    'buddy-sweep',
    { every: BUDDY_SWEEP_EVERY_MS },
    { name: 'buddy-sweep', data: {} },
  );
  const feedScheduler = new Queue(FEED_QUEUE, { connection, ...prefix });
  await feedScheduler.upsertJobScheduler(
    'media-sweep',
    { every: MEDIA_SWEEP_EVERY_MS },
    { name: 'media-sweep', data: {} },
  );
  const businessScheduler = new Queue(BUSINESS_QUEUE, { connection, ...prefix });
  for (const [name, { cron }] of Object.entries(BUSINESS_JOBS)) {
    await businessScheduler.upsertJobScheduler(name, cron, { name, data: {} });
  }
  logger.info(
    'workers started (notifications, attendance, buddy, feed, business; sweeps every 5 min, 60 s and 15 min, renewals hourly 09:00 to 20:00 IST)',
  );

  return {
    async close() {
      await Promise.all([
        notifications.close(),
        attendance.close(),
        buddy.close(),
        feed.close(),
        business.close(),
        feedScheduler.close(),
        businessScheduler.close(),
        scheduler.close(),
        buddyScheduler.close(),
        pushQueue.close(),
      ]);
      connection.disconnect();
    },
  };
}
