import type { DayType } from '../../contract/shifts';
import { TIMEZONE } from '../settings';

const DAY_MS = 86_400_000;

/** Today's calendar date "YYYY-MM-DD" in the given time zone. */
export function todayIst(now: Date = new Date(), tz: string = TIMEZONE): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

const utcMs = (date: string) => Date.parse(`${date}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export const addDays = (date: string, n: number): string => iso(utcMs(date) + n * DAY_MS);

export const isMonday = (date: string): boolean => new Date(utcMs(date)).getUTCDay() === 1;

/** Monday of the week containing `now`, in the given time zone. */
export function currentWeekStart(now: Date = new Date(), tz: string = TIMEZONE): string {
  const today = todayIst(now, tz);
  const sinceMonday = (new Date(utcMs(today)).getUTCDay() + 6) % 7;
  return addDays(today, -sinceMonday);
}

export const weekDates = (weekStart: string): string[] =>
  Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

/** Sunday is SUNDAY; Monday to Saturday is WEEKDAY (decision log). */
export const dayTypeOf = (date: string): DayType =>
  new Date(utcMs(date)).getUTCDay() === 0 ? 'SUNDAY' : 'WEEKDAY';

/** Monday of the week that contains `date`. */
export const weekStartOf = (date: string): string =>
  addDays(date, -((new Date(utcMs(date)).getUTCDay() + 6) % 7));
