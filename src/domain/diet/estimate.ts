import {
  ITEM_LIMITS,
  MEAL_ITEM_NAME_MAX,
  MEAL_PORTION_MAX,
  type EstimateConfidence,
} from '../../contract';
import { ESTIMATE_MAX_ITEMS, ESTIMATE_NOTE_MAX } from './constants';
import { macroKcal } from './goals';
import { round1, type DietItem } from './totals';

export type EstimateVerdict = 'food' | 'not_food' | 'unreadable';

/** What the model returns (already parsed by zod). grams 0 means unknown; note '' means none. */
export interface RawEstimate {
  verdict: EstimateVerdict;
  items: {
    name: string;
    portion: string;
    grams: number;
    kcal: number;
    proteinG: number;
    carbsG: number;
    fatG: number;
    confidence: EstimateConfidence;
    fromLabel: boolean;
  }[];
  note: string;
}

export interface SanitisedEstimate {
  verdict: EstimateVerdict;
  items: DietItem[];
  note: string | null;
}

const clamp = (n: number, max: number) => (Number.isFinite(n) ? Math.min(Math.max(n, 0), max) : 0);

/** True when the macros and the kcal disagree by more than the model's rounding would explain. */
export function implausible(i: Pick<DietItem, 'kcal' | 'proteinG' | 'carbsG' | 'fatG'>): boolean {
  return Math.abs(macroKcal(i) - i.kcal) > Math.max(50, 0.35 * i.kcal);
}

/** Trusts nothing the model says: trims, clamps, drops empty items and flags numbers that do not add up. */
export function sanitizeEstimate(raw: RawEstimate): SanitisedEstimate {
  const note = raw.note.trim().slice(0, ESTIMATE_NOTE_MAX) || null;
  if (raw.verdict !== 'food') return { verdict: raw.verdict, items: [], note };

  const items: DietItem[] = [];
  for (const r of raw.items) {
    const name = r.name.trim().slice(0, MEAL_ITEM_NAME_MAX);
    const item: DietItem = {
      name,
      portion: r.portion.trim().slice(0, MEAL_PORTION_MAX),
      grams: r.grams > 0 ? round1(clamp(r.grams, ITEM_LIMITS.grams)) : null,
      kcal: Math.round(clamp(r.kcal, ITEM_LIMITS.kcal)),
      proteinG: round1(clamp(r.proteinG, ITEM_LIMITS.macroG)),
      carbsG: round1(clamp(r.carbsG, ITEM_LIMITS.macroG)),
      fatG: round1(clamp(r.fatG, ITEM_LIMITS.macroG)),
      confidence: r.confidence,
      fromLabel: r.fromLabel,
    };
    if (!name || (!item.kcal && !item.proteinG && !item.carbsG && !item.fatG)) continue;
    if (implausible(item)) item.confidence = 'low';
    items.push(item);
    if (items.length === ESTIMATE_MAX_ITEMS) break;
  }
  if (items.length === 0) return { verdict: 'unreadable', items: [], note };
  return { verdict: 'food', items, note };
}
