import type request from 'supertest';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { myLevelsSchema } from './contract';
import { makeDeskQr } from './lib/qr';
import { CheckIn } from './models/check-in';
import { CheckInStats } from './models/check-in-stats';
import { ClubSettingsModel } from './models/club-settings';
import { MealLog } from './models/meal-log';
import { Notification } from './models/notification';
import { User } from './models/user';
import { XpEvent } from './models/xp-event';
import { XpStats } from './models/xp-stats';
import { levelFor } from './domain/xp/levels';
import { assertNoPersonalData, assertNoPhone } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import { seedCheckIns, syncCheckInIndexes } from './test/checkin-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { RecordingJobQueue } from './test/recording-queue';
import { send } from './test/roster-helpers';
import { mealBody, seedMeals } from './test/diet-helpers';
import { XP_NOW, XP_TODAY, ledger, statsOf, syncXpIndexes } from './test/xp-helpers';

// XP from check-ins and meals is checked on its own here; badges (and their +50 XP) have their own
// tests in badges.test.ts, so the badge hook is a no-op in this file.
vi.mock('./services/progress/badges', () => ({ afterBadges: () => async () => undefined }));

type Agent = ReturnType<typeof request.agent>;
const env = testEnv();
const queue = new RecordingJobQueue();
const app = createApp({ env, clock: () => XP_NOW, queue });
let admin: Agent;
let owner: Agent;
let member: Agent;
let memberId: string;

const desk = () => makeDeskQr(env.SCAN_QR_SECRET, env.SCAN_LOCATION_ID, XP_NOW).payload;
const checkIn = () => send(member, 'post', '/api/check-ins', { qr: desk() });
const levels = async (agent: Agent = member) =>
  myLevelsSchema.parse((await agent.get('/api/members/me/levels')).body);

beforeAll(async () => {
  await connectTestDb();
  await syncXpIndexes();
  await syncCheckInIndexes();
  await createUser('owner');
  await createUser('admin');
  await createUser('trainer');
  memberId = (await createUser('member')).id;
  admin = await loginAs(app, 'admin');
  owner = await loginAs(app, 'owner');
  member = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  await Promise.all([
    CheckIn.deleteMany({}),
    CheckInStats.deleteMany({}),
    MealLog.deleteMany({}),
    XpEvent.deleteMany({}),
    XpStats.deleteMany({}),
    Notification.deleteMany({}),
    ClubSettingsModel.deleteMany({}),
    User.deleteMany({ email: /^b\d+@/ }),
  ]);
  await User.updateOne({ _id: memberId }, { rankingOptOut: false, status: 'active' });
});

describe('check-ins feed XP within the request (RB-22)', () => {
  it('gives +20 for a check-in', async () => {
    expect((await checkIn()).status).toBe(201);
    expect((await statsOf(memberId))!.total).toBe(20);
    const l = await levels();
    expect(l).toMatchObject({ xp: 20, level: 1, levelStartXp: 0, nextLevelXp: 100 });
    expect(l.recent).toEqual([
      {
        id: expect.any(String),
        date: XP_TODAY,
        source: 'check_in',
        xp: 20,
        mealSlot: null,
        badgeId: null,
      },
    ]);
  });

  it('gives +25 (20 and the streak day) when the check-in continues a run, and a replay adds nothing', async () => {
    await seedCheckIns(memberId, ['2026-12-16']);
    expect((await checkIn()).status).toBe(201);
    const first = await ledger(memberId);
    // The seeded 16 Dec visit earned its own 20; today's adds 20 plus the 5 for continuing the run.
    expect(first.map((e) => `${e.source}:${e.ref}:${e.xp}`)).toEqual([
      'check_in:2026-12-16:20',
      'check_in:2026-12-18:20',
      'streak_day:2026-12-18:5',
    ]);
    expect((await statsOf(memberId))!.total).toBe(45);
    const again = await checkIn();
    expect(again.status).toBe(200);
    expect(again.body.alreadyCheckedIn).toBe(true);
    expect(await ledger(memberId)).toEqual(first);
  });

  it('a void removes the events', async () => {
    await seedCheckIns(memberId, ['2026-12-16']);
    await checkIn();
    const row = (await CheckIn.findOne({ memberId, date: XP_TODAY }))!;
    const res = await send(admin, 'post', `/api/check-ins/${row.id}/void`, {
      reason: 'wrong person',
    });
    expect(res.status).toBe(200);
    expect(await ledger(memberId)).toEqual([
      { source: 'check_in', ref: '2026-12-16', date: '2026-12-16', xp: 20 },
    ]);
    expect((await statsOf(memberId))!.total).toBe(20);
  });

  it('a failing refresh never fails the check-in', async () => {
    const original = XpEvent.bulkWrite.bind(XpEvent);
    XpEvent.bulkWrite = (() => Promise.reject(new Error('boom'))) as never;
    try {
      const res = await checkIn();
      expect(res.status).toBe(201);
    } finally {
      XpEvent.bulkWrite = original as never;
    }
    expect(await CheckIn.countDocuments({ memberId })).toBe(1);
  });
});

