import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { renderPushText } from '../../domain/notifications';
import { CheckIn } from '../../models/check-in';
import { CheckInStats } from '../../models/check-in-stats';
import { MealLog } from '../../models/meal-log';
import { Notification } from '../../models/notification';
import { XpEvent } from '../../models/xp-event';
import { XpStats } from '../../models/xp-stats';
import { createUser } from '../../test/auth-helpers';
import { seedCheckIns, syncCheckInIndexes } from '../../test/checkin-helpers';
import { closeTestDb, connectTestDb } from '../../test/helpers';
import {
  XP_NOW,
  dropRawCollections,
  insertBadge,
  insertMeal,
  ledger,
  levelUps,
  statsOf,
  syncXpIndexes,
  xpDeps,
} from '../../test/xp-helpers';
import { BUSINESS_JOBS } from '../business-jobs';
import { runXpSweep } from './xp-sweep';

const days = (from: string, count: number) =>
  Array.from({ length: count }, (_, i) =>
    new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10),
  );

let n = 0;
const member = async () =>
  (await createUser('member', { email: `s${++n}@boss.test`, firstName: `S${n}`, phone: null }))._id;

beforeAll(async () => {
  await connectTestDb();
  await syncXpIndexes();
  await syncCheckInIndexes();
});
afterAll(closeTestDb);
beforeEach(async () => {
  await Promise.all([
    XpEvent.deleteMany({}),
    XpStats.deleteMany({}),
    CheckIn.deleteMany({}),
    CheckInStats.deleteMany({}),
    MealLog.deleteMany({}),
    Notification.deleteMany({}),
  ]);
  await dropRawCollections();
});

describe('xp-sweep (RB-29)', () => {
  it('is registered daily at 09:15 IST, after the 03:30 badge sweep', () => {
    expect(BUSINESS_JOBS['xp-sweep']!.cron).toEqual({ pattern: '15 9 * * *', tz: 'Asia/Kolkata' });
  });

  it('builds every member with check-ins, meals or badges, and nobody else', async () => {
    const a = await member();
    const b = await member();
    const c = await member();
    await member(); // no activity: no stats row
    await seedCheckIns(a, ['2026-12-17']);
    await insertMeal(b, '2026-12-17');
    await insertBadge(c, 'first_visit', new Date('2026-12-16T05:00:00Z'));
    const { deps } = xpDeps();
    const r = await runXpSweep(XP_NOW, deps);
    expect(r).toEqual({ members: 3, leveledUp: 0, failed: 0 });
    expect((await statsOf(a))!.total).toBe(20);
    expect((await statsOf(b))!.total).toBe(5);
    expect((await statsOf(c))!.total).toBe(50);
    expect(await XpStats.countDocuments({})).toBe(3);
  });

  it('is idempotent: a second run changes nothing', async () => {
    const a = await member();
    await seedCheckIns(a, days('2026-12-10', 6));
    await insertMeal(a, '2026-12-12');
    const { deps, queue } = xpDeps();
    await runXpSweep(XP_NOW, deps);
    const before = { ledger: await ledger(a), stats: await statsOf(a) };
    const again = await runXpSweep(XP_NOW, deps);
    expect(again.leveledUp).toBe(0);
    expect(await ledger(a)).toEqual(before.ledger);
    const stats = await statsOf(a);
    expect([stats!.total, stats!.level, stats!.notifiedLevel]).toEqual([
      before.stats!.total,
      before.stats!.level,
      before.stats!.notifiedLevel,
    ]);
    expect(queue.pushes).toHaveLength(0);
  });

  it('counts a badge awarded overnight and sends the level-up in hours only', async () => {
    const a = await member();
    await seedCheckIns(a, ['2026-12-17']);
    const { deps } = xpDeps();
    await runXpSweep(XP_NOW, deps); // first build: level 1, nothing sent
    await insertBadge(a, 'first_visit', new Date('2026-12-17T22:00:00Z')); // 03:30 IST on the 18th
    await insertBadge(a, 'week_streak', new Date('2026-12-17T22:00:00Z'));
    // Edges outside 09:00 to 20:59 IST: the ledger is updated, nothing is notified.
    for (const iso of ['2026-12-18T03:29:00Z', '2026-12-18T15:30:00Z', '2026-12-18T20:00:00Z']) {
      const out = await runXpSweep(new Date(iso), deps);
      expect(out.leveledUp).toBe(0);
    }
    expect((await statsOf(a))!.total).toBe(20 + 100);
    expect(await levelUps(a)).toHaveLength(0);
    // 09:15 IST: the next sweep in hours notifies, once.
    const nine = await runXpSweep(new Date('2026-12-18T03:45:00Z'), deps);
    expect(nine.leveledUp).toBe(1);
    expect(await levelUps(a)).toHaveLength(1);
    expect((await runXpSweep(new Date('2026-12-18T04:00:00Z'), deps)).leveledUp).toBe(0);
    expect(await levelUps(a)).toHaveLength(1);
  });

  it('one failing member does not stop the rest', async () => {
    const a = await member();
    const b = await member();
    await seedCheckIns(a, ['2026-12-17']);
    await seedCheckIns(b, ['2026-12-17']);
    const { deps, errors } = xpDeps();
    const original = XpStats.updateOne.bind(XpStats);
    let calls = 0;
    XpStats.updateOne = ((...args: Parameters<typeof original>) =>
      ++calls === 1 ? Promise.reject(new Error('boom')) : original(...args)) as never;
    try {
      const r = await runXpSweep(XP_NOW, deps);
      expect(r).toMatchObject({ members: 1, failed: 1 });
      expect(errors).toHaveLength(1);
    } finally {
      XpStats.updateOne = original as never;
    }
  });
});

describe('level_up push text', () => {
  it('reads "You reached Level N" and opens the levels page', () => {
    expect(renderPushText('level_up', { level: 7 })).toEqual({
      title: 'Level up',
      body: 'You reached Level 7',
      url: '/member/levels',
      tag: 'level-7',
    });
  });
});
