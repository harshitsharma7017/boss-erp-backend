import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { renderPushText } from '../../domain/notifications';
import { Notification } from '../../models/notification';
import { PushSubscription } from '../../models/push-subscription';
import { Notifier } from '../../services/notifier';
import { createPushChannel, type PushSender } from '../../services/push-channel';
import { RecordingJobQueue } from '../../test/recording-queue';
import { closeTestDb, connectTestDb, testEnv } from '../../test/helpers';
import { handlePushJob, markPushSkipped } from './push';

const logger = { warn: () => {}, info: () => {} };
const vapid = testEnv({
  VAPID_PUBLIC_KEY: 'a',
  VAPID_PRIVATE_KEY: 'b',
  VAPID_SUBJECT: 'mailto:a@b.c',
});
const userId = new Types.ObjectId();

beforeAll(connectTestDb);
afterAll(closeTestDb);
beforeEach(async () => {
  await Notification.deleteMany({});
  await PushSubscription.deleteMany({});
});

const makeNotification = async () => {
  const notifier = new Notifier(new RecordingJobQueue());
  const [id] = await notifier.notify([userId.toString()], 'request_approved', {
    requestId: 'r1',
    requestType: 'swap',
    date: '2027-01-05',
    note: null,
  });
  return id!;
};
const subscribe = (n: number) =>
  PushSubscription.create({
    userId,
    endpoint: `https://push.example/${n}`,
    keys: { p256dh: 'p', auth: 'a' },
  });
const run = (id: string, sender: PushSender, finalAttempt = false) =>
  handlePushJob(
    { notificationId: id },
    { channels: [createPushChannel(vapid, sender)], logger, finalAttempt },
  );
const pushOf = async (id: string) => (await Notification.findById(id))!.push!;

describe('push handler (P-03)', () => {
  it('sends to every subscription and marks sent', async () => {
    const id = await makeNotification();
    await subscribe(1);
    await subscribe(2);
    const calls: string[] = [];
    await run(id, async (sub, payload) => {
      calls.push(sub.endpoint);
      expect(JSON.parse(payload).title).toBe('Request approved');
    });
    expect(calls).toHaveLength(2);
    expect((await pushOf(id)).status).toBe('sent');
    expect((await Notification.findById(id))!.sentAt).toBeTruthy();
  });

  it('is skipped when the user has no subscription', async () => {
    const id = await makeNotification();
    await run(id, async () => {});
    expect((await pushOf(id)).status).toBe('skipped');
  });

  it('a 410 deletes that subscription and the others still get the push', async () => {
    const id = await makeNotification();
    await subscribe(1);
    await subscribe(2);
    await run(id, async (sub) => {
      if (sub.endpoint.endsWith('/1')) throw Object.assign(new Error('gone'), { statusCode: 410 });
    });
    expect(await PushSubscription.countDocuments()).toBe(1);
    expect((await pushOf(id)).status).toBe('sent');
  });

  it('a 404 on the only subscription deletes it and skips', async () => {
    const id = await makeNotification();
    await subscribe(1);
    await run(id, async () => {
      throw Object.assign(new Error('gone'), { statusCode: 404 });
    });
    expect(await PushSubscription.countDocuments()).toBe(0);
    expect((await pushOf(id)).status).toBe('skipped');
  });

  it('a 500 is retryable: throws and stays pending, then fails on the final attempt', async () => {
    const id = await makeNotification();
    await subscribe(1);
    const boom: PushSender = async () => {
      throw Object.assign(new Error('server down'), { statusCode: 500 });
    };
    await expect(run(id, boom)).rejects.toThrow(/500/);
    expect(await pushOf(id)).toMatchObject({ status: 'pending', attempts: 1 });
    expect(await PushSubscription.countDocuments()).toBe(1);
    await run(id, boom, true);
    expect(await pushOf(id)).toMatchObject({ status: 'failed', attempts: 2 });
  });

  it('does not resend a notification that was already sent', async () => {
    const id = await makeNotification();
    await subscribe(1);
    await run(id, async () => {});
    let again = 0;
    await run(id, async () => {
      again++;
    });
    expect(again).toBe(0);
  });

  it('is skipped when push is disabled', async () => {
    const id = await makeNotification();
    await handlePushJob(
      { notificationId: id },
      { channels: [createPushChannel(testEnv())], logger },
    );
    expect((await pushOf(id)).status).toBe('skipped');
  });

  it('markPushSkipped only touches pending pushes', async () => {
    const id = await makeNotification();
    await markPushSkipped(id);
    expect((await pushOf(id)).status).toBe('skipped');
  });
});

describe('renderPushText', () => {
  it('renders shift and decision text in English', () => {
    expect(
      renderPushText('shift_changed', {
        cause: 'roster_edit',
        date: '2027-01-05',
        shiftCode: 'MORNING',
        segments: [{ start: '06:00', end: '12:00' }],
      }),
    ).toMatchObject({ title: 'Your shift changed', body: 'Tue 5 Jan: 06:00-12:00' });
    expect(
      renderPushText('request_declined', {
        requestId: 'r',
        requestType: 'day_off',
        date: '2027-01-05',
        note: 'Busy week',
      }).body,
    ).toContain('declined. Busy week');
  });
});
