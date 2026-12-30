import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { addDays, todayIst } from './domain/roster-rules';
import { Notification } from './models/notification';
import { PushSubscription } from './models/push-subscription';
import { RosterEntry } from './models/roster-entry';
import { assertNoPhone } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { RecordingJobQueue } from './test/recording-queue';
import { createTrainer, seedRosterBasics, send } from './test/roster-helpers';

const queue = new RecordingJobQueue();
let app: Express;
let owner: ReturnType<typeof request.agent>;
let trainer: ReturnType<typeof request.agent>;
let member: ReturnType<typeof request.agent>;
let trainerId: string;

const TODAY = todayIst();
const TOMORROW = addDays(TODAY, 1);
const YESTERDAY = addDays(TODAY, -1);

beforeAll(async () => {
  await connectTestDb();
  await createUser('owner');
  await createUser('member');
  trainerId = (await createUser('trainer')).id;
  app = createApp({
    env: testEnv({
      VAPID_PUBLIC_KEY: 'pub',
      VAPID_PRIVATE_KEY: 'priv',
      VAPID_SUBJECT: 'mailto:a@b.c',
    }),
    queue,
  });
  owner = await loginAs(app, 'owner');
  trainer = await loginAs(app, 'trainer');
  member = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  await seedRosterBasics();
  await Notification.deleteMany({});
  await PushSubscription.deleteMany({});
  queue.pushes.length = 0;
});

const put = (date: string, shiftCode: string, extra: object = {}) =>
  send(owner, 'put', '/api/roster/entries', { trainerId, date, shiftCode, ...extra });

describe('R-02 shift_changed message', () => {
  it('a change on or after today notifies the trainer and enqueues a push', async () => {
    expect((await put(TOMORROW, 'MORNING')).status).toBe(200);
    const items = await Notification.find({ userId: trainerId });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      type: 'shift_changed',
      payload: { cause: 'roster_edit', date: TOMORROW, shiftCode: 'MORNING' },
    });
    expect(queue.pushes).toEqual([items[0]!.id]);
    expect((await put(TODAY, 'EVENING')).status).toBe(200);
    expect(await Notification.countDocuments()).toBe(2);
  });

  it('a no-op edit, a note-only edit and a past date do not notify', async () => {
    await put(TOMORROW, 'MORNING');
    await Notification.deleteMany({});
    queue.pushes.length = 0;
    await put(TOMORROW, 'MORNING'); // same shift
    await put(TOMORROW, 'MORNING', { note: 'bring keys' }); // note only
    await put(YESTERDAY, 'EVENING'); // past
    expect(await Notification.countDocuments()).toBe(0);
    expect(queue.pushes).toEqual([]);
  });

  it('clearing a day notifies with a null shift; clearing an empty day does not', async () => {
    await put(TOMORROW, 'MORNING');
    await Notification.deleteMany({});
    const res = await send(owner, 'delete', `/api/roster/entries/${trainerId}/${TOMORROW}`);
    expect(res.status).toBe(200);
    const [n] = await Notification.find({});
    expect(n!.payload).toMatchObject({ date: TOMORROW, shiftCode: null, segments: [] });
    await send(owner, 'delete', `/api/roster/entries/${trainerId}/${TOMORROW}`);
    expect(await Notification.countDocuments()).toBe(1);
  });

  it('applying a shift type from a date sends one notification per trainer', async () => {
    const other = await createTrainer('Other');
    for (const date of [addDays(TODAY, 2), addDays(TODAY, 3)]) {
      await put(date, 'MORNING');
      await send(owner, 'put', '/api/roster/entries', {
        trainerId: other.id,
        date,
        shiftCode: 'MORNING',
      });
    }
    await Notification.deleteMany({});
    const res = await send(owner, 'put', '/api/shift-types/MORNING', {
      segments: [{ start: '05:30', end: '11:30' }],
      applyFrom: addDays(TODAY, 2),
    });
    expect(res.status).toBe(200);
    expect(await Notification.countDocuments({ type: 'shift_changed' })).toBe(2);
    const n = await Notification.findOne({ userId: trainerId });
    expect(n!.payload).toMatchObject({ cause: 'shift_type', date: addDays(TODAY, 2) });
    expect(await RosterEntry.countDocuments({ 'segments.start': '05:30' })).toBe(4);
  });
});

