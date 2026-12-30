import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Notification } from '../models/notification';
import { Notifier } from '../services/notifier';
import { closeTestDb, connectTestDb, testEnv } from '../test/helpers';
import { createLogger } from '../lib/logger';
import { ATTENDANCE_QUEUE, BUDDY_QUEUE, BUSINESS_QUEUE, FEED_QUEUE, startWorkers } from './workers';
import { BullJobQueue, createRedis } from './queue';

// Runs only with a real Redis: REDIS_URL=redis://127.0.0.1:6379 npm test
const REDIS_URL = process.env.REDIS_URL;

describe.skipIf(!REDIS_URL)('BullMQ with a real Redis', () => {
  const prefix = `test-${randomUUID()}`;
  const env = testEnv({ REDIS_URL });
  let queue: BullJobQueue;
  let workers: Awaited<ReturnType<typeof startWorkers>>;

  beforeAll(async () => {
    await connectTestDb();
    queue = new BullJobQueue(REDIS_URL!, prefix);
    workers = await startWorkers(env, createLogger(env), { prefix });
  });

  afterAll(async () => {
    await workers.close();
    await queue.close();
    // Remove only this run's keys.
    const redis = createRedis(REDIS_URL!);
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length > 0) await redis.del(keys);
    redis.disconnect();
    await closeTestDb();
  });

  it('processes a push job: the worker marks the notification (push is disabled here, so skipped)', async () => {
    const notifier = new Notifier(queue);
    const ids = await notifier.notify([new Types.ObjectId().toString()], 'request_declined', {
      requestId: 'r',
      requestType: 'swap',
      date: '2027-01-05',
      note: null,
    });
    await notifier.dispatch(ids);
    await expect
      .poll(async () => (await Notification.findById(ids[0]))!.push!.status, { timeout: 10_000 })
      .toBe('skipped');
  });

  it('WA-01: a whatsapp job with WhatsApp off ends skipped', async () => {
    const notifier = new Notifier(queue, undefined, { whatsapp: true });
    const ids = await notifier.notify([new Types.ObjectId().toString()], 'request_declined', {
      requestId: 'r',
      requestType: 'swap',
      date: '2027-01-05',
      note: null,
    });
    await notifier.dispatch(ids);
    await expect
      .poll(async () => (await Notification.findById(ids[0]))!.whatsapp!.status, {
        timeout: 10_000,
      })
      .toBe('skipped');
  });

  it('registers the missed-sweep scheduler', async () => {
    const q = new Queue(ATTENDANCE_QUEUE, { connection: createRedis(REDIS_URL!), prefix });
    const schedulers = await q.getJobSchedulers();
    expect(schedulers.map((s) => s.key)).toContain('missed-sweep');
    expect(schedulers.find((s) => s.key === 'missed-sweep')!.every).toBe(300_000);
    await q.close();
  });

  it('registers the buddy-sweep scheduler (every 60 s)', async () => {
    const q = new Queue(BUDDY_QUEUE, { connection: createRedis(REDIS_URL!), prefix });
    const schedulers = await q.getJobSchedulers();
    expect(schedulers.find((s) => s.key === 'buddy-sweep')!.every).toBe(60_000);
    await q.close();
  });

  it('registers the media-sweep scheduler (every 15 min)', async () => {
    const q = new Queue(FEED_QUEUE, { connection: createRedis(REDIS_URL!), prefix });
    const schedulers = await q.getJobSchedulers();
    expect(schedulers.find((s) => s.key === 'media-sweep')!.every).toBe(900_000);
    await q.close();
  });

  it('registers the renewal-sweep scheduler (hourly 09:00 to 20:00 IST)', async () => {
    const q = new Queue(BUSINESS_QUEUE, { connection: createRedis(REDIS_URL!), prefix });
    const schedulers = await q.getJobSchedulers();
    const sweep = schedulers.find((s) => s.key === 'renewal-sweep')!;
    expect(sweep.pattern).toBe('0 9-20 * * *');
    expect(sweep.tz).toBe('Asia/Kolkata');
    await q.close();
  });

  it('registers the xp-sweep scheduler (daily 09:15 IST)', async () => {
    const q = new Queue(BUSINESS_QUEUE, { connection: createRedis(REDIS_URL!), prefix });
    const schedulers = await q.getJobSchedulers();
    const sweep = schedulers.find((s) => s.key === 'xp-sweep')!;
    expect(sweep.pattern).toBe('15 9 * * *');
    expect(sweep.tz).toBe('Asia/Kolkata');
    await q.close();
  });

  it('registers the absence-sweep scheduler (hourly at :05, 09:00 to 20:00 IST)', async () => {
    const q = new Queue(BUSINESS_QUEUE, { connection: createRedis(REDIS_URL!), prefix });
    const schedulers = await q.getJobSchedulers();
    const sweep = schedulers.find((s) => s.key === 'absence-sweep')!;
    expect(sweep.pattern).toBe('5 9-20 * * *');
    expect(sweep.tz).toBe('Asia/Kolkata');
    await q.close();
  });
});
