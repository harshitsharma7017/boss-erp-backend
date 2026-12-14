import { MEAL_EDIT_WINDOW_DAYS } from '../../contract';
import { addDays, todayIst } from '../roster-rules/week';

/** Today and the 6 days before it. Applies to create, analyze and edit, for the current and the new date. */
export function mealDateAllowed(date: string, today: string): boolean {
  return date >= addDays(today, -(MEAL_EDIT_WINDOW_DAYS - 1)) && date <= today;
}

/** Any past day or today can be viewed; the future cannot. */
export const dayViewable = (date: string, today: string): boolean => date <= today;

/** The quota day. It flips at IST midnight. */
export const usageDay = (now: Date): string => todayIst(now);

/** The next IST midnight, when the daily quota resets. */
export function quotaResetsAt(now: Date): Date {
  return new Date(`${addDays(todayIst(now), 1)}T00:00:00+05:30`);
}
