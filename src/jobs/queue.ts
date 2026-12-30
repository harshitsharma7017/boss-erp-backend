import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { Env } from '../config/env';

export const NOTIFICATIONS_QUEUE = 'notifications';

export interface JobQueue {
  enqueuePush(notificationId: string): Promise<void>;
  enqueueWhatsApp(notificationId: string, delayMs?: number): Promise<void>;
  close(): Promise<void>;
}

/** Redis connection for BullMQ. maxRetriesPerRequest must be null for workers. */
export const createRedis = (url: string) => new Redis(url, { maxRetriesPerRequest: null });

export class BullJobQueue implements JobQueue {
  private readonly connection: Redis;
  private readonly queue: Queue;

  constructor(url: string, prefix?: string) {
    this.connection = createRedis(url);
    this.queue = new Queue(NOTIFICATIONS_QUEUE, {
      connection: this.connection,
      ...(prefix ? { prefix } : {}),
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: true,
      },
    });
  }

  async enqueuePush(notificationId: string): Promise<void> {
    await this.queue.add('push', { notificationId }, { jobId: notificationId });
  }

  async enqueueWhatsApp(notificationId: string, delayMs = 0): Promise<void> {
    await this.queue.add(
      'whatsapp',
      { notificationId },
      // BullMQ rejects ':' in a job id.
      {
        jobId: `wa-${notificationId}`,
        delay: delayMs,
        attempts: 5,
        backoff: { type: 'exponential', delay: 30_000 },
      },
    );
  }

  async close(): Promise<void> {
    await this.queue.close();
    this.connection.disconnect();
  }
}

/** Used when REDIS_URL is unset: nothing is sent; the callbacks let the caller mark the message skipped. */
export class NoopJobQueue implements JobQueue {
  constructor(
    private readonly logger?: Pick<Logger, 'warn'>,
    private readonly onSkipped?: (notificationId: string) => Promise<void>,
    private readonly onWhatsAppSkipped?: (notificationId: string, reason: string) => Promise<void>,
  ) {}

  async enqueuePush(notificationId: string): Promise<void> {
    this.logger?.warn({ notificationId }, 'REDIS_URL is not set; push not queued');
    await this.onSkipped?.(notificationId);
  }

  async enqueueWhatsApp(notificationId: string): Promise<void> {
    this.logger?.warn({ notificationId }, 'REDIS_URL is not set; WhatsApp not queued');
    await this.onWhatsAppSkipped?.(notificationId, 'no_queue');
  }

  async close(): Promise<void> {}
}

export function createJobQueue(
  env: Pick<Env, 'REDIS_URL'>,
  logger: Logger,
  onSkipped?: (notificationId: string) => Promise<void>,
): JobQueue {
  return env.REDIS_URL ? new BullJobQueue(env.REDIS_URL) : new NoopJobQueue(logger, onSkipped);
}
