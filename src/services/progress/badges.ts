import type { Logger } from 'pino';
import type { BadgeId } from '../../contract';
import { computeStreakStats } from '../../domain/checkins/streak';
import { resolveGoals } from '../../domain/diet/goals';
import { adherence, longestDayRun } from '../../domain/progress/adherence';
import { BADGE_RULES_VERSION, earnedBadges, type BadgeFacts } from '../../domain/progress/badges';
import { distinctWeeks } from '../../domain/progress/measurements';
import { addDays, todayIst } from '../../domain/roster-rules/week';
import { BadgeAward } from '../../models/badge-award';
import { BodyMeasurement } from '../../models/body-measurement';
import { CheckIn } from '../../models/check-in';
import { MealLog } from '../../models/meal-log';
import { User } from '../../models/user';
import type { Notifier } from '../notifier';
import { mealDayTotals } from './progress';

const IST_OFFSET_MS = 330 * 60_000;
/** Before 07:00 IST. */
const isEarly = (at: Date) => new Date(at.getTime() + IST_OFFSET_MS).getUTCHours() < 7;

/** The member's badge facts from their live data. */
export async function badgeFacts(memberId: string, now: Date): Promise<BadgeFacts> {
  const today = todayIst(now);
  const [checkIns, mealDates, measurements, user, meals30] = await Promise.all([
    CheckIn.find({ memberId, voidedAt: null }, { date: 1, at: 1 }).lean(),
    MealLog.distinct('date', { memberId, status: 'logged' }) as Promise<string[]>,
    BodyMeasurement.find({ memberId }, { date: 1, weightKg: 1 }).sort({ date: 1 }).lean(),
    User.findById(memberId, { nutritionGoals: 1 }).lean(),
    mealDayTotals(memberId, addDays(today, -29), today),
  ]);
  const dates = [...new Set(checkIns.map((c) => c.date))];
  const goals = resolveGoals(user?.nutritionGoals ?? null);
  return {
    checkInsTotal: dates.length,
    bestStreak: computeStreakStats(dates).bestDays,
    earlyCheckIns: checkIns.filter((c) => isEarly(c.at)).length,
    longestMealRunDays: longestDayRun(mealDates),
    proteinGoalDays30: adherence(meals30, goals, today).proteinDays30,
    measurementWeeks: distinctWeeks(measurements.map((m) => m.date)),
    weightDropKg:
      measurements.length >= 2
        ? measurements[0]!.weightKg - measurements[measurements.length - 1]!.weightKg
        : null,
  };
}

export interface BadgeDeps {
  notifier: Notifier;
  logger?: Pick<Logger, 'error'>;
}

/**
 * Awards every newly earned badge. The unique (member, badge) row is the claim: whoever inserts it
 * notifies, so hooks and the sweep can race and the member still hears once. Awards are permanent.
 * Suspended members still earn badges but are not notified.
 */
export async function awardBadges(
  memberId: string,
  now: Date,
  deps: BadgeDeps,
  opts: { notify?: boolean } = {},
): Promise<BadgeId[]> {
  const [facts, held, user] = await Promise.all([
    badgeFacts(memberId, now),
    BadgeAward.distinct('badgeId', { memberId }) as Promise<string[]>,
    User.findById(memberId, { status: 1, role: 1 }).lean(),
  ]);
  if (user?.role !== 'member') return [];
  const claimed: BadgeId[] = [];
  for (const badgeId of earnedBadges(facts).filter((b) => !held.includes(b))) {
    try {
      await BadgeAward.create({
        memberId,
        badgeId,
        awardedAt: now,
        rulesVersion: BADGE_RULES_VERSION,
      });
      claimed.push(badgeId);
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err; // someone else claimed it
    }
  }
  if (claimed.length > 0 && opts.notify !== false && user.status === 'active') {
    const ids: string[] = [];
    for (const badgeId of claimed) {
      ids.push(...(await deps.notifier.notify([memberId], 'badge_earned', { badgeId })));
    }
    await deps.notifier.dispatch(ids);
  }
  return claimed;
}

/** Never fails the request that triggered it: a failure is logged and the sweep catches up. */
export async function awardBadgesAfter(memberId: string, now: Date, deps: BadgeDeps) {
  try {
    await awardBadges(memberId, now, deps);
  } catch (err) {
    deps.logger?.error(
      { memberId, err: err instanceof Error ? err.message : 'badge award failed' },
      'badge award failed',
    );
  }
}

/** The one-line hook for a route, before the XP hook: `await badges(memberId)` after the change commits. */
export const afterBadges =
  (ctx: { clock: () => Date; notifier: Notifier; logger: Pick<Logger, 'error'> }) =>
  (memberId: string): Promise<void> =>
    awardBadgesAfter(memberId, ctx.clock(), { notifier: ctx.notifier, logger: ctx.logger });
