import { Queue, Worker, type Job } from 'bullmq';
import type { Logger } from 'pino';
import type { Env } from '../config/env';
import { createPushChannel } from '../services/push-channel';
import { handlePushJob } from './handlers/push';
import { runBuddySweep } from './handlers/buddy-sweep';
import { runMediaSweep } from './handlers/media-sweep';
import { createMediaStore } from '../services/media/factory';
import { runMissedSweep } from './handlers/missed-sweep';
import { runRenewalSweep } from './handlers/renewal-sweep';
import { createMessageChannel } from '../services/messaging/factory';
import { Notifier } from '../services/notifier';
import { BullJobQueue, NOTIFICATIONS_QUEUE, createRedis } from './queue';

export const ATTENDANCE_QUEUE = 'attendance';
export const BUDDY_QUEUE = 'buddy';
export const FEED_QUEUE = 'feed';
export const BUSINESS_QUEUE = 'business';
/** Hourly from 09:00 to 20:00 IST, so a sweep after downtime catches up inside the reminder hours. */
export const RENEWAL_SWEEP_CRON = { pattern: '0 9-20 * * *', tz: 'Asia/Kolkata' } as const;
export const MEDIA_SWEEP_EVERY_MS = 900_000;
export const SWEEP_EVERY_MS = 300_000;
export const BUDDY_SWEEP_EVERY_MS = 60_000;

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
  const notifier = new Notifier(pushQueue, logger);

  const notifications = new Worker(
    NOTIFICATIONS_QUEUE,
    (job: Job<{ notificationId: string }>) =>
      handlePushJob(job.data, {
        channels,
        logger,
        finalAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
      }),
    { connection, concurrency: 5, ...prefix },
  );
  const attendance = new Worker(
    ATTENDANCE_QUEUE,
    async () => {
      const marked = await runMissedSweep(new Date());
      if (marked > 0) logger.info({ marked }, 'missed sweep');
    },
    { connection, concurrency: 1, ...prefix },
  );
  const buddy = new Worker(
    BUDDY_QUEUE,
    async () => {
      const r = await runBuddySweep(new Date(), { notifier });
      if (r.remindersSent + r.remindersSkipped + r.invitesExpired > 0) {
        logger.info(r, 'buddy sweep');
      }
    },
    { connection, concurrency: 1, ...prefix },
  );
  const store = createMediaStore(env);
  const feed = new Worker(
    FEED_QUEUE,
    async () => {
      const r = await runMediaSweep(new Date(), { store });
      if (r.orphans + r.removed + r.expiredStories + r.expiredMeals + r.held > 0)
        logger.info(r, 'media sweep');
    },
    { connection, concurrency: 1, ...prefix },
  );
  const messageChannel = createMessageChannel();
  const business = new Worker(
    BUSINESS_QUEUE,
    async () => {
      const r = await runRenewalSweep(new Date(), { notifier, channel: messageChannel, logger });
      if (r.sent + r.skipped + r.failed > 0) logger.info(r, 'renewal sweep');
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
  await businessScheduler.upsertJobScheduler('renewal-sweep', RENEWAL_SWEEP_CRON, {
    name: 'renewal-sweep',
    data: {},
  });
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
