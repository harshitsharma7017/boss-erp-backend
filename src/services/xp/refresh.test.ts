import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { levelStart } from '../../domain/xp/levels';
import { CheckIn } from '../../models/check-in';
import { MealLog } from '../../models/meal-log';
import { Notification } from '../../models/notification';
import { User } from '../../models/user';
import { XpEvent } from '../../models/xp-event';
import { XpStats } from '../../models/xp-stats';
import { createUser } from '../../test/auth-helpers';
import { seedCheckIns, syncCheckInIndexes } from '../../test/checkin-helpers';
import { closeTestDb, connectTestDb } from '../../test/helpers';
import {
  XP_NOW,
  XP_TODAY,
  dropRawCollections,
  insertBadge,
  insertMeal,
  insertMeasurement,
  ledger,
  levelUps,
  statsOf,
  syncXpIndexes,
  xpDeps,
} from '../../test/xp-helpers';
import { refreshXp } from './refresh';

let n = 0;
async function member(over: Record<string, unknown> = {}) {
  n += 1;
  const u = await createUser('member', {
    email: `m${n}@boss.test`,
    firstName: `M${n}`,
    phone: null,
  });
  if (over.status) await User.updateOne({ _id: u._id }, { status: over.status });
  return u._id as Types.ObjectId;
}
const days = (from: string, count: number) =>
  Array.from({ length: count }, (_, i) =>
    new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10),
  );
const at = (iso: string) => new Date(iso);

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
    MealLog.deleteMany({}),
    Notification.deleteMany({}),
  ]);
  await dropRawCollections();
});

describe('refreshXp with phase F collections (RB-24)', () => {
  it('with no badge_awards or body_measurements collections the total is unchanged and nothing fails', async () => {
    const id = await member();
    await seedCheckIns(id, ['2026-12-17']);
    const { deps, errors } = xpDeps();
    const r = await refreshXp(String(id), XP_NOW, deps);
    expect(r.total).toBe(20);
    expect(errors).toEqual([]);
  });

  it('counts raw badge_awards and body_measurements documents, once per badge and per week', async () => {
    const id = await member();
    await insertBadge(id, 'first_visit', at('2026-12-16T05:00:00Z'));
    await insertBadge(id, 'week_streak', at('2026-12-17T05:00:00Z'));
    await insertMeasurement(id, '2026-12-15');
    await insertMeasurement(id, '2026-12-17'); // same ISO week: earns nothing
    await insertMeasurement(id, '2026-12-08'); // the week before
    const { deps } = xpDeps();
    const r = await refreshXp(String(id), XP_NOW, deps);
    expect(r.total).toBe(50 + 50 + 10 + 10);
    expect((await ledger(id)).map((e) => `${e.source}:${e.ref}`)).toEqual([
      'badge:first_visit',
      'badge:week_streak',
      'measurement:2026-W50',
      'measurement:2026-W51',
    ]);
    // Another member's raw rows are never counted.
    const other = await member();
    expect((await refreshXp(String(other), XP_NOW, deps)).total).toBe(0);
  });

  it('ignores a malformed raw row (no badge id, no date)', async () => {
    const id = await member();
    const { default: mongoose } = await import('mongoose');
    await mongoose.connection
      .collection('badge_awards')
      .insertOne({ memberId: id, awardedAt: XP_NOW });
    await mongoose.connection.collection('body_measurements').insertOne({ memberId: id });
    const { deps } = xpDeps();
    expect((await refreshXp(String(id), XP_NOW, deps)).total).toBe(0);
  });
});

