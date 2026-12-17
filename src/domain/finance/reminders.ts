import { RENEWAL_STAGES, type RenewalStage } from '../../contract';
import { TIMEZONE } from '../settings';
import { addDays } from '../roster-rules/week';
import { OVERDUE_REMINDER_MAX_LATE_DAYS, REMINDER_HOURS_IST, REMINDER_OFFSETS } from './constants';

export type ReminderStage = RenewalStage;

/** The IST date a stage becomes due: end date - 7, - 3, the end date, and the day after it. */
export const stageDate = (endDate: string, stage: ReminderStage): string =>
  addDays(endDate, REMINDER_OFFSETS[stage]);

/** How far back the sweep looks for memberships: an overdue reminder is at most 7 days late. */
export const REMINDER_LOOKBACK_DAYS = REMINDER_OFFSETS.overdue + OVERDUE_REMINDER_MAX_LATE_DAYS;

export interface ReminderPlan {
  /** The one stage to send now, or null. */
  send: ReminderStage | null;
  /** Due stages that were never handled and must not be sent (a late sweep, or a stage after a later one). */
  skip: ReminderStage[];
}

/**
 * What a sweep on IST day `today` does for a membership ending on `endDate`. `done` holds the stages
 * already claimed (sent or skipped). Only the most advanced due stage is sent, so a sweep that runs
 * late (after downtime) never sends two reminders at once: the earlier unclaimed stages are skipped.
 * An overdue reminder more than 7 days late is not sent at all.
 */
export function reminderPlan(endDate: string, today: string, done: ReminderStage[]): ReminderPlan {
  const due = RENEWAL_STAGES.filter((s) => stageDate(endDate, s) <= today);
  const latest = due[due.length - 1];
  if (!latest) return { send: null, skip: [] };
  const tooLate =
    latest === 'overdue' &&
    today > addDays(stageDate(endDate, 'overdue'), OVERDUE_REMINDER_MAX_LATE_DAYS);
  const send = tooLate || done.includes(latest) ? null : latest;
  return { send, skip: due.filter((s) => s !== send && !done.includes(s)) };
}

/** Reminders go out between 09:00 and 20:59 IST (the sweep runs hourly in that window). */
export function inReminderHours(now: Date): boolean {
  const [first, last] = REMINDER_HOURS_IST;
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: TIMEZONE,
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(now),
  );
  return hour >= first && hour <= last;
}