describe('meals feed XP (RB-23)', () => {
  const meal = (over: Record<string, unknown> = {}) =>
    send(member, 'post', '/api/diet/meals', mealBody({ date: XP_TODAY, ...over }));

  it('create, update and delete keep the ledger right', async () => {
    const created = await meal();
    expect(created.status).toBe(201);
    expect((await ledger(memberId)).map((e) => `${e.source}:${e.xp}`)).toEqual(['meal:5']);
    expect((await ledger(memberId))[0]!.ref).toBe(created.body.meal.id);
    // The meal moves to yesterday: the ledger event moves with it.
    const id = created.body.meal.id as string;
    const upd = await send(member, 'put', `/api/diet/meals/${id}`, {
      date: '2026-12-17',
      slot: 'dinner',
      items: mealBody().items,
    });
    expect(upd.status).toBe(200);
    expect((await statsOf(memberId))!.total).toBe(5);
    expect(await XpEvent.countDocuments({ memberId })).toBe(1);
    expect((await send(member, 'delete', `/api/diet/meals/${id}`)).status).toBe(204);
    expect(await ledger(memberId)).toEqual([]);
    expect((await statsOf(memberId))!.total).toBe(0);
  });

  it('a replay of the same clientId earns once; the 4th meal of a day earns nothing', async () => {
    const body = mealBody({ date: XP_TODAY });
    await send(member, 'post', '/api/diet/meals', body);
    await send(member, 'post', '/api/diet/meals', body);
    expect((await statsOf(memberId))!.total).toBe(5);
    for (let i = 0; i < 4; i++) await meal();
    expect((await statsOf(memberId))!.total).toBe(15);
  });

  it('drafts never count, and a draft saved with an edit does', async () => {
    const [draft] = await seedMeals(memberId, [
      {
        date: XP_TODAY,
        status: 'draft',
        source: 'ai',
        draftExpiresAt: new Date('2027-06-01T00:00:00Z'),
      },
    ]);
    await meal({ slot: 'breakfast' });
    expect((await statsOf(memberId))!.total).toBe(5);
    const save = await send(member, 'put', `/api/diet/meals/${draft!.id}`, {
      date: XP_TODAY,
      slot: 'lunch',
      items: mealBody().items,
    });
    expect(save.status).toBe(200);
    expect((await statsOf(memberId))!.total).toBe(10);
  });
});

/** A ranked member with `xp` points (month and all-time): the ledger and stats written directly. */
async function ranked(
  name: string,
  xp: number,
  over: Record<string, unknown> = {},
  date = XP_TODAY,
) {
  const u = await createUser('member', {
    email: `b${Math.random().toString(36).slice(2)}@boss.test`,
    firstName: name,
    phone: null,
  });
  if (Object.keys(over).length) await User.updateOne({ _id: u._id }, over);
  if (xp > 0) {
    await XpEvent.create({
      memberId: u._id,
      source: 'badge',
      ref: 'seed',
      date,
      xp,
      badgeId: 'seed',
      rulesVersion: 1,
    });
    await XpStats.create({
      memberId: u._id,
      total: xp,
      level: levelFor(xp),
      notifiedLevel: levelFor(xp),
    });
  }
  return u;
}

