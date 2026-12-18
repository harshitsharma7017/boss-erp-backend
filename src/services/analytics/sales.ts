import type { RangeQuery, SalesReport } from '../../contract';
import { conversionByMonth, conversionRate, SHORT_PLAN_MONTHS } from '../../domain/analytics/sales';
import { istMonth, monthBounds } from '../../domain/finance/dates';
import { addDays, todayIst } from '../../domain/roster-rules';
import { Membership } from '../../models/membership';
import { reportMonths } from './range';

const NO_OFFER = 'No offer';

/**
 * Sales, offer results and 3-month to 1-year conversion (task 7), owner only. Sales and offers are live
 * `sale` memberships by the IST month of `soldOn` (migrated ones are not sales; voided never count).
 * The conversion rule is on `conversionByMonth` in the domain file.
 */
export async function salesReport(q: RangeQuery, now: Date): Promise<SalesReport> {
  const today = todayIst(now);
  const months = reportMonths(q, today);
  const first = monthBounds(q.from).first;
  const last = monthBounds(q.to).last;
  const sold = { voidedAt: null, source: 'sale', soldOn: { $gte: first, $lte: last } };
  const yesterday = addDays(today, -1);

  const [byMonth, byOffer, shortEnded] = await Promise.all([
    Membership.aggregate<{
      _id: { month: string; kind: 'new' | 'renewal' };
      count: number;
      billed: number;
      discount: number;
    }>([
      { $match: sold },
      {
        $group: {
          _id: { month: { $substrBytes: ['$soldOn', 0, 7] }, kind: '$kind' },
          count: { $sum: 1 },
          billed: { $sum: '$pricePaise' },
          discount: { $sum: '$discountPaise' },
        },
      },
    ]),
    Membership.aggregate<{
      _id: unknown;
      name: string | null;
      count: number;
      gross: number;
      discount: number;
      net: number;
      collected: number;
    }>([
      { $match: sold },
      { $sort: { soldOn: -1 } }, // the offer's name as of its latest sale
      {
        $group: {
          _id: '$offer.offerId',
          name: { $first: '$offer.name' },
          count: { $sum: 1 },
          gross: { $sum: '$plan.feePaise' },
          discount: { $sum: '$discountPaise' },
          net: { $sum: '$pricePaise' },
          collected: { $sum: '$paidPaise' },
        },
      },
    ]),
    // The cohort: live 3-month memberships (any source) that ended in the range and before today.
    Membership.find(
      {
        voidedAt: null,
        'plan.durationMonths': SHORT_PLAN_MONTHS,
        endDate: { $gte: first, $lte: last < yesterday ? last : yesterday },
      },
      { endDate: 1 },
    ).lean(),
  ]);

  const renewals = shortEnded.length
    ? await Membership.find(
        { previousMembershipId: { $in: shortEnded.map((m) => m._id) }, voidedAt: null },
        { previousMembershipId: 1, 'plan.durationMonths': 1 },
      ).lean()
    : [];
  const renewedInto = new Map(
    renewals.map((r) => [String(r.previousMembershipId), r.plan.durationMonths] as const),
  );
  const conversion = conversionByMonth(
    months,
    shortEnded.map((m) => ({ id: String(m._id), endDate: m.endDate })),
    renewedInto,
    today,
  );

  const rows = months.map((month) => {
    const at = (kind: 'new' | 'renewal') =>
      byMonth.find((r) => r._id.month === month && r._id.kind === kind);
    const parts = [at('new'), at('renewal')];
    return {
      month,
      newCount: at('new')?.count ?? 0,
      renewalCount: at('renewal')?.count ?? 0,
      billedPaise: parts.reduce((n, r) => n + (r?.billed ?? 0), 0),
      discountPaise: parts.reduce((n, r) => n + (r?.discount ?? 0), 0),
      partial: month === istMonth(today),
    };
  });

  const offers = byOffer
    .map((o) => ({
      offerId: o._id ? String(o._id) : null,
      name: o._id ? (o.name ?? '') : NO_OFFER,
      count: o.count,
      grossPaise: o.gross,
      discountPaise: o.discount,
      netPaise: o.net,
      collectedPaise: o.collected,
    }))
    .sort(
      (a, b) =>
        Number(a.offerId === null) - Number(b.offerId === null) ||
        b.count - a.count ||
        a.name.localeCompare(b.name),
    );

  const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + f(r), 0);
  const ended = conversion.reduce((n, c) => n + c.ended, 0);
  const toYear = conversion.reduce((n, c) => n + c.toYear, 0);
  return {
    from: q.from,
    to: q.to,
    currentMonth: istMonth(today),
    months: rows,
    offers,
    conversion,
    totals: {
      newCount: sum((r) => r.newCount),
      renewalCount: sum((r) => r.renewalCount),
      billedPaise: sum((r) => r.billedPaise),
      discountPaise: sum((r) => r.discountPaise),
      conversion: { ended, toYear, rate: conversionRate(toYear, ended) },
    },
  };
}
