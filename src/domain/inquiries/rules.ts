import {
  INQUIRY_FOLLOW_UP_MAX_DAYS,
  type InquiryDueState,
  type InquiryStatus,
} from '../../contract';
import { addDays } from '../roster-rules/week';
import { escapeRegex } from '../text/escape-regex';

/** Server-only: lost inquiries are deleted this many days after being marked lost. */
export const INQUIRY_LOST_RETENTION_DAYS = 180;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Thrown by a transition on a closed inquiry; services map it to 409 `inquiry_closed`. */
export class InquiryClosedError extends Error {
  readonly code = 'inquiry_closed';
  constructor() {
    super('Inquiry is closed');
  }
}

export const isOpen = (status: InquiryStatus): boolean =>
  status === 'new' || status === 'follow_up';

/** The only way to write a status: keeps the stored `open` flag in step with it. */
export const statusFields = (status: InquiryStatus): { status: InquiryStatus; open: boolean } => ({
  status,
  open: isOpen(status),
});

/** Dates are IST calendar days, YYYY-MM-DD: today <= date <= today + 365. */
export function followUpDateAllowed(date: string, todayIst: string): boolean {
  return date >= todayIst && date <= addDays(todayIst, INQUIRY_FOLLOW_UP_MAX_DAYS);
}

/** Null for closed inquiries and for future dates. */
export function dueState(
  followUpOn: string | null,
  status: InquiryStatus,
  todayIst: string,
): InquiryDueState | null {
  if (!isOpen(status) || !followUpOn) return null;
  if (followUpOn < todayIst) return 'overdue';
  return followUpOn === todayIst ? 'today' : null;
}

/** The first logged follow-up moves `new` to `follow_up`. */
export function statusAfterFollowUp(status: InquiryStatus): 'follow_up' {
  if (!isOpen(status)) throw new InquiryClosedError();
  return 'follow_up';
}

export function purgeAtFor(status: InquiryStatus, closedAt: Date): Date | null {
  return status === 'lost'
    ? new Date(closedAt.getTime() + INQUIRY_LOST_RETENTION_DAYS * DAY_MS)
    : null;
}

/** 4+ digits (with spaces, + and -) search the mobile; anything else searches the name. */
export function searchFilter(
  q: string,
): { phone: { $regex: string } } | { name: { $regex: string; $options: string } } {
  const text = q.trim();
  if (/^[\d\s+-]+$/.test(text)) {
    const digits = text.replace(/\D/g, '');
    if (digits.length >= 4) return { phone: { $regex: digits } };
  }
  return { name: { $regex: escapeRegex(text), $options: 'i' } };
}

/** The enrol form's default first name. Form default only (the web app does this); recorded here. */
export const firstWord = (name: string): string => name.trim().split(/\s+/)[0] ?? '';