describe('leaderboards (RB-26)', () => {
  it('ranks by competition rank (1, 1, 3) and lists staff, suspended, opted-out and zero-XP users nowhere', async () => {
    await XpEvent.create({
      memberId: memberId,
      source: 'badge',
      ref: 'seed',
      date: XP_TODAY,
      xp: 300,
      rulesVersion: 1,
    });
    await XpStats.create({ memberId, total: 300, level: levelFor(300), notifiedLevel: 3 });
    await ranked('Tie', 300);
    await ranked('Top', 900);
    await ranked('Low', 120);
    await ranked('Gone', 5000, { status: 'suspended' });
    await ranked('Hidden', 4000, { rankingOptOut: true });
    await ranked('Zero', 0);
    const staff = await User.findOne({ role: 'trainer' });
    await XpStats.create({ memberId: staff!._id, total: 7000, level: 9, notifiedLevel: 9 });
    await XpEvent.create({
      memberId: staff!._id,
      source: 'badge',
      ref: 's',
      date: XP_TODAY,
      xp: 7000,
      rulesVersion: 1,
    });

    const l = await levels();
    const board = l.leaderboard.allTime;
    expect(board.entries.map((e) => [e.rank, e.firstName, e.xp, e.you])).toEqual([
      [1, 'Top', 900, false],
      [2, expect.stringMatching(/member|Tie/), 300, expect.any(Boolean)],
      [2, expect.stringMatching(/member|Tie/), 300, expect.any(Boolean)],
      [4, 'Low', 120, false],
    ]);
    expect(board.entries.filter((e) => e.you)).toHaveLength(1);
    expect(board.rankedCount).toBe(4);
    expect(board.you).toBeNull();
    expect(l.ranking).toBe('ranked');
    expect(l.leaderboard.month.rankedCount).toBe(4);
    for (const name of ['Gone', 'Hidden', 'Zero', 'trainer']) {
      expect(JSON.stringify(l.leaderboard)).not.toContain(name);
    }
  });

  it('the month board counts this IST month only; all-time keeps the total', async () => {
    await ranked('Old', 800, {}, '2026-11-20');
    await ranked('New', 50);
    const l = await levels();
    expect(l.leaderboard.month.entries.map((e) => [e.firstName, e.xp])).toEqual([['New', 50]]);
    expect(l.leaderboard.allTime.entries.map((e) => [e.firstName, e.xp])).toEqual([
      ['Old', 800],
      ['New', 50],
    ]);
    expect(l.ranking).toBe('unranked');
    expect(l.leaderboard.allTime.entries.every((e) => !e.you)).toBe(true);
  });

  it('a caller outside the top 10 gets board.you', async () => {
    for (let i = 0; i < 11; i++) await ranked(`R${i}`, 1000 + i * 10);
    await XpEvent.create({
      memberId,
      source: 'badge',
      ref: 'seed',
      date: XP_TODAY,
      xp: 100,
      rulesVersion: 1,
    });
    await XpStats.create({ memberId, total: 100, level: 2, notifiedLevel: 2 });
    const l = await levels();
    for (const board of [l.leaderboard.month, l.leaderboard.allTime]) {
      expect(board.entries).toHaveLength(10);
      expect(board.entries.some((e) => e.you)).toBe(false);
      expect(board.you).toEqual({ rank: 12, firstName: 'member', xp: 100, level: 2, you: true });
      expect(board.rankedCount).toBe(12);
    }
  });

  it('an opted-out caller is not counted and gets no row', async () => {
    await User.updateOne({ _id: memberId }, { rankingOptOut: true });
    await XpEvent.create({
      memberId,
      source: 'badge',
      ref: 'seed',
      date: XP_TODAY,
      xp: 500,
      rulesVersion: 1,
    });
    await XpStats.create({ memberId, total: 500, level: 4, notifiedLevel: 4 });
    await ranked('Other', 200);
    const l = await levels();
    expect(l.ranking).toBe('opted_out');
    expect(l.xp).toBe(500);
    for (const board of [l.leaderboard.month, l.leaderboard.allTime]) {
      expect(board.you).toBeNull();
      expect(board.rankedCount).toBe(1);
      expect(board.entries.map((e) => e.firstName)).toEqual(['Other']);
    }
  });

  it('is member only', async () => {
    expect((await owner.get('/api/members/me/levels')).status).toBe(403);
    expect((await admin.get('/api/members/me/levels')).status).toBe(403);
  });
});

describe('leaderboard privacy (RB-27)', () => {
  it('with names off every row, the caller included, has firstName null; the keys are exactly rank, firstName, xp, level, you', async () => {
    await ClubSettingsModel.create({ key: 'default', leaderboardNames: false });
    await XpEvent.create({
      memberId,
      source: 'badge',
      ref: 'seed',
      date: XP_TODAY,
      xp: 250,
      rulesVersion: 1,
    });
    await XpStats.create({ memberId, total: 250, level: 3, notifiedLevel: 3 });
    await ranked('Aarav', 900);
    for (let i = 0; i < 11; i++) await ranked(`X${i}`, 2000 + i);
    const l = await levels();
    const all = [
      ...l.leaderboard.allTime.entries,
      ...l.leaderboard.month.entries,
      l.leaderboard.allTime.you!,
      l.leaderboard.month.you!,
    ];
    expect(all.length).toBeGreaterThan(10);
    for (const e of all) {
      expect(e.firstName).toBeNull();
      expect(Object.keys(e).sort()).toEqual(['firstName', 'level', 'rank', 'xp', 'you']);
    }
    expect(l.leaderboard.allTime.you!.you).toBe(true);
    expect(JSON.stringify(l)).not.toContain('Aarav');
  });

  it('with names on only first names appear, and no phone, email or id', async () => {
    await ranked('Aarav', 900);
    const res = await member.get('/api/members/me/levels');
    expect(res.body.leaderboard.allTime.entries[0].firstName).toBe('Aarav');
    assertNoPhone(res.body);
    assertNoPersonalData(res.body);
    const text = JSON.stringify(res.body.leaderboard);
    expect(text).not.toMatch(/@boss/);
    expect(text).not.toMatch(/[0-9a-f]{24}/);
  });

  it('never shows another member their events', async () => {
    const other = await ranked('Aarav', 900);
    const l = await levels();
    expect(l.recent).toEqual([]);
    expect(l.xp).toBe(0);
    expect(JSON.stringify(l)).not.toContain(String(other._id));
    expect(new Types.ObjectId(String(other._id))).toBeDefined();
  });
});
