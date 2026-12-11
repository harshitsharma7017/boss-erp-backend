import { Queue, Worker, type Job } from 'bullmq';
import type { Logger } from 'pino';
import type { Env } from '../config/env';
import { createPushChannel } from '../services/push-channel';
import { handlePushJob } from './handlers/push';
import { runBuddySweep } from './handlers/buddy-sweep';
import { runMissedSweep } from './handlers/missed-sweep';
import { Notifier } from '../services/notifier';
import { BullJobQueue, NOTIFICATIONS_QUEUE, createRedis } from './queue';

export const ATTENDANCE_QUEUE = 'attendance';
export const BUDDY_QUEUE = 'buddy';
export const SWEEP_EVERY_MS = 300_000;
export const BUDDY_SWEEP_EVERY_MS = 60_000;

export interface RunningWorkers {
  close(): Promise<void>;
}

/** Starts the notifications, attendance and buddy workers with their schedulers (5 min missed-sweep, 60 s buddy-sweep). */
export async function startWorkers(
  env: Pick<
    Env,
    'REDIS_URL' | 'pushEnabled' | 'VAPID_PUBLIC_KEY' | 'VAPID_PRIVATE_KEY' | 'VAPID_SUBJECT'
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
  for (const w of [notifications, attendance, buddy]) {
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
  logger.info('workers started (notifications, attendance, buddy; sweeps every 5 min and 60 s)');

  return {
    async close() {
      await Promise.all([
        notifications.close(),
        attendance.close(),
        buddy.close(),
        scheduler.close(),
        buddyScheduler.close(),
        pushQueue.close(),
      ]);
      connection.disconnect();
    },
  };
}
