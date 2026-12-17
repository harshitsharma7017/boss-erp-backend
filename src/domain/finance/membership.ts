import type { MembershipSource, MembershipState, RenewalState } from '../../contract';
import { OVERDUE_WINDOW_DAYS, RENEWAL_DUE_DAYS } from '../../contract';
import { addDays } from '../roster-rules/week';
import { SALE_BACKDATE_DAYS } from './constants';

export type { MembershipState, RenewalState };

/** Derived on every read; there is no stored state and no daily job. */
export function membershipState(
  m: { startDate: string; endDate: string; voided: boolean },
  today: string,
): MembershipState {
  if (m.voided) return 'void';
  if (today < m.startDate) return 'upcoming';
  if (today > m.endDate) return 'expired';
  return 'active';
}

/**
 * Renewal state of a membership: due (ends within 7 days, or today), overdue (ended up to 30 days
 * ago) or lapsed (longer ago). Null once renewed, or when more than 7 days are left.
 */
export function renewalState(
  m: { endDate: string },
  renewed: boolean,
  today: string,
): RenewalState | null {
  if (renewed) return null;
  if (m.endDate >= today) return m.endDate <= addDays(today, RENEWAL_DUE_DAYS) ? 'due' : null;
  return m.endDate >= addDays(today, -OVERDUE_WINDOW_DAYS) ? 'overdue' : 'lapsed';
}

/** A renewal starts the day after the old end when that is within 30 days of today, else today. */
export function defaultRenewalStart(prevEnd: string, today: string): string {
  const next = addDays(prevEnd, 1);
  return next >= addDays(today, -OVERDUE_WINDOW_DAYS) ? next : today;
}

/** Inclusive date ranges overlap. */
export function overlaps(
  a: { startDate: string; endDate: string },
  b: { startDate: string; endDate: string },
): boolean {
  return a.startDate <= b.endDate && b.startDate <= a.endDate;
}

/** Sales may be backdated 30 days; migrated rows may be any past date. Never the future. */
export function saleDateAllowed(soldOn: string, today: string, source: MembershipSource): boolean {
  if (soldOn > today) return false;
  return source === 'migrated' || soldOn >= addDays(today, -SALE_BACKDATE_DAYS);
}

export const membershipKind = (hasEarlierLiveMembership: boolean): 'new' | 'renewal' =>
  hasEarlierLiveMembership ? 'renewal' : 'new';

/** Whole days from `today` to `date`; negative when `date` has passed. */
export function daysBetween(today: string, date: string): number {
  return Math.round(
    (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000,
  );
}
