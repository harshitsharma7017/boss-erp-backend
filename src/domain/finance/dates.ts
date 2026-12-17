import { addDays } from '../roster-rules/week';
import { REPORT_MAX_MONTHS } from './constants';

const pad = (n: number) => String(n).padStart(2, '0');
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-based
const parts = (date: string) => ({
  y: Number(date.slice(0, 4)),
  m: Number(date.slice(5, 7)),
  d: Number(date.slice(8, 10)),
});

/**
 * The last day of a membership: the day before the same day-of-month `months` later; when that day
 * does not exist, the last day of the target month.
 * 2026-01-15 +3 -> 2026-04-14; 2026-01-31 +1 -> 2026-02-28; 2026-01-28 +1 -> 2026-02-27.
 */
export function membershipEndDate(startDate: string, months: number): string {
  const { y, m, d } = parts(startDate);
  const index = y * 12 + (m - 1) + months;
  const ty = Math.floor(index / 12);
  const tm = (index % 12) + 1;
  const last = daysIn(ty, tm);
  if (d > last) return `${ty}-${pad(tm)}-${pad(last)}`;
  return addDays(`${ty}-${pad(tm)}-${pad(d)}`, -1);
}

/** 'YYYY-MM' of an IST date. */
export const istMonth = (date: string): string => date.slice(0, 7);

export function monthBounds(month: string): { first: string; last: string } {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  return { first: `${month}-01`, last: `${month}-${pad(daysIn(y, m))}` };
}

/** Every month from `from` to `to` inclusive. Throws when from > to or past REPORT_MAX_MONTHS. */
export function monthsBetween(from: string, to: string): string[] {
  const a = parts(`${from}-01`);
  const b = parts(`${to}-01`);
  const count = b.y * 12 + b.m - (a.y * 12 + a.m) + 1;
  if (count < 1) throw new RangeError('range_invalid');
  if (count > REPORT_MAX_MONTHS) throw new RangeError('range_invalid');
  return Array.from({ length: count }, (_, i) => {
    const index = a.y * 12 + (a.m - 1) + i;
    return `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`;
  });
}

/** Indian financial year (April to March) of a date: 2026-04-01 and 2027-03-31 are '2026-27'. */
export function financialYear(date: string): string {
  const { y, m } = parts(date);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${pad((start + 1) % 100)}`;
}

/** Share of `month` that has passed on `today`: past = 1, future = 0, current = day / days in month. */
export function elapsedFraction(month: string, today: string): number {
  const cur = istMonth(today);
  if (month < cur) return 1;
  if (month > cur) return 0;
  const { y, m, d } = parts(today);
  return d / daysIn(y, m);
}