describe('the ledger is idempotent and frozen after 35 days (RB-25)', () => {
  it('refreshing twice gives an identical ledger and stats', async () => {
    const id = await member();
    await seedCheckIns(id, ['2026-12-15', '2026-12-16', '2026-12-18']);
    await insertMeal(id, '2026-12-17');
    await insertBadge(id, 'first_visit', at('2026-12-16T05:00:00Z'));
    const { deps } = xpDeps();
    await refreshXp(String(id), XP_NOW, deps);
    const first = await ledger(id);
    const stats1 = await statsOf(id);
    await refreshXp(String(id), XP_NOW, deps);
    expect(await ledger(id)).toEqual(first);
    expect((await statsOf(id))!.total).toBe(stats1!.total);
    expect(first.reduce((s, e) => s + e.xp, 0)).toBe(3 * 20 + 2 * 5 + 5 + 50);
    expect(await XpEvent.countDocuments({ memberId: id })).toBe(first.length);
  });

  it('an event 40 days old survives its source meal being deleted; a recent one does not', async () => {
    const id = await member();
    const old = await insertMeal(id, '2026-11-08'); // 40 days before the 18th
    const recent = await insertMeal(id, '2026-12-10');
    const { deps } = xpDeps();
    // Seed the old award as an earlier refresh would have stored it (its meal is outside the window now).
    await XpEvent.create({
      memberId: id,
      source: 'meal',
      ref: String(old._id),
      date: '2026-11-08',
      xp: 5,
      rulesVersion: 1,
    });
    await refreshXp(String(id), XP_NOW, deps);
    expect((await ledger(id)).map((e) => e.ref).sort()).toEqual(
      [String(old._id), String(recent._id)].sort(),
    );
    await MealLog.deleteMany({});
    const r = await refreshXp(String(id), XP_NOW, deps);
    expect((await ledger(id)).map((e) => e.ref)).toEqual([String(old._id)]);
    expect(r.total).toBe(5);
  });

  it('a voided check-in removes its events on the next refresh', async () => {
    const id = await member();
    await seedCheckIns(id, ['2026-12-16', '2026-12-17']);
    const { deps } = xpDeps();
    expect((await refreshXp(String(id), XP_NOW, deps)).total).toBe(45);
    await CheckIn.updateOne({ memberId: id, date: '2026-12-17' }, { voidedAt: XP_NOW });
    expect((await refreshXp(String(id), XP_NOW, deps)).total).toBe(20);
  });

  it('a draft meal earns nothing and the 4th meal of a day earns nothing', async () => {
    const id = await member();
    await insertMeal(id, XP_TODAY, { status: 'draft' });
    for (let i = 0; i < 4; i++) {
      await insertMeal(id, XP_TODAY, { createdAt: at(`2026-12-18T0${i + 1}:00:00Z`) });
    }
    const { deps } = xpDeps();
    expect((await refreshXp(String(id), XP_NOW, deps)).total).toBe(15);
  });
});

