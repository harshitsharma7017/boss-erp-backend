import { addDays } from '../roster-rules/week';

export interface DayTotals {
  date: string;
  kcal: number;
  proteinG: number;
}

export interface Adherence {
  logged7: number;
  logged30: number;
  onGoal7: number;
  proteinDays30: number;
}

/** A day is on goal when its calories are within 10 % of the goal. */
export const ON_GOAL_TOLERANCE = 0.1;

/**
 * Diet adherence over the last 7 and 30 days, today included. `days` are per-day totals of saved
 * meals (one entry per date); a day without an entry was not logged.
 */
export function adherence(
  days: readonly DayTotals[],
  goal: { kcal: number; proteinG: number },
  today: string,
): Adherence {
  const from7 = addDays(today, -6);
  const from30 = addDays(today, -29);
  const inRange = (d: DayTotals, from: string) => d.date >= from && d.date <= today;
  const last7 = days.filter((d) => inRange(d, from7));
  const last30 = days.filter((d) => inRange(d, from30));
  return {
    logged7: last7.length,
    logged30: last30.length,
    onGoal7: last7.filter(
      (d) => goal.kcal > 0 && Math.abs(d.kcal - goal.kcal) <= goal.kcal * ON_GOAL_TOLERANCE,
    ).length,
    proteinDays30: last30.filter((d) => goal.proteinG > 0 && d.proteinG >= goal.proteinG).length,
  };
}

/** The longest run of consecutive calendar days in a set of ISO dates. */
export function longestDayRun(dates: readonly string[]): number {
  const sorted = [...new Set(dates)].sort();
  let best = 0;
  let run = 0;
  let prev: string | null = null;
  for (const d of sorted) {
    run = prev !== null && addDays(prev, 1) === d ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }
  return best;
}
