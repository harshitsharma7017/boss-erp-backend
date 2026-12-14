import { istInstant } from '../attendance';
import { toMinutes } from '../roster-rules/time';
import { containsContactInfo } from '../safety/contact-filter';

export type EventRuleCode =
  'event_time_invalid' | 'event_in_past' | 'event_contact_info' | 'event_cancelled' | 'event_ended';

export interface EventFields {
  title: string;
  description: string;
  location: string;
  date: string;
  startTime: string;
  endTime: string;
}

/** Single-day events only; the start must be in the future when it is set or moved. */
export function validateEventInput(
  e: EventFields,
  now: Date,
  opts: { checkPast: boolean },
): EventRuleCode | null {
  if (toMinutes(e.endTime) <= toMinutes(e.startTime)) return 'event_time_invalid';
  if (opts.checkPast && istInstant(e.date, e.startTime).getTime() <= now.getTime()) {
    return 'event_in_past';
  }
  if ([e.title, e.description, e.location].some(containsContactInfo)) return 'event_contact_info';
  return null;
}

/** Cancelled and finished events are read-only. There is no un-cancel. */
export function editBlocked(
  e: { status: string; endsAt: Date },
  now: Date,
): 'event_cancelled' | 'event_ended' | null {
  if (e.status === 'cancelled') return 'event_cancelled';
  if (e.endsAt.getTime() <= now.getTime()) return 'event_ended';
  return null;
}

/** Members see scheduled events that have not ended, and cancelled ones that had not started yet. */
export const memberListFilter = (now: Date) => ({
  $or: [
    { status: 'scheduled', endsAt: { $gt: now } },
    { status: 'cancelled', startsAt: { $gt: now } },
  ],
});