describe('notifications API', () => {
  const seed = async (n: number) => {
    for (let i = 0; i < n; i++) {
      await put(addDays(TODAY, i + 1), i % 2 ? 'EVENING' : 'MORNING');
    }
  };

  it('lists own notifications newest first with a cursor and an unread count', async () => {
    await seed(3);
    const first = await trainer.get('/api/notifications?limit=2');
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(2);
    expect(first.body.unreadCount).toBe(3);
    expect(first.body.nextCursor).toBeTruthy();
    expect(first.body.items[0].payload.date).toBe(addDays(TODAY, 3));
    const second = await trainer.get(`/api/notifications?limit=2&cursor=${first.body.nextCursor}`);
    expect(second.body.items).toHaveLength(1);
    expect(second.body.nextCursor).toBeNull();
    assertNoPhone(first.body);
    expect((await member.get('/api/notifications')).body.items).toEqual([]);
  });

  it('marks one read, then all read, and counts unread', async () => {
    await seed(3);
    const list = (await trainer.get('/api/notifications')).body;
    const read = await send(trainer, 'post', `/api/notifications/${list.items[0].id}/read`);
    expect(read.body).toEqual({ unreadCount: 2 });
    expect((await trainer.get('/api/notifications/unread-count')).body).toEqual({ unreadCount: 2 });
    const all = await send(trainer, 'post', '/api/notifications/read-all');
    expect(all.body).toEqual({ unreadCount: 0 });
  });

  it("cannot read someone else's or a missing notification", async () => {
    await seed(1);
    const id = (await trainer.get('/api/notifications')).body.items[0].id;
    const res = await send(member, 'post', `/api/notifications/${id}/read`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('notification_not_found');
    expect((await send(trainer, 'post', '/api/notifications/nope/read')).status).toBe(404);
    expect((await trainer.get('/api/notifications/unread-count')).body.unreadCount).toBe(1);
  });
});

describe('push API (P-03)', () => {
  const sub = { endpoint: 'https://push.example/abc', keys: { p256dh: 'p', auth: 'a' } };

  it('exposes the public key only when push is configured', async () => {
    const res = await trainer.get('/api/push/vapid-public-key');
    expect(res.body).toEqual({
      enabled: true,
      publicKey: 'pub',
      native: { android: false, ios: false },
    });
    const off = createApp({ env: testEnv() });
    const agent = await loginAs(off, 'trainer');
    expect((await agent.get('/api/push/vapid-public-key')).body).toEqual({
      enabled: false,
      publicKey: null,
      native: { android: false, ios: false },
    });
  });

  it('subscribes, reassigns an endpoint to the new caller, and unsubscribes', async () => {
    expect((await send(trainer, 'post', '/api/push/subscribe', sub)).status).toBe(200);
    expect((await send(trainer, 'post', '/api/push/subscribe', sub)).status).toBe(200);
    expect(await PushSubscription.countDocuments()).toBe(1);
    await send(member, 'post', '/api/push/subscribe', sub);
    const [doc] = await PushSubscription.find({});
    expect(doc!.userId.toString()).not.toBe(trainerId);
    // The old owner cannot delete the reassigned subscription.
    await send(trainer, 'delete', '/api/push/subscribe', { endpoint: sub.endpoint });
    expect(await PushSubscription.countDocuments()).toBe(1);
    await send(member, 'delete', '/api/push/subscribe', { endpoint: sub.endpoint });
    expect(await PushSubscription.countDocuments()).toBe(0);
  });

  it('rejects a malformed subscription', async () => {
    const res = await send(trainer, 'post', '/api/push/subscribe', { endpoint: 'nope' });
    expect(res.status).toBe(400);
  });
});

describe('WA-16 WhatsApp state', () => {
  it('is never returned by the API', async () => {
    await Notification.create({
      userId: trainerId,
      type: 'request_declined',
      payload: { requestId: 'r', requestType: 'swap', date: TOMORROW, note: null },
      whatsapp: { status: 'failed', lastError: 'meta_1 x', messageId: 'wamid.x', at: new Date() },
    });
    const res = await trainer.get('/api/notifications').expect(200);
    expect(res.body.items).toHaveLength(1);
    expect(JSON.stringify(res.body)).not.toMatch(/whatsapp|wamid|meta_1/i);
  });
});
