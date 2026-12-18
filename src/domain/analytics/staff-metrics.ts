import {
  STAFF_METRICS_BY_ROLE,
  STAFF_TARGET_MONTHS_AHEAD,
  type StaffMetric,
  type StaffTargetRole,
} from '../../contract';
import { monthBounds } from '../finance/dates';

/**
 * Staff targets (task 9). For staff S and month M (IST), the server measures:
 * - memberships_sold: live `sale` memberships with soldBy = S and soldOn in M;
 * - renewals_sold: the same, kind `renewal` only;
 * - leads_converted: enrolled inquiries with closedBy = S and closedAt in M;
 * - collections: live payments with recordedBy = S and receivedOn in M (paise);
 * - active_clients (trainers): distinct members whose live membership names S and covers D, where
 *   D = min(today, last day of M);
 * - custom: the progress the staff member typed.
 */
export function metricAllowedForRole(role: string, metric: StaffMetric): boolean {
  const list = STAFF_METRICS_BY_ROLE[role as StaffTargetRole];
  return !!list && list.includes(metric);
}

const nextMonth = (month: string): string => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

/** The UTC instants of the start of the month's first IST day and of the next month's first IST day. */
export function istMonthRange(month: string): { from: Date; to: Date } {
  return {
    from: new Date(`${monthBounds(month).first}T00:00:00+05:30`),
    to: new Date(`${monthBounds(nextMonth(month)).first}T00:00:00+05:30`),
  };
}

/** A month at most `STAFF_TARGET_MONTHS_AHEAD` (3) months after the current IST month. Any past month is fine. */
export function targetMonthAllowed(month: string, today: string): boolean {
  let limit = today.slice(0, 7);
  for (let i = 0; i < STAFF_TARGET_MONTHS_AHEAD; i += 1) limit = nextMonth(limit);
  return month <= limit;
}
