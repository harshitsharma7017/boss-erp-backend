import {
  KPI_KEYS,
  type KpiKey,
  type KpiTargets,
  type Kpis,
  type PutKpiTargets,
  type Role,
} from '../../contract';
import { buildKpis, kpiAsOf, targetAllowed, type KpiFacts } from '../../domain/analytics/kpis';
import { monthBounds } from '../../domain/finance/dates';
import { addDays, todayIst } from '../../domain/roster-rules/week';
import { targetMonthAllowed } from '../../domain/analytics/staff-metrics';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { withTx } from '../../lib/tx';
import { CheckIn } from '../../models/check-in';
import { KpiTarget } from '../../models/kpi-target';
import { LeadMonthStat } from '../../models/lead-month-stat';
import { Membership } from '../../models/membership';
import { Payment } from '../../models/payment';

type Actor = { id: string; role: Role };

const sum = async (rows: Promise<{ total: number }[]>) => (await rows)[0]?.total ?? 0;

/** The counts behind the KPI tiles for one month (formulas on `domain/analytics/kpis.ts`). */
export async function kpiFacts(month: string, today: string): Promise<KpiFacts> {
  const { first, last } = monthBounds(month);
  const asOf = kpiAsOf(month, today);
  const endedTo = asOf < addDays(today, -1) ? asOf : addDays(today, -1); // ended before today
  const live = { voidedAt: null };

  const [revenuePaise, newMembers, ended, active, checkIns, leads, sold] = await Promise.all([
    sum(
      Payment.aggregate<{ total: number }>([
        { $match: { ...live, receivedOn: { $gte: first, $lte: last } } },
        { $group: { _id: null, total: { $sum: '$amountPaise' } } },
      ]),
    ),
    Membership.countDocuments({
      ...live,
      kind: 'new',
      source: 'sale',
      soldOn: { $gte: first, $lte: last },
    }),
    Membership.find({ ...live, endDate: { $gte: first, $lte: endedTo } }, { _id: 1 }).lean(),
    Membership.distinct('memberId', {
      ...live,
      startDate: { $lte: asOf },
      endDate: { $gte: asOf },
    }),
    CheckIn.countDocuments({ ...live, date: { $gte: first, $lte: asOf } }),
    LeadMonthStat.aggregate<{ created: number; enrolled: number }>([
      { $match: { month } },
      { $group: { _id: null, created: { $sum: '$created' }, enrolled: { $sum: '$enrolled' } } },
    ]),
    Membership.find(
      { ...live, source: 'sale', soldOn: { $gte: first, $lte: last } },
      { pricePaise: 1 },
    ).lean(),
  ]);

  const endedIds = ended.map((m) => m._id);
  const renewedMemberships = endedIds.length
    ? await Membership.countDocuments({ ...live, previousMembershipId: { $in: endedIds } })
    : 0;
  const soldIds = sold.map((m) => m._id);
  const collectedPaise = soldIds.length
    ? await sum(
        Payment.aggregate<{ total: number }>([
          { $match: { ...live, membershipId: { $in: soldIds } } },
          { $group: { _id: null, total: { $sum: '$amountPaise' } } },
        ]),
      )
    : 0;

  return {
    revenuePaise,
    newMembers,
    endedMemberships: endedIds.length,
    renewedMemberships,
    activeMembers: active.length,
    checkIns,
    leadsCreated: leads[0]?.created ?? 0,
    leadsEnrolled: leads[0]?.enrolled ?? 0,
    collectedPaise,
    billedPaise: sold.reduce((total, m) => total + m.pricePaise, 0),
  };
}

async function targetMap(month: string): Promise<Partial<Record<KpiKey, number>>> {
  const rows = await KpiTarget.find({ month }).lean();
  return Object.fromEntries(rows.map((r) => [r.kpi, r.value]));
}

/** The seven tiles for a month (the current IST month by default); a month in the future is 400 `range_invalid`. */
export async function kpisFor(month: string | undefined, now: Date): Promise<Kpis> {
  const today = todayIst(now);
  const m = month ?? today.slice(0, 7);
  if (m > today.slice(0, 7))
    throw new HttpError(400, 'Pick a month up to this one', 'range_invalid');
  const [facts, targets] = await Promise.all([kpiFacts(m, today), targetMap(m)]);
  return buildKpis(m, today, facts, targets);
}

/** Every KPI key is present: the target, or null when none is set. */
export async function getKpiTargets(month: string | undefined, now: Date): Promise<KpiTargets> {
  const m = month ?? todayIst(now).slice(0, 7);
  const set = await targetMap(m);
  return { month: m, targets: Object.fromEntries(KPI_KEYS.map((k) => [k, set[k] ?? null])) };
}

/**
 * Owner only. A number sets a target, null clears it, an absent key is left alone. Every value must be
 * inside its KPI's bounds and the month at most 3 ahead, or nothing is written (400 `target_invalid`).
 */
export async function putKpiTargets(
  actor: Actor,
  input: PutKpiTargets,
  now: Date,
): Promise<KpiTargets> {
  const invalid = (message: string) => new HttpError(400, message, 'target_invalid');
  if (!targetMonthAllowed(input.month, todayIst(now))) {
    throw invalid('That month is too far ahead');
  }
  const entries = Object.entries(input.targets) as [KpiKey, number | null | undefined][];
  for (const [kpi, value] of entries) {
    if (typeof value === 'number' && !targetAllowed(kpi, value)) {
      throw invalid(`That target is not allowed for ${kpi}`);
    }
  }
  await withTx(async (s) => {
    for (const [kpi, value] of entries) {
      if (value === undefined) continue;
      if (value === null) {
        await KpiTarget.deleteOne({ month: input.month, kpi }, { session: s });
      } else {
        await KpiTarget.updateOne(
          { month: input.month, kpi },
          { $set: { value, updatedBy: actor.id } },
          { upsert: true, session: s },
        );
      }
    }
    await audit(
      {
        actorId: actor.id,
        action: 'kpi_target.update',
        entity: 'kpi_target',
        entityId: actor.id,
        after: {
          month: input.month,
          kpis: entries.filter(([, v]) => v !== undefined).map(([k]) => k),
        },
      },
      { session: s },
    );
  });
  return getKpiTargets(input.month, now);
}
