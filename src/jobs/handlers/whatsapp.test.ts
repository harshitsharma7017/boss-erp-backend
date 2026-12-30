import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationEventType } from '../../contract';
import { Notification } from '../../models/notification';
import { RenewalReminder } from '../../models/renewal-reminder';
import { User } from '../../models/user';
import { createWhatsAppSender, type FetchLike } from '../../services/whatsapp/client';
import { newMember } from '../../test/finance-helpers';
import { closeTestDb, connectTestDb, testEnv } from '../../test/helpers';
import { handleWhatsAppJob, type WhatsAppJobContext } from './whatsapp';

const LISTED = '+919000000001';

beforeAll(async () => {
  await connectTestDb();
});
afterAll(closeTestDb);
beforeEach(async () => {
  await Notification.deleteMany({});
  await RenewalReminder.deleteMany({});
  await User.deleteMany({});
});

const accept = () =>
  vi.fn<FetchLike>(
    async () => new Response(JSON.stringify({ messages: [{ id: `wamid.${Math.random()}` }] })),
  );
const answer = (status: number, body: unknown) =>
  vi.fn<FetchLike>(async () => new Response(JSON.stringify(body), { status }));

const context = (
  fetchImpl: FetchLike,
  over: Partial<WhatsAppJobContext> = {},
): WhatsAppJobContext => ({
  sender: createWhatsAppSender({ phoneNumberId: '1', accessToken: 't' }, fetchImpl),
  sendTo: [LISTED],
  now: new Date(),
  logger: { warn: vi.fn() },
  ...over,
});
const run = (id: string, fetchImpl: FetchLike, over: Partial<WhatsAppJobContext> = {}) =>
  handleWhatsAppJob({ notificationId: id }, context(fetchImpl, over));

const shift = (over: object = {}) => ({
  cause: 'roster_edit',
  date: '2027-01-05',
  shiftCode: 'MORNING',
  segments: [{ start: '06:00', end: '12:00' }],
  ...over,
});
const notification = async (
  userId: string,
  over: { type?: NotificationEventType; payload?: object; createdAt?: Date } = {},
) =>
  (
    await Notification.create({
      userId,
      type: over.type ?? 'shift_changed',
      payload: over.payload ?? shift(),
      whatsapp: { status: 'pending', at: new Date() },
      ...(over.createdAt ? { createdAt: over.createdAt } : {}),
    })
  ).id as string;
const listed = async (phone = LISTED, over: object = {}) =>
  (await newMember('Aarav', { phone, ...over })).id as string;
const stateOf = async (id: string) => (await Notification.findById(id))!.whatsapp!;

const reminder = async (userId: string) => {
  const membershipId = new Types.ObjectId();
  const id = await notification(userId, {
    type: 'renewal_reminder',
    payload: {
      membershipId: String(membershipId),
      stage: 'd7',
      endDate: '2027-01-05',
      planName: 'Gym',
    },
  });
  await RenewalReminder.create({
    membershipId,
    memberId: userId,
    stage: 'd7',
    status: 'sent',
    notificationId: id,
    message: 'queued',
    at: new Date(),
  });
  return { id, message: async () => (await RenewalReminder.findOne({ membershipId }))!.message };
};

