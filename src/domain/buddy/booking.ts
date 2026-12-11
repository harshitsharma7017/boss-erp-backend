import { istInstant } from '../attendance';
import { addDays, todayIst } from '../roster-rules';
import {
  BOOKING_HORIZON_DAYS,
  MIN_LEAD_MINUTES,
  REMINDER_OFFSETS,
  SESSION_MINUTES,
  SUGGEST_LEAD_MINUTES,
} from './constants';
import { isBuddySlot, slotDistance } from './slots';

const MIN_MS = 60_000;

export interface SessionSuggestion {
  date: string;
  startTime: string;
}

/**
 * One-tap session: the shared slot, else the earlier of two adjacent slots, else the booker's slot.
 * The date is the first day (within the horizon) whose start is at least 2 h 15 min ahead, so both
 * reminders can fire.
 */
export function suggestSession(input: {
  slotA: string;
  slotB: string;
  bookerSlot: string;
  now: Date;
}): SessionSuggestion {
  const { slotA, slotB, bookerSlot, now } = input;
  const startTime =
    slotA === slotB
      ? slotA
      : slotDistance(slotA, slotB) === 30
        ? slotA < slotB
          ? slotA
          : slotB
        : bookerSlot;
  const earliest = now.getTime() + SUGGEST_LEAD_MINUTES * MIN_MS;
  const today = todayIst(now);
  for (let i = 0; i <= BOOKING_HORIZON_DAYS; i++) {
    const date = addDays(today, i);
    if (istInstant(date, startTime).getTime() >= earliest) return { date, startTime };
  }
  return { date: addDays(today, BOOKING_HORIZON_DAYS), startTime };
}

export type SessionError = 'invalid_slot' | 'session_too_soon' | 'session_too_far';

export function validateSession(input: {
  date: string;
  startTime: string;
  now: Date;
}): SessionError | null {
  const { date, startTime, now } = input;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    return 'invalid_slot';
  }
  if (!isBuddySlot(startTime)) return 'invalid_slot';
  if (istInstant(date, startTime).getTime() < now.getTime() + MIN_LEAD_MINUTES * MIN_MS) {
    return 'session_too_soon';
  }
  if (date > addDays(todayIst(now), BOOKING_HORIZON_DAYS)) return 'session_too_far';
  return null;
}

/** Two sessions overlap when their 60-minute windows intersect (touching is fine). */
export function overlaps(a: Date, b: Date): boolean {
  const len = SESSION_MINUTES * MIN_MS;
  return a.getTime() < b.getTime() + len && b.getTime() < a.getTime() + len;
}

export interface ReminderState {
  kind: '2h' | '15m';
  sendAt: Date;
  status: 'pending' | 'sent' | 'skipped' | 'cancelled';
}

/** Both reminders for a new session; any already past is created as skipped. */
export function reminderSchedule(startsAt: Date, now: Date): ReminderState[] {
  return REMINDER_OFFSETS.map((o) => {
    const sendAt = new Date(startsAt.getTime() - o.minutes * MIN_MS);
    return { kind: o.kind, sendAt, status: sendAt <= now ? 'skipped' : 'pending' };
  });
}

/** Pending reminders whose time has come: send them, or skip them when the session has started. */
export function dueReminders(
  booking: { startsAt: Date; reminders: ReminderState[] },
  now: Date,
): { send: ReminderState['kind'][]; skip: ReminderState['kind'][] } {
  const out = { send: [] as ReminderState['kind'][], skip: [] as ReminderState['kind'][] };
  for (const r of booking.reminders) {
    if (r.status !== 'pending' || r.sendAt > now) continue;
    (booking.startsAt <= now ? out.skip : out.send).push(r.kind);
  }
  return out;
}
