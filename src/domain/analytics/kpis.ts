import {
  KPI_KEYS,
  KPI_TARGET_BOUNDS,
  type KpiKey,
  type KpiStatus,
  type Kpis,
} from '../../contract';
import { elapsedFraction, monthBounds } from '../finance/dates';

/**
 * The seven owner KPIs (task 17). All dates are IST day strings and voided rows never count (the
 * services query live rows only). For a month M and today T: D = min(T, last day of M) and f =
 * `elapsedFraction(M, T)`.
 *
 * - revenue (cumulative, paise): live payments received in M.
 * - new_members (cumulative, count): live `sale` memberships of kind `new` sold in M.
 * - renewal_rate (rate, %): of the live memberships that ended in M (end date before today), the share
 *   with a live renewal. No ended membership: no data.
 * - active_members (level, count): distinct members with a live membership covering D.
 * - avg_daily_checkins (level, per day): live check-ins in M up to today, divided by the days
 *   elapsed (today counts as a whole day).
 * - lead_conversion (rate, %): leads enrolled / leads created in M, all sources (lead_month_stats).
 * - collection_rate (rate, %): live payments (any date) on the live `sale` memberships sold in M,
 *   divided by their prices. Nothing billed: no data.
 *
 * Cumulative KPIs are judged by pace (actual >= target x f), levels and rates against the target
 * itself. Percent and per-day actuals are rounded to one decimal, and the status uses the rounded
 * number, so a tile never reads "67.0 of 67" and "Behind".
 */
export type KpiKind = 'cumulative' | 'level' | 'rate';

export const KPI_KIND: Record<KpiKey, KpiKind> = {
  revenue: 'cumulative',
  new_members: 'cumulative',
  renewal_rate: 'rate',
  active_members: 'level',
  avg_daily_checkins: 'level',
  lead_conversion: 'rate',
  collection_rate: 'rate',
};

/** `no_target` wins over `no_data`: with no target there is nothing to be behind. */
export function kpiStatus(
  kind: KpiKind,
  actual: number | null,
  target: number | null,
  f: number,
): KpiStatus {
  if (target === null) return 'no_target';
  if (actual === null) return 'no_data';
  const needed = kind === 'cumulative' ? target * f : target;
  return actual + 1e-9 >= needed ? 'on_track' : 'behind';
}

/** A KPI target the server accepts: inside the bounds, with the right number of decimals. */
export function targetAllowed(kpi: KpiKey, value: number): boolean {
  const b = KPI_TARGET_BOUNDS[kpi];
  if (!Number.isFinite(value) || value < b.min || value > b.max) return false;
  const scaled = Math.round(value * 10 ** b.decimals);
  return Math.abs(scaled / 10 ** b.decimals - value) < 1e-9;
}

/** num / den as a percent with one decimal (half up), or null with nothing to divide by. */
export function percentOf(num: number, den: number): number | null {
  if (den <= 0) return null;
  return Math.round((num * 1000) / den) / 10;
}

/** The last day the month's figures cover: its last day, or today for the current month. */
export function kpiAsOf(month: string, today: string): string {
  const { last } = monthBounds(month);
  return today < last ? today : last;
}

/** Whole days of the month that have gone by, today included: 0 for a future month. */
export function daysElapsed(month: string, today: string): number {
  if (month > today.slice(0, 7)) return 0;
  return Number(kpiAsOf(month, today).slice(8, 10));
}

/** Check-ins per elapsed day, one decimal; null before the month starts. */
export function perDay(total: number, days: number): number | null {
  if (days <= 0) return null;
  return Math.round((total * 10) / days) / 10;
}

/** The raw counts the services read from the database for one month. */
export interface KpiFacts {
  revenuePaise: number;
  newMembers: number;
  endedMemberships: number;
  renewedMemberships: number;
  activeMembers: number;
  checkIns: number;
  leadsCreated: number;
  leadsEnrolled: number;
  collectedPaise: number;
  billedPaise: number;
}

export function buildKpis(
  month: string,
  today: string,
  facts: KpiFacts,
  targets: Partial<Record<KpiKey, number>>,
): Kpis {
  const f = elapsedFraction(month, today);
  const actuals: Record<KpiKey, number | null> = {
    revenue: facts.revenuePaise,
    new_members: facts.newMembers,
    renewal_rate: percentOf(facts.renewedMemberships, facts.endedMemberships),
    active_members: facts.activeMembers,
    avg_daily_checkins: perDay(facts.checkIns, daysElapsed(month, today)),
    lead_conversion: percentOf(facts.leadsEnrolled, facts.leadsCreated),
    collection_rate: percentOf(facts.collectedPaise, facts.billedPaise),
  };
  return {
    month,
    tiles: KPI_KEYS.map((kpi) => {
      const target = targets[kpi] ?? null;
      return {
        kpi,
        actual: actuals[kpi],
        target,
        unit: KPI_TARGET_BOUNDS[kpi].unit,
        status: kpiStatus(KPI_KIND[kpi], actuals[kpi], target, f),
        elapsedFraction: f,
      };
    }),
  };
}
