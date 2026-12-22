import { MEASUREMENT_BACKDATE_DAYS, MEASUREMENT_BOUNDS } from '../../contract';
import { addDays, weekStartOf } from '../roster-rules/week';

type Bound = { min: number; max: number; step: number };

/** Inside the bound and on its step (0.1 kg, 0.1 %, 0.5 cm). */
export function onStep(value: number, b: Bound): boolean {
  if (!Number.isFinite(value) || value < b.min || value > b.max) return false;
  const k = value / b.step;
  return Math.abs(k - Math.round(k)) < 1e-6;
}

/** True when every given value is in range and on its step. */
export function measurementInRange(m: {
  weightKg: number;
  bodyFatPct?: number | null;
  waistCm?: number | null;
}): boolean {
  return (
    onStep(m.weightKg, MEASUREMENT_BOUNDS.weightKg) &&
    (m.bodyFatPct == null || onStep(m.bodyFatPct, MEASUREMENT_BOUNDS.bodyFatPct)) &&
    (m.waistCm == null || onStep(m.waistCm, MEASUREMENT_BOUNDS.waistCm))
  );
}

/** Today or up to 30 days back; never in the future. */
export const measurementDateAllowed = (date: string, today: string): boolean =>
  date <= today && date >= addDays(today, -MEASUREMENT_BACKDATE_DAYS);

/** Latest minus first, to 0.1 kg (negative = lost); null with fewer than two. Input oldest first. */
export function weightChange(weights: readonly { weightKg: number }[]): number | null {
  if (weights.length < 2) return null;
  return Math.round((weights[weights.length - 1]!.weightKg - weights[0]!.weightKg) * 10) / 10;
}

/** Distinct Monday-based weeks among the dates. */
export const distinctWeeks = (dates: readonly string[]): number =>
  new Set(dates.map((d) => weekStartOf(d))).size;
