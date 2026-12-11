import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Booking } from '../../models/booking';
import { BuddyInvite, pairKey } from '../../models/buddy-invite';
import { Notification } from '../../models/notification';
import { User } from '../../models/user';
import { Notifier } from '../../services/notifier';
import { clearBuddy, matchUp, seedProfile, syncBuddyIndexes } from '../../test/buddy-helpers';
import { closeTestDb, connectTestDb } from '../../test/helpers';
import { RecordingJobQueue } from '../../test/recording-queue';
import { reminderSchedule } from '../../domain/buddy';
import { runBuddySweep } from './buddy-sweep';

const queue = new RecordingJobQueue();
const notifier = new Notifier(queue);
const BOOKED_AT = new Date('2026-12-11T10:00:00Z');
const STARTS = new Date('2026-12-12T13:00:00Z'); // 18:30 IST
// reminders: 11:00Z (2 h) and 12:45Z (15 min)

beforeAll(async () => {
  await connectTestDb();
  await syncBuddyIndexes();
});
afterAll(closeTestDb);
beforeEach(async () => {
  queue.pushes.length = 0;
  await clearBuddy();
});

async function booking() {
  const a = await seedProfile('Aarav');
  const k = await seedProfile('Kabir');
  const m = await matchUp(a, k);
  const b = await Booking.create({
    matchId: m._id,
    memberIds: [a._id, k._id],
    createdBy: a._id,
    date: '2026-12-12',
    startTime: '18:30',
    startsAt: STARTS,
    reminders: reminderSchedule(STARTS, BOOKED_AT),
  });
  return { a, k, b };
}
const at = (iso: string) => new Date(iso);

describe('runBuddySweep reminders (B-05)', () => {
  it('sends nothing 1 ms before sendAt, then both members get the reminder with a push', async () => {
    const { a, k } = await booking();
    expect(await runBuddySweep(at('2026-12-12T10:59:59.999Z'), { notifier })).toEqual({
      remindersSent: 0,
      remindersSkipped: 0,
      invitesExpired: 0,
    });
    expect(await Notification.countDocuments()).toBe(0);

    const r = await runBuddySweep(at('2026-12-12T11:00:00Z'), { notifier });
    expect(r.remindersSent).toBe(1);
    const items = await Notification.find({ type: 'booking_reminder' });
    expect(items).toHaveLength(2);
    const forAarav = items.find((n) => String(n.userId) === a.id)!;
    expect(forAarav.payload).toMatchObject({
      kind: '2h',
      firstName: 'Kabir',
      memberId: k.id,
      date: '2026-12-12',
      startTime: '18:30',
    });
    expect(queue.pushes.sort()).toEqual(items.map((n) => n.id).sort());
  });

  it('a rerun sends nothing twice; the 15-minute reminder follows later', async () => {
    await booking();
    await runBuddySweep(at('2026-12-12T11:05:00Z'), { notifier });
    const again = await runBuddySweep(at('2026-12-12T11:06:00Z'), { notifier });
    expect(again.remindersSent).toBe(0);
    expect(await Notification.countDocuments({ type: 'booking_reminder' })).toBe(2);
    await runBuddySweep(at('2026-12-12T12:45:00Z'), { notifier });
    expect(await Notification.countDocuments({ type: 'booking_reminder' })).toBe(4);
    const b = (await Booking.findOne())!;
    expect(b.reminders.map((r) => r.status)).toEqual(['sent', 'sent']);
  });

  it('concurrent sweeps send each reminder once', async () => {
    await booking();
    await Promise.all([
      runBuddySweep(at('2026-12-12T11:05:00Z'), { notifier }),
      runBuddySweep(at('2026-12-12T11:05:00Z'), { notifier }),
    ]);
    expect(await Notification.countDocuments({ type: 'booking_reminder' })).toBe(2);
  });

  it('a cancelled booking sends nothing', async () => {
    const { b } = await booking();
    await Booking.updateOne({ _id: b._id }, { status: 'cancelled' });
    expect((await runBuddySweep(at('2026-12-12T12:50:00Z'), { notifier })).remindersSent).toBe(0);
    expect(await Notification.countDocuments()).toBe(0);
  });

  it('a session that has started gives skipped, not sent', async () => {
    await booking();
    const r = await runBuddySweep(at('2026-12-12T13:30:00Z'), { notifier });
    expect(r).toMatchObject({ remindersSent: 0, remindersSkipped: 2 });
    expect((await Booking.findOne())!.reminders.map((x) => x.status)).toEqual([
      'skipped',
      'skipped',
    ]);
    expect(await Notification.countDocuments()).toBe(0);
  });

  it('a suspended member is not notified', async () => {
    const { k } = await booking();
    await User.updateOne({ _id: k._id }, { status: 'suspended' });
    await runBuddySweep(at('2026-12-12T11:05:00Z'), { notifier });
    const items = await Notification.find({ type: 'booking_reminder' });
    expect(items).toHaveLength(1);
    expect(String(items[0]!.userId)).not.toBe(k.id);
  });
});

describe('runBuddySweep invite expiry', () => {
  it('marks pending invites past expiresAt as expired', async () => {
    const a = await seedProfile('Aarav');
    const k = await seedProfile('Kabir');
    await BuddyInvite.create({
      fromId: a._id,
      toId: k._id,
      pairKey: pairKey(a.id, k.id),
      expiresAt: at('2026-12-18T00:00:00Z'),
    });
    expect((await runBuddySweep(at('2026-12-17T00:00:00Z'), { notifier })).invitesExpired).toBe(0);
    expect((await runBuddySweep(at('2026-12-18T00:00:01Z'), { notifier })).invitesExpired).toBe(1);
    expect((await BuddyInvite.findOne())!.status).toBe('expired');
  });
});
