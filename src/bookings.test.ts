import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { Booking } from './models/booking';
import { BuddyProfile } from './models/buddy-profile';
import { Notification } from './models/notification';
import { renderPushText } from './domain/notifications/render';
import { assertNoPersonalData } from './test/assert-no-phone';
import {
  clearBuddy,
  matchUp,
  memberAgent,
  seedProfile,
  syncBuddyIndexes,
  testClock,
} from './test/buddy-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { RecordingJobQueue } from './test/recording-queue';
import { send } from './test/roster-helpers';

// 2026-12-11 10:00 UTC = 15:30 IST (Friday)
const START = new Date('2026-12-11T10:00:00Z');
const clock = testClock(START);
const queue = new RecordingJobQueue();
const app = createApp({ env: testEnv(), clock, queue });

beforeAll(async () => {
  await connectTestDb();
  await syncBuddyIndexes();
});
afterAll(closeTestDb);
beforeEach(async () => {
  clock.set(START);
  queue.pushes.length = 0;
  await clearBuddy();
});

async function matched() {
  const a = await seedProfile('Aarav');
  const k = await seedProfile('Kabir');
  const match = await matchUp(a, k);
  return {
    a,
    k,
    match,
    aa: await memberAgent(app, 'Aarav'),
    ka: await memberAgent(app, 'Kabir'),
  };
}
const book = (agent: Awaited<ReturnType<typeof memberAgent>>, matchId: string, body?: object) =>
  send(agent, 'post', `/api/buddy/matches/${matchId}/book`, body ?? {});

