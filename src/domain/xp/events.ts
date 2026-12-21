import { STREAK_MAX_REST_DAYS, type MealSlot, type XpSource } from '../../contract';
import { daysBetween } from '../checkins/streak';
import { todayIst } from '../roster-rules/week';
import { MEALS_PER_DAY_MAX, MEASUREMENTS_PER_WEEK_MAX, XP_PER } from './rules';

/** One XP award. (source, ref) identifies it for a member: re-deriving it never changes it. */
export interface DesiredXpEvent {
  source: XpSource;
  ref: string;
  /** IST date the XP belongs to. */
  date: string;
  xp: number;
  mealSlot: MealSlot | null;
  badgeId: string | null;
}

export interface XpFacts {
  /** The member's live check-in dates (all of them: a run needs the days before the window). */
  checkInDates: readonly string[];
  /** Saved (logged) meals only, never drafts. Meals older than the window may be left out. */
  meals: readonly { id: string; date: string; slot: MealSlot; createdAt: Date }[];
  /** Body measurement dates (all of them: the first of a week is needed). */
  measurementDates: readonly string[];
  badges: readonly { badgeId: string; awardedAt: Date }[];
}

/** ISO week key `YYYY-Www` of an IST date (weeks start on Monday; week 1 holds the first Thursday). */
export function isoWeekKey(date: string): string {
  const thursday = (iso: string) => {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3);
    return d;
  };
  const t = thursday(date);
  const year = t.getUTCFullYear();
  const week =
    1 + Math.round((t.getTime() - thursday(`${year}-01-04`).getTime()) / (7 * 86_400_000));
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/**
 * Every XP event a member has earned on or after `from` (an IST date), derived from facts. Pure.
 * - check_in: one per live check-in date.
 * - streak_day: one per check-in date that continues a run (the previous check-in is at most
 *   STREAK_MAX_REST_DAYS + 1 days earlier), the same rule as the streak.
 * - meal: the first 3 saved meals of each IST date by creation time.
 * - measurement: the first measurement of each ISO week.
 * - badge: one per badge, on the IST date it was awarded.
 */
export function desiredEvents(facts: XpFacts, from: string): DesiredXpEvent[] {
  const out: DesiredXpEvent[] = [];
  const add = (
    e: Omit<DesiredXpEvent, 'xp' | 'mealSlot' | 'badgeId'> & Partial<DesiredXpEvent>,
  ) => {
    if (e.date < from) return;
    out.push({ xp: XP_PER[e.source], mealSlot: null, badgeId: null, ...e });
  };

  const dates = [...new Set(facts.checkInDates)].sort();
  dates.forEach((date, i) => {
    add({ source: 'check_in', ref: date, date });
    const prev = dates[i - 1];
    if (prev !== undefined && daysBetween(prev, date) <= STREAK_MAX_REST_DAYS + 1) {
      add({ source: 'streak_day', ref: date, date });
    }
  });

  const perDay = new Map<string, (typeof facts.meals)[number][]>();
  for (const m of facts.meals) perDay.set(m.date, [...(perDay.get(m.date) ?? []), m]);
  for (const [date, list] of perDay) {
    list
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
      .slice(0, MEALS_PER_DAY_MAX)
      .forEach((m) => add({ source: 'meal', ref: m.id, date, mealSlot: m.slot }));
  }

  const seenWeeks = new Map<string, number>();
  for (const date of [...new Set(facts.measurementDates)].sort()) {
    const week = isoWeekKey(date);
    const n = seenWeeks.get(week) ?? 0;
    seenWeeks.set(week, n + 1);
    if (n < MEASUREMENTS_PER_WEEK_MAX) add({ source: 'measurement', ref: week, date });
  }

  const seenBadges = new Set<string>();
  for (const b of [...facts.badges].sort((a, b) => a.awardedAt.getTime() - b.awardedAt.getTime())) {
    if (seenBadges.has(b.badgeId)) continue;
    seenBadges.add(b.badgeId);
    add({ source: 'badge', ref: b.badgeId, date: todayIst(b.awardedAt), badgeId: b.badgeId });
  }
  return out;
}