describe('level-up notification (RB-28)', () => {
  it('sends none at the first build, even when the member is already at a high level', async () => {
    const id = await member();
    await seedCheckIns(id, days('2026-12-01', 18)); // 18 x 20 + 17 x 5 = 445 XP: level 3
    const { deps, queue } = xpDeps();
    const r = await refreshXp(String(id), XP_NOW, deps);
    expect(r).toMatchObject({ total: 445, level: 3, leveledUp: false });
    expect((await statsOf(id))!.notifiedLevel).toBe(3);
    expect(await levelUps(id)).toHaveLength(0);
    expect(queue.pushes).toHaveLength(0);
  });

  it('notifies once when a level is reached, with a push, and not again', async () => {
    const id = await member();
    await seedCheckIns(id, ['2026-12-16']);
    const { deps, queue } = xpDeps();
    await refreshXp(String(id), XP_NOW, deps); // first build: level 1
    await seedCheckIns(id, days('2026-12-10', 4)); // + 4 days, run 10..13 then 16: 6 days
    const r = await refreshXp(String(id), XP_NOW, deps);
    expect(r.level).toBeGreaterThanOrEqual(2);
    expect(r.leveledUp).toBe(true);
    const rows = await levelUps(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toEqual({ level: r.level });
    expect(queue.pushes).toEqual([String(rows[0]!._id)]);
    expect((await statsOf(id))!.notifiedLevel).toBe(r.level);
    expect((await refreshXp(String(id), XP_NOW, deps)).leveledUp).toBe(false);
    expect(await levelUps(id)).toHaveLength(1);
  });

  it('sends none on a level drop, and none when the level is reached again', async () => {
    const id = await member();
    await seedCheckIns(id, ['2026-12-17']);
    const { deps } = xpDeps();
    await refreshXp(String(id), XP_NOW, deps);
    await seedCheckIns(id, days('2026-12-10', 6));
    const up = await refreshXp(String(id), XP_NOW, deps);
    expect(up.leveledUp).toBe(true);
    await CheckIn.updateMany({ date: { $lt: '2026-12-17' } }, { voidedAt: XP_NOW });
    const down = await refreshXp(String(id), XP_NOW, deps);
    expect(down.level).toBeLessThan(up.level);
    expect(down.leveledUp).toBe(false);
    expect((await statsOf(id))!.notifiedLevel).toBe(up.level);
    await CheckIn.updateMany({ date: { $lt: '2026-12-17' } }, { voidedAt: null });
    expect((await refreshXp(String(id), XP_NOW, deps)).leveledUp).toBe(false);
    expect(await levelUps(id)).toHaveLength(1);
  });

  it('two concurrent refreshes give one notification', async () => {
    const id = await member();
    await seedCheckIns(id, ['2026-12-17']);
    const { deps } = xpDeps();
    await refreshXp(String(id), XP_NOW, deps);
    await seedCheckIns(id, days('2026-12-10', 6));
    const both = await Promise.all([
      refreshXp(String(id), XP_NOW, deps),
      refreshXp(String(id), XP_NOW, deps),
    ]);
    expect(both.filter((r) => r.leveledUp)).toHaveLength(1);
    expect(await levelUps(id)).toHaveLength(1);
    expect(await XpEvent.countDocuments({ memberId: id })).toBe((await ledger(id)).length);
  });

  it('is deferred outside 09:00 to 20:59 IST and sent by the next refresh in hours', async () => {
    const id = await member();
    await seedCheckIns(id, ['2026-12-17']);
    const { deps } = xpDeps();
    await refreshXp(String(id), XP_NOW, deps);
    await seedCheckIns(id, days('2026-12-10', 6));
    const edges: [string, boolean][] = [
      ['2026-12-18T03:29:00Z', false], // 08:59 IST
      ['2026-12-18T15:30:00Z', false], // 21:00 IST
      ['2026-12-18T17:00:00Z', false], // 22:30 IST
    ];
    for (const [iso, sent] of edges) {
      expect((await refreshXp(String(id), at(iso), deps)).leveledUp).toBe(sent);
    }
    expect(await levelUps(id)).toHaveLength(0);
    expect((await statsOf(id))!.notifiedLevel).toBe(1);
    expect((await refreshXp(String(id), at('2026-12-18T03:30:00Z'), deps)).leveledUp).toBe(true); // 09:00
    expect(await levelUps(id)).toHaveLength(1);
  });

  it('is sent up to 20:59 IST', async () => {
    const id = await member();
    await seedCheckIns(id, ['2026-12-17']);
    const { deps } = xpDeps();
    await refreshXp(String(id), XP_NOW, deps);
    await seedCheckIns(id, days('2026-12-10', 6));
    expect((await refreshXp(String(id), at('2026-12-18T15:29:00Z'), deps)).leveledUp).toBe(true);
  });

  it('is not sent to a suspended member, and waits for them', async () => {
    const id = await member();
    await seedCheckIns(id, ['2026-12-17']);
    const { deps } = xpDeps();
    await refreshXp(String(id), XP_NOW, deps);
    await seedCheckIns(id, days('2026-12-10', 6));
    await User.updateOne({ _id: id }, { status: 'suspended' });
    expect((await refreshXp(String(id), XP_NOW, deps)).leveledUp).toBe(false);
    await User.updateOne({ _id: id }, { status: 'active' });
    expect((await refreshXp(String(id), XP_NOW, deps)).leveledUp).toBe(true);
  });

  it('a jump over several levels sends one notification for the new level', async () => {
    const id = await member();
    const { deps } = xpDeps();
    await refreshXp(String(id), XP_NOW, deps);
    await seedCheckIns(id, days('2026-11-20', 28)); // 28 x 20 + 27 x 5 = 695 XP: level 4
    const r = await refreshXp(String(id), XP_NOW, deps);
    expect(r.level).toBe(4);
    expect(r.total).toBeGreaterThanOrEqual(levelStart(4));
    const rows = await levelUps(id);
    expect(rows.map((x) => x.payload)).toEqual([{ level: 4 }]);
  });
});
