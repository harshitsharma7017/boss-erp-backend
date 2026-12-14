import { STREAK_MAX_REST_DAYS, type Streak } from '../../contract';

const DAY_MS = 86_400_000;
/** Whole days from a to b (ISO dates). */
export const daysBetween = (a: string, b: string): number =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

export interface StreakStats {
  total: number;
  runDays: number;
  runStartDate: string | null;
  runLastDate: string | null;
  bestDays: number;
  bestEndDate: string | null;
}

/**
 * Stats over a member's check-in dates (IST, unique). A run goes on while check-ins are at most
 * STREAK_MAX_REST_DAYS + 1 days apart; it counts gym days, not calendar days. The best run wins
 * ties by its later end.
 */
export function computeStreakStats(dates: readonly string[]): StreakStats {
  const sorted = [...new Set(dates)].sort();
  const stats: StreakStats = {
    total: sorted.length,
    runDays: 0,
    runStartDate: null,
    runLastDate: null,
    bestDays: 0,
    bestEndDate: null,
  };
  for (const date of sorted) {
    const joins =
      stats.runLastDate !== null &&
      daysBetween(stats.runLastDate, date) <= STREAK_MAX_REST_DAYS + 1;
    stats.runDays = joins ? stats.runDays + 1 : 1;
    if (!joins) stats.runStartDate = date;
    stats.runLastDate = date;
    if (stats.runDays >= stats.bestDays) {
      stats.bestDays = stats.runDays;
      stats.bestEndDate = date;
    }
  }
  return stats;
}

/** What the member sees today. The run decays on read: stored stats are not touched by time. */
export function streakView(
  stats:
    (Pick<StreakStats, 'total' | 'runDays' | 'bestDays'> & { runLastDate?: string | null }) | null,
  today: string,
): Streak {
  if (!stats || stats.total === 0 || !stats.runLastDate) {
    return {
      state: 'none',
      current: 0,
      best: stats?.bestDays ?? 0,
      checkedInToday: false,
      lastCheckInDate: null,
      restDaysLeft: null,
    };
  }
  const base = { best: stats.bestDays, lastCheckInDate: stats.runLastDate };
  const rested = Math.max(0, daysBetween(stats.runLastDate, today) - 1);
  if (stats.runLastDate >= today) {
    return {
      ...base,
      state: 'active',
      current: stats.runDays,
      checkedInToday: true,
      restDaysLeft: STREAK_MAX_REST_DAYS,
    };
  }
  if (rested > STREAK_MAX_REST_DAYS) {
    return { ...base, state: 'ended', current: 0, checkedInToday: false, restDaysLeft: null };
  }
  return {
    ...base,
    state: rested === STREAK_MAX_REST_DAYS ? 'at_risk' : 'active',
    current: stats.runDays,
    checkedInToday: false,
    restDaysLeft: STREAK_MAX_REST_DAYS - rested,
  };
}
