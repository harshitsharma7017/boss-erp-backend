import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { renderPushText } from './domain/notifications/render';
import { runBadgeSweep } from './jobs/handlers/badge-sweep';
import { NoopJobQueue } from './jobs/queue';
import { BadgeAward } from './models/badge-award';
import { BodyMeasurement } from './models/body-measurement';
import { CheckIn } from './models/check-in';
import { Notification } from './models/notification';
import { User } from './models/user';
import { awardBadges } from './services/progress/badges';
import { Notifier } from './services/notifier';
import { createUser, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
// 10:00 IST on Friday 2026-12-18. Injected, so the tests pass on any date and at any hour.
const now = new Date('2026-12-18T04:30:00Z');
const app = createApp({ env: testEnv(), clock: () => now });
const notifier = new Notifier(new NoopJobQueue());
let member: Agent;
let memberId: string;

beforeAll(async () => {
  await connectTestDb();
  await Promise.all([BadgeAward.syncIndexes(), BodyMeasurement.syncIndexes()]);
  await createUser('owner');
  memberId = String((await createUser('member', { firstName: 'Aarav' }))._id);
  member = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  await Promise.all([
    BadgeAward.deleteMany({}),
    BodyMeasurement.deleteMany({}),
    CheckIn.deleteMany({}),
    Notification.deleteMany({}),
  ]);
  await User.updateOne({ _id: memberId }, { $set: { status: 'active' } });
});

const istAt = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);
const visits = (dates: string[], hhmm = '10:00') =>
  CheckIn.insertMany(dates.map((date) => ({ memberId, date, at: istAt(date, hhmm) })));
const day = (n: number) => new Date(Date.UTC(2026, 11, 18 - n)).toISOString().slice(0, 10);

describe('badges (ANA-20)', () => {
  it('awards each earned badge once, with one badge_earned notification each', async () => {
    await visits(
      Array.from({ length: 10 }, (_, i) => day(i * 3)),
      '06:30',
    );
    expect(await awardBadges(memberId, now, { notifier })).toEqual([
      'first_visit',
      'visits_10',
      'early',
    ]);
    expect(await awardBadges(memberId, now, { notifier })).toEqual([]);
    const notes = await Notification.find({ userId: memberId, type: 'badge_earned' }).lean();
    expect(notes.map((n) => (n.payload as { badgeId: string }).badgeId).sort()).toEqual([
      'early',
      'first_visit',
      'visits_10',
    ]);
    const award = (await BadgeAward.findOne({ badgeId: 'early' }).lean())!;
    expect(award).toMatchObject({ rulesVersion: 1 });
    expect(award.awardedAt.toISOString()).toBe(now.toISOString());
  });

  it('keeps an award after the check-in behind it is voided', async () => {
    await visits([day(0)]);
    await awardBadges(memberId, now, { notifier });
    await CheckIn.updateMany({}, { $set: { voidedAt: now } });
    await awardBadges(memberId, now, { notifier });
    expect(await BadgeAward.countDocuments({ memberId, badgeId: 'first_visit' })).toBe(1);
  });

  it('awards from the measurement hook: four weeks tracked and 2 kg down', async () => {
    for (const [d, w] of [
      [day(21), 82.4],
      [day(14), 81.5],
      [day(7), 80.9],
      [day(0), 80.4],
    ] as const) {
      expect(
        (await send(member, 'post', '/api/members/me/measurements', { date: d, weightKg: w }))
          .status,
      ).toBe(201);
    }
    const held = (await BadgeAward.find({ memberId }).lean()).map((b) => b.badgeId).sort();
    expect(held).toEqual(['down_2kg', 'tracker_4w']);
    const badges = (await member.get('/api/members/me/badges')).body;
    expect(badges.earned).toBe(2);
    expect(badges.badges.find((b: { id: string }) => b.id === 'down_2kg').earned).toBe(true);
    // Badges are awarded before XP is rebuilt, so their +50 each is in the same request's total.
    const levels = (await member.get('/api/members/me/levels')).body;
    expect(levels.xp).toBeGreaterThanOrEqual(100);
  });

  it('stays quiet for a suspended member but still records the award', async () => {
    await User.updateOne({ _id: memberId }, { $set: { status: 'suspended' } });
    await visits([day(0)]);
    expect(await awardBadges(memberId, now, { notifier })).toEqual(['first_visit']);
    expect(await Notification.countDocuments({ type: 'badge_earned' })).toBe(0);
  });

  it('the sweep catches up and is idempotent', async () => {
    await visits([day(0), day(1)]);
    expect(await runBadgeSweep(now, { notifier })).toEqual({ members: 1, awarded: 1, failed: 0 });
    expect(await runBadgeSweep(now, { notifier })).toEqual({ members: 1, awarded: 0, failed: 0 });
    expect(await Notification.countDocuments({ type: 'badge_earned' })).toBe(1);
  });

  it('push text names the badge and opens Progress', () => {
    expect(renderPushText('badge_earned', { badgeId: 'protein' })).toEqual({
      title: 'New badge',
      body: 'You earned Protein pro',
      url: '/member/progress',
      tag: 'badge-protein',
    });
  });
});
