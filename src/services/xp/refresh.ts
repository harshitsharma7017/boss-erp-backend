import mongoose, { Types } from 'mongoose';
import type { Logger } from 'pino';
import { XP_RULES_VERSION, type LevelUpPayload } from '../../contract';
import { inReminderHours } from '../../domain/finance/reminders';
import { addDays, todayIst } from '../../domain/roster-rules/week';
import { desiredEvents, type XpFacts } from '../../domain/xp/events';
import { levelFor } from '../../domain/xp/levels';
import { XP_REBUILD_DAYS } from '../../domain/xp/rules';
import { withTx } from '../../lib/tx';
import { CheckIn } from '../../models/check-in';
import { MealLog } from '../../models/meal-log';
import { User } from '../../models/user';
import { XpEvent } from '../../models/xp-event';
import { XpStats } from '../../models/xp-stats';
import type { Notifier } from '../notifier';
import { gymMatch } from '../../models/plugins/gym-scoped';

export interface XpDeps {
  notifier: Notifier;
  logger?: Pick<Logger, 'error'>;
}

export interface XpRefresh {
  total: number;
  level: number;
  /** True when this call claimed and sent the level-up notification. */
  leveledUp: boolean;
}

/** Phase F's collections, read by name so this code does not depend on its models. A missing one is empty. */
async function rawRows(name: string, memberId: Types.ObjectId, projection: object) {
  const db = mongoose.connection.db;
  if (!db) return [];
  return db.collection(name).find({ memberId }, { projection }).toArray();
}

async function loadFacts(memberId: Types.ObjectId, from: string): Promise<XpFacts> {
  const [checkInDates, meals, badges, measurements] = await Promise.all([
    CheckIn.distinct('date', { memberId, voidedAt: null }) as Promise<string[]>,
    MealLog.find(
      { memberId, status: 'logged', date: { $gte: from } },
      { date: 1, slot: 1, createdAt: 1 },
    ).lean(),
    rawRows('badge_awards', memberId, { badgeId: 1, awardedAt: 1 }),
    rawRows('body_measurements', memberId, { date: 1 }),
  ]);
  return {
    checkInDates,
    meals: meals.map((m) => ({
      id: String(m._id),
      date: m.date,
      slot: m.slot,
      createdAt: m.createdAt,
    })),
    measurementDates: measurements.flatMap((m) => (typeof m.date === 'string' ? [m.date] : [])),
    badges: badges.flatMap((b) =>
      typeof b.badgeId === 'string' && b.awardedAt instanceof Date
        ? [{ badgeId: b.badgeId, awardedAt: b.awardedAt }]
        : [],
    ),
  };
}

/**
 * Rebuilds a member's XP for the last 35 days from their check-ins, saved meals, measurements and
 * badges, then updates the total and level. Idempotent: running it twice changes nothing. Events
 * older than 35 days are frozen, so a meal that expired or an old void never rewrites history.
 * A level-up is claimed (compare and set on `notifiedLevel`) before the notification is made, only
 * in the 09:00 to 20:59 IST hours; out of hours it waits for the next call. The first stats row
 * starts with `notifiedLevel = level`, so a deploy or a seed sends nothing.
 */
export async function refreshXp(memberId: string, now: Date, deps: XpDeps): Promise<XpRefresh> {
  const id = new Types.ObjectId(memberId);
  const from = addDays(todayIst(now), -XP_REBUILD_DAYS);
  const desired = desiredEvents(await loadFacts(id, from), from);
  const key = (e: { source: string; ref: string }) => `${e.source}\u0000${e.ref}`;
  const wanted = new Set(desired.map(key));

  const { total, level } = await withTx(async (session) => {
    const stored = await XpEvent.find(
      { memberId: id, date: { $gte: from } },
      { source: 1, ref: 1 },
    ).session(session);
    const stale = stored.filter((e) => !wanted.has(key(e))).map((e) => e._id);
    if (stale.length) await XpEvent.deleteMany({ _id: { $in: stale } }, { session });
    if (desired.length) {
      const gym = gymMatch(); // bulkWrite skips the gym plugin
      await XpEvent.bulkWrite(
        desired.map((e) => ({
          updateOne: {
            filter: { ...gym, memberId: id, source: e.source, ref: e.ref },
            update: {
              $setOnInsert: {
                date: e.date,
                xp: e.xp,
                mealSlot: e.mealSlot,
                badgeId: e.badgeId,
                rulesVersion: XP_RULES_VERSION,
                createdAt: now,
              },
            },
            upsert: true,
          },
        })),
        { session, ordered: false },
      );
    }
    const [sum] = await XpEvent.aggregate<{ t: number }>([
      { $match: { memberId: id } },
      { $group: { _id: null, t: { $sum: '$xp' } } },
    ]).session(session);
    const sumXp = sum?.t ?? 0;
    const lvl = levelFor(sumXp);
    await XpStats.updateOne(
      { memberId: id },
      {
        $set: { total: sumXp, level: lvl, updatedAt: now },
        $setOnInsert: { notifiedLevel: lvl },
      },
      { upsert: true, session },
    );
    return { total: sumXp, level: lvl };
  });

  return { total, level, leveledUp: await announceLevelUp(id, level, now, deps) };
}

async function announceLevelUp(
  memberId: Types.ObjectId,
  level: number,
  now: Date,
  deps: XpDeps,
): Promise<boolean> {
  if (level < 2 || !inReminderHours(now)) return false;
  const user = await User.findById(memberId, { status: 1, role: 1 }).lean();
  if (!user || user.status !== 'active' || user.role !== 'member') return false;
  // Only the call that moves notifiedLevel up notifies: a concurrent refresh sees 0 modified.
  const claim = await XpStats.updateOne(
    { memberId, notifiedLevel: { $lt: level } },
    { $set: { notifiedLevel: level } },
  );
  if (claim.modifiedCount !== 1) return false;
  const payload: LevelUpPayload = { level };
  const ids = await deps.notifier.notify([String(memberId)], 'level_up', payload);
  await deps.notifier.dispatch(ids);
  return true;
}

/**
 * The hook the routes call after a check-in or meal change commits. It never fails the request:
 * an error is logged (ids only) and the daily sweep catches up.
 */
export async function refreshXpAfter(memberId: string, now: Date, deps: XpDeps): Promise<void> {
  try {
    await refreshXp(memberId, now, deps);
  } catch (err) {
    deps.logger?.error(
      { memberId, err: err instanceof Error ? err.message : 'xp refresh failed' },
      'xp refresh failed',
    );
  }
}

/** The one-line hook for a route: `await afterXp(ctx)(memberId)` after the change has committed. */
export const afterXp =
  (ctx: { clock: () => Date; notifier: Notifier; logger: Pick<Logger, 'error'> }) =>
  (memberId: string): Promise<void> =>
    refreshXpAfter(memberId, ctx.clock(), { notifier: ctx.notifier, logger: ctx.logger });
