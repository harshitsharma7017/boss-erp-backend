import { Queue, Worker, type Job } from 'bullmq';
import type { Logger } from 'pino';
import type { Env } from '../config/env';
import { createPushChannel } from '../services/push-channel';
import { handlePushJob } from './handlers/push';
import { runMissedSweep } from './handlers/missed-sweep';
import { NOTIFICATIONS_QUEUE, createRedis } from './queue';

export const ATTENDANCE_QUEUE = 'attendance';
export const SWEEP_EVERY_MS = 300_000;

export interface RunningWorkers {
  close(): Promise<void>;
}

/** Starts the notifications worker, the attendance worker and the 5-minute missed-sweep scheduler. */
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
  for (const w of [notifications, attendance]) {
    w.on('failed', (job, err) => logger.warn({ job: job?.id, err: err.message }, 'job failed'));
  }

  const scheduler = new Queue(ATTENDANCE_QUEUE, { connection, ...prefix });
  await scheduler.upsertJobScheduler(
    'missed-sweep',
    { every: SWEEP_EVERY_MS },
    { name: 'missed-sweep', data: {} },
  );
  logger.info('workers started (notifications, attendance, missed-sweep every 5 min)');

  return {
    async close() {
      await Promise.all([notifications.close(), attendance.close(), scheduler.close()]);
      connection.disconnect();
    },
  };
}
