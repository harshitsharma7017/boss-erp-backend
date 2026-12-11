import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { AuditLog } from './models/audit-log';
import { Block } from './models/block';
import { Booking } from './models/booking';
import { BuddyInvite, pairKey } from './models/buddy-invite';
import { BuddyMatch } from './models/buddy-match';
import { Notification } from './models/notification';
import { reminderSchedule } from './domain/buddy';
import { assertNoPersonalData } from './test/assert-no-phone';
import {
  clearBuddy,
  createMember,
  matchUp,
  memberAgent,
  seedProfile,
  syncBuddyIndexes,
  testClock,
} from './test/buddy-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { RecordingJobQueue } from './test/recording-queue';
import { send } from './test/roster-helpers';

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

const block = (agent: Awaited<ReturnType<typeof memberAgent>>, userId: string) =>
  send(agent, 'post', '/api/blocks', { userId });

describe('blocks (B-06)', () => {
  it('severs the pair silently: invites cancelled, match ended, sessions cancelled, notifications gone', async () => {
    const a = await seedProfile('Aarav');
    const k = await seedProfile('Kabir');
    const match = await matchUp(a, k);
    const starts = new Date('2026-12-12T13:00:00Z');
    const booking = await Booking.create({
      matchId: match._id,
      memberIds: [a._id, k._id],
      createdBy: a._id,
      date: '2026-12-12',
      startTime: '18:30',
      startsAt: starts,
      reminders: reminderSchedule(starts, START),
    });
    await Notification.create({
      userId: k._id,
      type: 'booking_created',
      payload: {
        bookingId: booking.id,
        memberId: a.id,
        firstName: 'Aarav',
        date: '2026-12-12',
        startTime: '18:30',
      },
    });
    const aa = await memberAgent(app, 'Aarav');
    const res = await block(aa, k.id);
    expect(res.status).toBe(201);
    expect(res.body.block.user).toEqual({ id: k.id, firstName: 'Kabir', role: 'member' });
    assertNoPersonalData(res.body);

    expect((await BuddyMatch.findById(match._id))!.status).not.toBe('active');
    expect((await Booking.findById(booking._id))!.status).toBe('cancelled');
    expect((await Booking.findById(booking._id))!.reminders.map((r) => r.status)).not.toContain(
      'pending',
    );
    // Kabir is not told anything and his stale notification is gone.
    expect(await Notification.countDocuments({ userId: k._id })).toBe(0);
    expect(queue.pushes).toEqual([]);
    expect(await AuditLog.countDocuments({ action: 'block.create' })).toBe(1);
  });

  it('neither member sees the other and an invite either way is unavailable', async () => {
    const a = await seedProfile('Aarav');
    const k = await seedProfile('Kabir');
    const aa = await memberAgent(app, 'Aarav');
    const ka = await memberAgent(app, 'Kabir');
    expect((await aa.get('/api/buddy/top-match')).body.candidate).not.toBeNull();
    await BuddyInvite.create({
      fromId: k._id,
      toId: a._id,
      pairKey: pairKey(a.id, k.id),
      expiresAt: new Date('2026-12-18T00:00:00Z'),
    });
    expect((await block(aa, k.id)).status).toBe(201);
    expect((await BuddyInvite.findOne())!.status).toBe('cancelled');
    expect((await aa.get('/api/buddy/top-match')).body.candidate).toBeNull();
    expect((await ka.get('/api/buddy/top-match')).body.candidate).toBeNull();
    for (const [who, other] of [
      [aa, k],
      [ka, a],
    ] as const) {
      const r = await send(who, 'post', '/api/buddy/invites', { memberId: other.id });
      expect([r.status, r.body.error.code]).toEqual([409, 'candidate_unavailable']);
    }
  });

  it('is idempotent, listable and unblock restores nothing', async () => {
    const a = await seedProfile('Aarav');
    const k = await seedProfile('Kabir');
    const match = await matchUp(a, k);
    const aa = await memberAgent(app, 'Aarav');
    expect((await block(aa, k.id)).status).toBe(201);
    expect((await block(aa, k.id)).status).toBe(200);
    expect(await Block.countDocuments()).toBe(1);
    const list = await aa.get('/api/blocks');
    expect(list.body.blocks).toHaveLength(1);
    expect(list.body.blocks[0].user).toEqual({ id: k.id, firstName: 'Kabir', role: 'member' });
    assertNoPersonalData(list.body);

    const del = await send(aa, 'delete', `/api/blocks/${k.id}`);
    expect(del.status).toBe(204);
    expect((await aa.get('/api/blocks')).body.blocks).toEqual([]);
    expect((await BuddyMatch.findById(match._id))!.status).not.toBe('active');
    expect((await send(aa, 'delete', `/api/blocks/${k.id}`)).body.error.code).toBe(
      'block_not_found',
    );
    expect(await AuditLog.countDocuments({ action: 'block.delete' })).toBe(1);
  });

  it('rejects self, unknown and non-member targets', async () => {
    const a = await seedProfile('Aarav');
    const aa = await memberAgent(app, 'Aarav');
    expect((await block(aa, a.id)).body.error.code).toBe('block_self');
    expect((await block(aa, '64b000000000000000000000')).body.error.code).toBe('user_not_found');
    expect((await block(aa, 'nope')).status).toBe(404);
    const trainer = await createMember('Trainer');
    await trainer.updateOne({ role: 'trainer' });
    expect((await block(aa, trainer.id)).status).toBe(404);
  });

  it('allows 20 new blocks an hour', async () => {
    await seedProfile('Aarav');
    const aa = await memberAgent(app, 'Aarav');
    for (let i = 0; i < 20; i++) {
      const m = await createMember(`Other${i}`);
      expect((await block(aa, m.id)).status).toBe(201);
    }
    const extra = await createMember('Extra');
    const res = await block(aa, extra.id);
    expect([res.status, res.body.error.code]).toEqual([429, 'rate_limited']);
    clock.advance(3_600_001);
    expect((await block(aa, extra.id)).status).toBe(201);
  });
});
