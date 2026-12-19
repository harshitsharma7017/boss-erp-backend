import { ABSENCE_MIN_DAYS } from '../../contract';
import { daysBetween } from '../checkins/streak';
import { addDays } from '../roster-rules/week';

/** An absence first seen after this many days is recorded but never alerted. */
export const ABSENCE_ALERT_MAX_DAYS = 7;

interface Span {
  startDate: string;
  endDate: string;
}

/**
 * When the member's current membership cover began. Takes the live membership that is active today,
 * then walks back through earlier live memberships that end the day before (or overlap): a seamless
 * renewal does not restart cover, a renewal after a gap does. Null when none is active today.
 */
export function coverageStart(memberships: readonly Span[], today: string): string | null {
  const active = memberships.filter((m) => m.startDate <= today && today <= m.endDate);
  if (active.length === 0) return null;
  let start = active.reduce((min, m) => (m.startDate < min ? m.startDate : min), today);
  for (;;) {
    const before = memberships.filter(
      (m) => m.startDate < start && m.endDate >= addDays(start, -1),
    );
    if (before.length === 0) return start;
    start = before.reduce((min, m) => (m.startDate < min ? m.startDate : min), start);
  }
}

export interface AbsenceView {
  /** Whole IST days missed; today is not counted. */
  daysAway: number;
  /** The first missed day. It identifies the absence: a new visit and 3 more missed days is a new one. */
  anchorDate: string;
  away: boolean;
}

/**
 * Three missed days is the streak's third rest day, the day the streak ends, so rest days count as
 * absence. With no visit since joining, the days count from the start of cover.
 */
export function absence(args: {
  lastVisit: string | null;
  coverageStart: string;
  today: string;
}): AbsenceView {
  const afterVisit = args.lastVisit ? addDays(args.lastVisit, 1) : args.coverageStart;
  const anchorDate = afterVisit > args.coverageStart ? afterVisit : args.coverageStart;
  const daysAway = Math.max(0, daysBetween(anchorDate, args.today));
  return { daysAway, anchorDate, away: daysAway >= ABSENCE_MIN_DAYS };
}

/** Send from 3 to 7 days away; an absence first seen later than that is skipped. */
export function alertDecision(daysAway: number): 'send' | 'skip' {
  return daysAway >= ABSENCE_MIN_DAYS && daysAway <= ABSENCE_ALERT_MAX_DAYS ? 'send' : 'skip';
}
