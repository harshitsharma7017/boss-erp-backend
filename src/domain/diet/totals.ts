import {
  ITEM_LIMITS,
  MEAL_CUSTOM_LABEL_MAX,
  MEAL_ITEM_NAME_MAX,
  MEAL_PORTION_MAX,
  type EstimateConfidence,
  type MealSource,
  type MealStatus,
} from '../../contract';

export interface DietItem {
  name: string;
  portion: string;
  grams: number | null;
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  confidence: EstimateConfidence | null;
  fromLabel: boolean;
}

export interface Totals {
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}

export const ZERO_TOTALS: Totals = { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 };

/** One decimal place. */
export const round1 = (n: number): number => Math.round(n * 10) / 10;

/** Sums first and rounds once, so many small items do not drift: kcal is a whole number, macros 0.1 g. */
export function sumItems(items: readonly Totals[]): Totals {
  let kcal = 0;
  let p = 0;
  let c = 0;
  let f = 0;
  for (const i of items) {
    kcal += i.kcal;
    p += i.proteinG;
    c += i.carbsG;
    f += i.fatG;
  }
  return { kcal: Math.round(kcal), proteinG: round1(p), carbsG: round1(c), fatG: round1(f) };
}

/** Only saved (logged) meals count: an unsaved AI draft never changes a total. */
export function dayTotals(meals: readonly { status: MealStatus; totals: Totals }[]): Totals {
  return sumItems(meals.filter((m) => m.status === 'logged').map((m) => m.totals));
}

const clamp = (n: number, max: number) => Math.min(Math.max(n, 0), max);

/** Trims text, rounds numbers and turns grams 0 into null. The stored shape of an item. */
export function normaliseItem(i: DietItem): DietItem {
  const grams = i.grams == null || i.grams <= 0 ? null : round1(clamp(i.grams, ITEM_LIMITS.grams));
  return {
    name: i.name.trim().slice(0, MEAL_ITEM_NAME_MAX),
    portion: i.portion.trim().slice(0, MEAL_PORTION_MAX),
    grams,
    kcal: Math.round(clamp(i.kcal, ITEM_LIMITS.kcal)),
    proteinG: round1(clamp(i.proteinG, ITEM_LIMITS.macroG)),
    carbsG: round1(clamp(i.carbsG, ITEM_LIMITS.macroG)),
    fatG: round1(clamp(i.fatG, ITEM_LIMITS.macroG)),
    confidence: i.confidence ?? null,
    fromLabel: i.fromLabel ?? false,
  };
}

/** True when both lists have the same items in the same order (name, portion, grams, kcal, macros). */
export function sameItems(a: readonly DietItem[], b: readonly DietItem[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((x, idx) => {
    const m = normaliseItem(x);
    const n = normaliseItem(b[idx]!);
    return (
      m.name === n.name &&
      m.portion === n.portion &&
      m.grams === n.grams &&
      m.kcal === n.kcal &&
      m.proteinG === n.proteinG &&
      m.carbsG === n.carbsG &&
      m.fatG === n.fatG
    );
  });
}

/** `ai` becomes `edited` when the member changed any item. `edited` never goes back; `manual` stays manual. */
export function nextSource(
  current: MealSource,
  storedItems: readonly DietItem[],
  newItems: readonly DietItem[],
): MealSource {
  if (current !== 'ai') return current;
  return sameItems(storedItems, newItems) ? 'ai' : 'edited';
}

export const normaliseLabel = (s: string): string => s.trim().slice(0, MEAL_CUSTOM_LABEL_MAX);
