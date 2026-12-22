import type { BadgeId } from '../../contract';
import { BADGE_IDS } from '../../contract';

/** Bump when a rule changes; stored on each award so old awards can be told apart. Awards are never revoked. */
export const BADGE_RULES_VERSION = 1;

/** Everything the ten badge rules look at, all from the member's own live data. */
export interface BadgeFacts {
  /** Days with a live check-in. */
  checkInsTotal: number;
  /** The best check-in run (the existing streak rule). */
  bestStreak: number;
  /** Live check-ins before 07:00 IST. */
  earlyCheckIns: number;
  /** The longest run of consecutive days with a saved meal. */
  longestMealRunDays: number;
  /** Days in the last 30 (today included) that met the protein goal. */
  proteinGoalDays30: number;
  /** Distinct Monday-based weeks with a measurement. */
  measurementWeeks: number;
  /** First weight ever kept minus the latest; null with fewer than two measurements. */
  weightDropKg: number | null;
}

const RULES: Record<BadgeId, (f: BadgeFacts) => boolean> = {
  first_visit: (f) => f.checkInsTotal >= 1,
  visits_10: (f) => f.checkInsTotal >= 10,
  visits_50: (f) => f.checkInsTotal >= 50,
  hundred: (f) => f.checkInsTotal >= 100,
  streak21: (f) => f.bestStreak >= 21,
  early: (f) => f.earlyCheckIns >= 10,
  diet_week: (f) => f.longestMealRunDays >= 7,
  protein: (f) => f.proteinGoalDays30 >= 7,
  tracker_4w: (f) => f.measurementWeeks >= 4,
  // Rounded to 0.1 kg so 2.0 kg from float subtraction still counts.
  down_2kg: (f) => f.weightDropKg !== null && Math.round(f.weightDropKg * 10) >= 20,
};

/** The badges these facts earn, in `BADGE_IDS` order. Pure and deterministic. */
export function earnedBadges(f: BadgeFacts): BadgeId[] {
  return BADGE_IDS.filter((id) => RULES[id](f));
}
