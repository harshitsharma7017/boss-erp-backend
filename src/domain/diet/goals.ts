import { DEFAULT_NUTRITION_GOALS } from '../../contract';
import type { Totals } from './totals';

export interface StoredGoals {
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}
export interface ResolvedGoals extends StoredGoals {
  isDefault: boolean;
  /** 4 x protein + 4 x carbs + 9 x fat. */
  macroKcal: number;
}

export const macroKcal = (g: Pick<StoredGoals, 'proteinG' | 'carbsG' | 'fatG'>): number =>
  Math.round(4 * g.proteinG + 4 * g.carbsG + 9 * g.fatG);

export function resolveGoals(stored: StoredGoals | null | undefined): ResolvedGoals {
  const g = stored
    ? { kcal: stored.kcal, proteinG: stored.proteinG, carbsG: stored.carbsG, fatG: stored.fatG }
    : { ...DEFAULT_NUTRITION_GOALS };
  return { ...g, isDefault: !stored, macroKcal: macroKcal(g) };
}

/** Goal minus eaten. Negative means over the goal. */
export function remaining(totals: Totals, goals: StoredGoals): Totals {
  const r = (goal: number, eaten: number) => Math.round((goal - eaten) * 10) / 10;
  return {
    kcal: Math.round(goals.kcal - totals.kcal),
    proteinG: r(goals.proteinG, totals.proteinG),
    carbsG: r(goals.carbsG, totals.carbsG),
    fatG: r(goals.fatG, totals.fatG),
  };
}
