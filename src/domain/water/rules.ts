import { WATER_EDIT_DAYS, type WaterDay } from '../../contract';
import { addDays } from '../roster-rules/week';

/** Water retention: daily totals are deleted this long after they were first written (about 13 months). */
export const WATER_LOG_RETENTION_DAYS = 400;

/** Today and the 6 days before it (IST dates). Never the future. */
export function waterEditAllowed(date: string, today: string): boolean {
  return date >= addDays(today, -(WATER_EDIT_DAYS - 1)) && date <= today;
}

/** `days` rows ending today, oldest first, zero for a day with no stored row. */
export function zeroFill(
  rows: readonly { date: string; ml: number }[],
  today: string,
  days: number,
): WaterDay[] {
  const byDate = new Map(rows.map((r) => [r.date, r.ml]));
  return Array.from({ length: days }, (_, i) => {
    const date = addDays(today, -(days - 1 - i));
    return { date, ml: byDate.get(date) ?? 0 };
  });
}
