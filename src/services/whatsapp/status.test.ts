import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ReminderMessageState } from '../../contract';
import { runInGym, runSystem, setFallbackScope } from '../../lib/gym-context';
import { Notification, type WhatsAppStatus } from '../../models/notification';
import { RenewalReminder } from '../../models/renewal-reminder';
import { TEST_GYM_ID } from '../../test/gym-scope';
import { closeTestDb, connectTestDb } from '../../test/helpers';
import { applyStatusEvents, markWhatsAppSkipped, settleWhatsApp, syncReminder } from './status';

// No gym scope: the job and the webhook run outside every request.
beforeAll(async () => {
  await connectTestDb();
  setFallbackScope(undefined);
});
afterAll(async () => {
  setFallbackScope({ kind: 'gym', gymId: TEST_GYM_ID });
  await closeTestDb();
});
beforeEach(async () => {
  await Notification.deleteMany({});
  await runSystem(async () => await RenewalReminder.deleteMany({}));
});

async function make(status: WhatsAppStatus, message: ReminderMessageState = 'queued') {
  const membershipId = new Types.ObjectId();
  const messageId = `wamid.${membershipId}`;
  const n = await Notification.create({
    userId: new Types.ObjectId(),
    type: 'renewal_reminder',
    payload: {
      membershipId: String(membershipId),
      stage: 'd7',
      endDate: '2027-01-05',
      planName: 'Gym',
    },
    whatsapp: {
      status,
      at: new Date(),
      ...(['sent', 'delivered', 'read'].includes(status) ? { messageId } : {}),
    },
  });
  await runInGym(
    TEST_GYM_ID,
    async () =>
      await RenewalReminder.create({
        membershipId,
        memberId: n.userId,
        stage: 'd7',
        status: 'sent',
        notificationId: n._id,
        message,
        at: new Date(),
      }),
  );
  return { id: n.id as string, messageId };
}
const statusOf = async (id: string) => (await Notification.findById(id))!.whatsapp!.status;
const rowOf = (id: string) =>
  runSystem(async () => (await RenewalReminder.findOne({ notificationId: id }))!.message);

describe('WhatsApp state', () => {
  it.each([
    ['sent', 'delivered', 'delivered'],
    ['sent', 'read', 'read'],
    ['sent', 'failed', 'failed'],
    ['delivered', 'read', 'read'],
    ['delivered', 'failed', 'delivered'],
    ['delivered', 'sent', 'delivered'],
    ['read', 'delivered', 'read'],
    ['read', 'failed', 'read'],
    ['failed', 'delivered', 'failed'],
    ['sent', 'sent', 'sent'],
  ] as const)('WA-15: %s + %s webhook -> %s', async (from, event, to) => {
    const { id, messageId } = await make('sent');
    await Notification.updateOne({ _id: id }, { 'whatsapp.status': from });
    expect(await applyStatusEvents([{ id: messageId, status: event, error: null }])).toEqual([]);
    expect(await statusOf(id)).toBe(to);
  });

  it('WA-15: returns unknown ids and changes nothing', async () => {
    const { id } = await make('sent');
    expect(await applyStatusEvents([{ id: 'wamid.other', status: 'read', error: null }])).toEqual([
      'wamid.other',
    ]);
    expect(await statusOf(id)).toBe('sent');
  });

  it('WA-12: a failed webhook turns the reminder from sent into failed', async () => {
    const { id, messageId } = await make('sent', 'sent');
    await applyStatusEvents([{ id: messageId, status: 'failed', error: 'meta_131026 x' }]);
    expect(await rowOf(id)).toBe('failed');
    expect((await Notification.findById(id))!.whatsapp!.lastError).toBe('meta_131026 x');
  });

  it('WA-12: each state maps to the reminder, and sent cannot undo failed', async () => {
    for (const [status, message] of [
      ['sent', 'sent'],
      ['read', 'sent'],
      ['failed', 'failed'],
      ['skipped', 'not_configured'],
      ['pending', 'queued'],
      ['sending', 'queued'],
    ] as const) {
      const { id } = await make(status);
      await syncReminder(id);
      expect(await rowOf(id)).toBe(message);
    }
    const late = await make('sent', 'failed');
    await syncReminder(late.id);
    expect(await rowOf(late.id)).toBe('failed');
    await syncReminder(late.id, true);
    expect(await rowOf(late.id)).toBe('sent');
  });

  it('skips only a pending message', async () => {
    const pending = await make('pending');
    await markWhatsAppSkipped(pending.id, 'no_phone');
    expect(await statusOf(pending.id)).toBe('skipped');
    expect(await rowOf(pending.id)).toBe('not_configured');
    const sent = await make('sent', 'sent');
    await markWhatsAppSkipped(sent.id);
    expect(await statusOf(sent.id)).toBe('sent');
  });

  it('writes a message id once, over an interrupted failure too', async () => {
    const { id } = await make('failed');
    const set = { status: 'sent' as const, messageId: 'wamid.a' };
    expect(await settleWhatsApp(id, ['sending', 'failed'], set)).toBe(true);
    expect(
      await settleWhatsApp(id, ['sending', 'failed', 'sent'], { ...set, messageId: 'wamid.b' }),
    ).toBe(false);
  });
});
