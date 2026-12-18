import { OVERDUE_WINDOW_DAYS, type ConversionMonth } from '../../contract';
import { istMonth } from '../finance/dates';
import { addDays } from '../roster-rules/week';

/** A plan this many months or longer counts as "1 year" for conversion. */
export const YEAR_PLAN_MONTHS = 12;
/** The plan length whose members are watched for an upgrade to a year. */
export const SHORT_PLAN_MONTHS = 3;

export interface EndedMembership {
  id: string;
  /** IST YYYY-MM-DD. */
  endDate: string;
}

/**
 * CONVERSION FROM 3 MONTHS TO 1 YEAR (task 7), by the month the 3-month membership ended.
 *
 * Denominator ("ended"), for cohort month M: memberships whose plan snapshot is 3 months, that are
 * live (a voided one never counts), of any source (a migrated 3-month membership is a real
 * 3-month member), and whose end date is in M AND before today. A membership still running or not
 * yet started is not "ended" and is in no cohort, so a cohort only ever holds finished terms; the
 * current month holds only those that finished before today and is flagged `partial`.
 *
 * Numerator: each one is judged by its LIVE renewal in the renewal chain (the membership whose
 * `previousMembershipId` is it), made at ANY time, including one queued before the end or sold
 * long after. Only that next link is read (3 -> 1 -> 12 counts as toOther). The renewal's plan
 * length decides: 12 months or more is `toYear`, any other `toOther`; no live renewal is
 * `notRenewed`. A voided renewal is not a renewal. A member who comes back later with a new
 * membership that is not linked as a renewal is `notRenewed`.
 *
 * `pending` is the part of `notRenewed` that ended within the last 30 days (the Overdue window), who
 * can still renew, so the rate can still rise. The rate is toYear / ended, null when nothing ended.
 * The rate keeps moving after the fact (a late renewal) because it reads today's chain.
 */
export function conversionByMonth(
  months: string[],
  ended: EndedMembership[],
  /** Duration in months of each membership's live renewal, by membership id. */
  renewedInto: ReadonlyMap<string, number>,
  today: string,
): ConversionMonth[] {
  const pendingFrom = addDays(today, -OVERDUE_WINDOW_DAYS);
  const rows = new Map<string, ConversionMonth>(
    months.map((month) => [
      month,
      {
        month,
        ended: 0,
        toYear: 0,
        toOther: 0,
        notRenewed: 0,
        pending: 0,
        rate: null,
        partial: month === istMonth(today),
      },
    ]),
  );
  for (const m of ended) {
    if (m.endDate >= today) continue;
    const row = rows.get(istMonth(m.endDate));
    if (!row) continue;
    row.ended++;
    const into = renewedInto.get(m.id);
    if (into === undefined) {
      row.notRenewed++;
      if (m.endDate >= pendingFrom) row.pending++;
    } else if (into >= YEAR_PLAN_MONTHS) {
      row.toYear++;
    } else {
      row.toOther++;
    }
  }
  for (const row of rows.values()) row.rate = row.ended ? row.toYear / row.ended : null;
  return [...rows.values()];
}

/** The conversion rate over many cohorts: toYear / ended, null when nothing ended. */
export const conversionRate = (toYear: number, ended: number): number | null =>
  ended ? toYear / ended : null;