describe('who can be messaged (WHATSAPP_SEND_TO)', () => {
  it('WA-10: with a list, blocks every other number however it was stored', async () => {
    const others = [
      '+919000000002',
      '9000000002',
      '09000000003',
      '91 90000-00004',
      '+91 (90000) 00005',
      '00919000000006',
      'p:+919000000007',
      '+9190000000010',
      '+19000000001',
      '+449000000001',
      '900000001',
      'not a number',
    ];
    const fetchImpl = accept();
    for (const phone of others) {
      const id = await notification(await listed(phone));
      await run(id, fetchImpl);
      const state = await stateOf(id);
      expect([phone, state.status]).toEqual([phone, 'skipped']);
      expect(['not_allowed', 'no_phone']).toContain(state.lastError);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sends to a listed number in another format, as +91 digits', async () => {
    const fetchImpl = accept();
    const id = await notification(await listed('90000 00001'));
    await run(id, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(JSON.parse(fetchImpl.mock.calls[0]![1].body as string).to).toBe(LISTED);
    expect((await stateOf(id)).status).toBe('sent');
  });

  it('sends nothing when SEND_TO is unset: the environment is rejected, or WhatsApp is off', async () => {
    const config = {
      REDIS_URL: 'redis://x',
      WHATSAPP_PHONE_NUMBER_ID: '1',
      WHATSAPP_ACCESS_TOKEN: 't',
      WHATSAPP_APP_SECRET: 'a'.repeat(16),
      WHATSAPP_VERIFY_TOKEN: 'v'.repeat(16),
    };
    expect(() => testEnv(config)).toThrow(/set together/);
    expect(() => testEnv({ ...config, WHATSAPP_SEND_TO: '' })).toThrow(/set together/);
    expect(testEnv().whatsapp).toBeNull();

    // What the worker builds from that: no sender and an empty list.
    const id = await notification(await listed());
    await handleWhatsAppJob(
      { notificationId: id },
      { sender: null, sendTo: [], now: new Date(), logger: { warn: vi.fn() } },
    );
    expect(await stateOf(id)).toMatchObject({ status: 'skipped', lastError: 'off' });

    const fetchImpl = accept();
    const empty = await notification(await listed('+919000000009'));
    await run(empty, fetchImpl, { sendTo: [] });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('"all" lets any Indian mobile through', async () => {
    const fetchImpl = accept();
    await run(await notification(await listed('9000000002')), fetchImpl, { sendTo: 'all' });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});

describe('at most once', () => {
  it('WA-06: two concurrent runs of one job make one call', async () => {
    const fetchImpl = accept();
    const { id, message } = await reminder(await listed());
    await Promise.all([run(id, fetchImpl), run(id, fetchImpl)]);
    await run(id, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(await stateOf(id)).toMatchObject({ status: 'sent', attempts: 1 });
    expect(await message()).toBe('sent');
  });

  it('WA-07: a job found sending is failed with no call', async () => {
    const fetchImpl = accept();
    const { id, message } = await reminder(await listed());
    await Notification.updateOne({ _id: id }, { 'whatsapp.status': 'sending' });
    await run(id, fetchImpl);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await stateOf(id)).toMatchObject({ status: 'failed', lastError: 'interrupted' });
    expect(await message()).toBe('failed');
  });

  it('a send accepted after a duplicate run marked it interrupted ends sent', async () => {
    const { id, message } = await reminder(await listed());
    const fetchImpl = vi.fn<FetchLike>(async () => {
      await run(id, accept()); // the stalled-job duplicate, while this call is in flight
      expect((await stateOf(id)).status).toBe('failed');
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.real' }] }));
    });
    await run(id, fetchImpl);
    expect(await stateOf(id)).toMatchObject({ status: 'sent', messageId: 'wamid.real' });
    expect(await message()).toBe('sent');
  });

  it('retries only a retryable result, and fails on the final attempt', async () => {
    const busy = answer(400, { error: { code: 130429, message: 'busy' } });
    const { id, message } = await reminder(await listed());
    await expect(run(id, busy)).rejects.toThrow('meta_130429 busy');
    expect(await stateOf(id)).toMatchObject({ status: 'pending', attempts: 1 });
    expect(await message()).toBe('queued');
    await run(id, busy, { finalAttempt: true });
    expect(await stateOf(id)).toMatchObject({ status: 'failed', attempts: 2 });
    expect(await message()).toBe('failed');
  });

  it('WA-12 and WA-16: a refusal fails at once, logging ids and the error only', async () => {
    const warn = vi.fn();
    const fetchImpl = answer(400, {
      error: { code: 131030, message: `${LISTED} is not allowed` },
    });
    const { id, message } = await reminder(await listed());
    await run(id, fetchImpl, { logger: { warn } });
    expect(await message()).toBe('failed');
    expect(warn.mock.calls[0]![0]).toEqual({
      notificationId: id,
      lastError: 'meta_131030 # is not allowed',
    });
    expect((await stateOf(id)).lastError).not.toContain('9000000001');
  });
});

describe('skips', () => {
  it('WA-10 and WA-12: missing, inactive, phoneless or unlisted users get no call', async () => {
    const fetchImpl = accept();
    for (const [reason, userId] of [
      ['no_user', new Types.ObjectId().toString()],
      ['inactive', await listed(LISTED, { status: 'suspended' })],
      ['no_phone', (await newMember('NoPhone', { phone: undefined })).id as string],
      ['not_allowed', await listed('+919000000002')],
    ] as const) {
      const { id, message } = await reminder(userId);
      await run(id, fetchImpl);
      expect(await stateOf(id)).toMatchObject({ status: 'skipped', lastError: reason });
      expect(await message()).toBe('not_configured');
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('WA-11: a notification older than 24 h is skipped', async () => {
    const fetchImpl = accept();
    const userId = await listed();
    const createdAt = new Date('2027-01-01T00:00:00Z');
    const old = await notification(userId, { createdAt });
    await run(old, fetchImpl, { now: new Date('2027-01-02T00:00:01Z') });
    expect(await stateOf(old)).toMatchObject({ status: 'skipped', lastError: 'stale' });
    const fresh = await notification(userId, { createdAt });
    await run(fresh, fetchImpl, { now: new Date('2027-01-02T00:00:00Z') });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('WA-09: of two edits of one trainer-day, only the newest is sent', async () => {
    const fetchImpl = accept();
    const userId = await listed();
    const createdAt = new Date();
    // The same creation time: the id decides.
    const first = await notification(userId, { createdAt });
    const second = await notification(userId, {
      createdAt,
      payload: shift({ cause: 'request', shiftCode: 'OFF', segments: [] }),
    });
    await run(first, fetchImpl);
    await run(second, fetchImpl);
    expect(await stateOf(first)).toMatchObject({ status: 'skipped', lastError: 'superseded' });
    expect((await stateOf(second)).status).toBe('sent');
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('WA-09: a shift-type change and a day edit on one date both send', async () => {
    const fetchImpl = accept();
    const userId = await listed();
    const day = await notification(userId);
    const type = await notification(userId, { payload: shift({ cause: 'shift_type' }) });
    const otherCode = await notification(userId, {
      payload: shift({ cause: 'shift_type', shiftCode: 'EVENING' }),
    });
    for (const id of [day, type, otherCode]) await run(id, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('fails a bad payload without a call', async () => {
    const fetchImpl = accept();
    const id = await notification(await listed(), { payload: { cause: 'x' } });
    await run(id, fetchImpl);
    expect(await stateOf(id)).toMatchObject({ status: 'failed', lastError: 'bad_payload' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