describe('booking (B-05)', () => {
  it('suggests the next occurrence of the shared slot', async () => {
    const { aa, match } = await matched();
    const res = await aa.get(`/api/buddy/matches/${match.id}/booking-suggestion`);
    expect(res.body).toEqual({ date: '2026-12-11', startTime: '18:30' });
  });

  it('an empty body books the suggestion with reminders at -120 and -15 min, and tells the partner', async () => {
    const { a, k, match, aa, ka } = await matched();
    const res = await book(aa, match.id);
    expect(res.status).toBe(201);
    const b = res.body.booking;
    expect(b).toMatchObject({
      date: '2026-12-11',
      startTime: '18:30',
      durationMin: 60,
      status: 'booked',
      startsAt: '2026-12-11T13:00:00.000Z',
      partner: { id: k.id, firstName: 'Kabir', role: 'member' },
    });
    expect(
      b.reminders.map((r: { kind: string; sendAt: string; status: string }) => [
        r.kind,
        r.sendAt,
        r.status,
      ]),
    ).toEqual([
      ['2h', '2026-12-11T11:00:00.000Z', 'pending'],
      ['15m', '2026-12-11T12:45:00.000Z', 'pending'],
    ]);
    const doc = (await Booking.findById(b.id))!;
    expect(doc.memberIds.map(String).sort()).toEqual([a.id, k.id].sort());
    const n = await Notification.find({ userId: k._id, type: 'booking_created' });
    expect(n).toHaveLength(1);
    expect(queue.pushes).toEqual([n[0]!.id]);
    expect(renderPushText('booking_created', n[0]!.payload)).toMatchObject({
      title: 'Session booked',
      body: 'Aarav booked Fri 11 Dec, 6:30 PM for you both.',
    });
    expect(await Notification.countDocuments({ userId: a._id })).toBe(0);
    // Both members see it, each with the other as partner.
    const mine = await ka.get('/api/buddy/bookings');
    expect(mine.body.bookings[0].partner.firstName).toBe('Aarav');
    assertNoPersonalData(res.body);
    assertNoPersonalData(mine.body);
  });

  it('a late booking leaves the 2 h reminder skipped', async () => {
    const { match, aa } = await matched();
    const res = await book(aa, match.id, { date: '2026-12-11', startTime: '17:00' });
    expect(res.body.booking.reminders.map((r: { status: string }) => r.status)).toEqual([
      'skipped',
      'pending',
    ]);
  });

  it('validates the time: off-grid, too soon, too far', async () => {
    const { match, aa } = await matched();
    const code = async (body: object) => {
      const r = await book(aa, match.id, body);
      return [r.status, r.body.error.code];
    };
    expect(await code({ date: '2026-12-12', startTime: '18:15' })).toEqual([400, 'invalid_slot']);
    expect(await code({ date: '2026-12-11', startTime: '15:30' })).toEqual([
      400,
      'session_too_soon',
    ]);
    expect(await code({ date: '2026-12-26', startTime: '18:30' })).toEqual([
      400,
      'session_too_far',
    ]);
    expect((await book(aa, match.id, { date: '2026-12-12' })).status).toBe(400);
  });

  it('same time again gives booking_exists; overlapping with another match gives booking_conflict', async () => {
    const { a, match, aa } = await matched();
    await book(aa, match.id, { date: '2026-12-12', startTime: '18:00' });
    const dup = await book(aa, match.id, { date: '2026-12-12', startTime: '18:00' });
    expect([dup.status, dup.body.error.code]).toEqual([409, 'booking_exists']);
    const cara = await seedProfile('Cara');
    const m2 = await matchUp(a, cara);
    const clash = await book(aa, m2.id, { date: '2026-12-12', startTime: '18:30' });
    expect([clash.status, clash.body.error.code]).toEqual([409, 'booking_conflict']);
    const ok = await book(aa, m2.id, { date: '2026-12-12', startTime: '19:00' });
    expect(ok.status).toBe(201);
  });

  it('at most 3 upcoming sessions per match', async () => {
    const { match, aa } = await matched();
    for (const d of ['12', '13', '14']) {
      expect((await book(aa, match.id, { date: `2026-12-${d}`, startTime: '18:00' })).status).toBe(
        201,
      );
    }
    const over = await book(aa, match.id, { date: '2026-12-15', startTime: '18:00' });
    expect([over.status, over.body.error.code]).toEqual([409, 'booking_limit']);
  });

  it('only a participant of an active match can book it', async () => {
    const { match } = await matched();
    await seedProfile('Cara');
    const res = await book(await memberAgent(app, 'Cara'), match.id);
    expect([res.status, res.body.error.code]).toEqual([404, 'match_not_found']);
  });

  it('lists upcoming (ascending) and past sessions, and rejects a bad scope', async () => {
    const { match, aa } = await matched();
    await book(aa, match.id, { date: '2026-12-13', startTime: '18:00' });
    await book(aa, match.id, { date: '2026-12-12', startTime: '18:00' });
    const up = await aa.get('/api/buddy/bookings?scope=upcoming');
    expect(up.body.bookings.map((b: { date: string }) => b.date)).toEqual([
      '2026-12-12',
      '2026-12-13',
    ]);
    clock.advance(36 * 3600_000);
    expect((await aa.get('/api/buddy/bookings?scope=upcoming')).body.bookings).toHaveLength(1);
    expect((await aa.get('/api/buddy/bookings?scope=past')).body.bookings).toHaveLength(1);
    expect((await aa.get('/api/buddy/bookings?scope=x')).status).toBe(400);
  });

  it('cancel tells the partner and cancels the reminders; it cannot be repeated or done after the start', async () => {
    const { a, k, match, aa, ka } = await matched();
    const created = await book(aa, match.id, { date: '2026-12-12', startTime: '18:00' });
    const id = created.body.booking.id;
    queue.pushes.length = 0;
    const res = await send(ka, 'post', `/api/buddy/bookings/${id}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body.booking.status).toBe('cancelled');
    expect(res.body.booking.reminders.map((r: { status: string }) => r.status)).toEqual([
      'cancelled',
      'cancelled',
    ]);
    const n = await Notification.find({ userId: a._id, type: 'booking_cancelled' });
    expect(n).toHaveLength(1);
    expect(queue.pushes).toEqual([n[0]!.id]);
    expect(renderPushText('booking_cancelled', n[0]!.payload).body).toBe(
      'Your session on Sat 12 Dec, 6:00 PM was cancelled.',
    );
    const again = await send(ka, 'post', `/api/buddy/bookings/${id}/cancel`);
    expect([again.status, again.body.error.code]).toEqual([409, 'booking_not_cancellable']);

    const second = await book(aa, match.id, { date: '2026-12-12', startTime: '19:00' });
    clock.set(new Date('2026-12-12T13:30:00Z')); // 19:00 IST has started
    const late = await send(aa, 'post', `/api/buddy/bookings/${second.body.booking.id}/cancel`);
    expect([late.status, late.body.error.code]).toEqual([409, 'booking_not_cancellable']);
    void k;
  });

  it('a non-participant gets 404 booking_not_found', async () => {
    const { match, aa } = await matched();
    const created = await book(aa, match.id);
    await seedProfile('Cara');
    const res = await send(
      await memberAgent(app, 'Cara'),
      'post',
      `/api/buddy/bookings/${created.body.booking.id}/cancel`,
    );
    expect([res.status, res.body.error.code]).toEqual([404, 'booking_not_found']);
  });

  it('the match carries its next booking', async () => {
    const { match, aa } = await matched();
    expect((await aa.get('/api/buddy/matches')).body.matches[0].nextBooking).toBeNull();
    await book(aa, match.id, { date: '2026-12-13', startTime: '18:00' });
    await book(aa, match.id, { date: '2026-12-12', startTime: '18:00' });
    const m = (await aa.get('/api/buddy/matches')).body.matches[0];
    expect(m.nextBooking).toMatchObject({ date: '2026-12-12', partner: { firstName: 'Kabir' } });
    assertNoPersonalData(m);
  });
});

describe('opt-out cancels sessions (B-11)', () => {
  it('future sessions are cancelled and the partner is told; the leaver loses their notifications', async () => {
    const { a, k, match, aa, ka } = await matched();
    await book(aa, match.id, { date: '2026-12-12', startTime: '18:00' });
    queue.pushes.length = 0;
    expect((await send(aa, 'delete', '/api/buddy/profile')).status).toBe(204);
    const b = (await Booking.findOne())!;
    expect([b.status, b.cancelReason]).toEqual(['cancelled', 'opt_out']);
    expect(b.reminders.map((r) => r.status)).toEqual(['cancelled', 'cancelled']);
    expect(await Notification.countDocuments({ userId: k._id, type: 'booking_cancelled' })).toBe(1);
    expect(queue.pushes).toHaveLength(1);
    expect(await Notification.countDocuments({ userId: a._id })).toBe(0);
    expect(await BuddyProfile.countDocuments({ memberId: a._id })).toBe(0);
    expect((await ka.get('/api/buddy/bookings')).body.bookings).toEqual([]);
  });
});
