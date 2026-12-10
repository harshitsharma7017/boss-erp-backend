export const OVER_LIMIT_MINUTES = 48 * 60;
/** Amber "near 48 h" band: more than 44 h up to and including 48 h (proposal for open question 15). */
export const NEAR_LIMIT_MINUTES = 44 * 60;

export type TrainerFlag =
  | { type: 'OVER_48'; trainerId: string; minutes: number }
  | { type: 'NO_WEEKLY_OFF'; trainerId: string }
  | { type: 'GAP'; trainerId: string; date: string };

export const isOverLimit = (minutes: number) => minutes > OVER_LIMIT_MINUTES;
export const isNearLimit = (minutes: number) =>
  minutes > NEAR_LIMIT_MINUTES && minutes <= OVER_LIMIT_MINUTES;

/** All three conditions can apply to one trainer. An unassigned day is a GAP, never an Off. */
export function trainerFlags(input: {
  trainerId: string;
  dates: string[];
  entries: { date: string; shiftCode: string }[];
  minutes: number;
}): TrainerFlag[] {
  const { trainerId, dates, entries, minutes } = input;
  const flags: TrainerFlag[] = [];
  if (isOverLimit(minutes)) flags.push({ type: 'OVER_48', trainerId, minutes });
  if (!entries.some((e) => e.shiftCode === 'OFF')) flags.push({ type: 'NO_WEEKLY_OFF', trainerId });
  const have = new Set(entries.map((e) => e.date));
  for (const date of dates) if (!have.has(date)) flags.push({ type: 'GAP', trainerId, date });
  return flags;
}
