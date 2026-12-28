import type { ClientSession } from 'mongoose';
import type { InquirySource } from '../../contract';
import { istMonth } from '../../domain/finance/dates';
import { campaignKeyOf } from '../../domain/leads/campaign';
import { todayIst } from '../../domain/roster-rules';
import { LeadMonthStat } from '../../models/lead-month-stat';
import { Inquiry } from '../../models/inquiry';
import { gymMatch } from '../../models/plugins/gym-scoped';

/** The counter an inquiry belongs to: the IST month it was created in, its source and campaign. */
export interface LeadStatKey {
  month: string;
  source: InquirySource;
  campaignKey: string;
  campaign: string | null;
}

export function statKeyOf(row: {
  createdAt: Date;
  source: InquirySource;
  campaign?: string | null;
}): LeadStatKey {
  const campaign = row.source === 'meta_ads' ? (row.campaign ?? null) : null;
  return {
    month: istMonth(todayIst(row.createdAt)),
    source: row.source,
    campaignKey: campaign ? campaignKeyOf(campaign) : '',
    campaign,
  };
}

const where = (k: LeadStatKey) => ({
  month: k.month,
  source: k.source,
  campaignKey: k.campaignKey,
});

/**
 * Adds to a counter, in the caller's transaction, so a failure here rolls the inquiry change back
 * with it. `created` and `enrolled` can be negative only through `moveLeadStat`.
 */
export async function bumpLeadStat(
  key: LeadStatKey,
  inc: { created?: number; enrolled?: number },
  session: ClientSession,
) {
  await LeadMonthStat.updateOne(
    where(key),
    {
      $inc: { created: inc.created ?? 0, enrolled: inc.enrolled ?? 0 },
      $setOnInsert: { campaign: key.campaign },
    },
    { upsert: true, session },
  );
}

/**
 * An open inquiry's source or campaign was edited: its creation moves from the old counter to the new
 * one. Open inquiries are never enrolled, so only `created` moves. The old counter is only lowered
 * when it holds something (a database that has not run `job:lead-stats` yet may not).
 */
export async function moveLeadStat(from: LeadStatKey, to: LeadStatKey, session: ClientSession) {
  if (from.month === to.month && from.source === to.source && from.campaignKey === to.campaignKey) {
    return;
  }
  await LeadMonthStat.updateOne(
    { ...where(from), created: { $gt: 0 } },
    { $inc: { created: -1 } },
    { session },
  );
  await bumpLeadStat(to, { created: 1 }, session);
}

export interface RebuildResult {
  /** Counters written. */
  keys: number;
  /** Inquiries counted, and how many of them are enrolled. */
  created: number;
  enrolled: number;
  /** Counters that already held more than the inquiries now show (kept in the default mode). */
  keptHigher: number;
}

/**
 * Rebuilds `lead_month_stats` from the inquiries that exist NOW (any status, counted in the IST month
 * of `createdAt`, by source and campaign; enrolled = status enrolled).
 *
 * CAN recover: every inquiry still stored: open ones, lost ones younger than 180 days, enrolled ones.
 * CANNOT recover: inquiries already gone, which are lost ones the TTL purged and any the owner
 * deleted. Their counts exist only in the counters. So the default MERGES: it raises a counter to the
 * live count and never lowers one (a counter can only be wrong-high after a bug or a hand edit; use
 * `replace` for that, knowing it forgets everything purged). A database that has never had counters
 * (before this feature) has no history to keep: leads purged before it are lost for good.
 */
export async function rebuildLeadStats(opts: { replace?: boolean } = {}): Promise<RebuildResult> {
  const groups = await Inquiry.aggregate<{
    _id: { month: string; source: InquirySource; campaignKey: string };
    campaign: string | null;
    created: number;
    enrolled: number;
  }>([
    {
      $group: {
        _id: {
          month: {
            $dateToString: { format: '%Y-%m', date: '$createdAt', timezone: 'Asia/Kolkata' },
          },
          source: '$source',
          campaignKey: { $ifNull: ['$campaignKey', ''] },
        },
        campaign: { $first: '$campaign' },
        created: { $sum: 1 },
        enrolled: { $sum: { $cond: [{ $eq: ['$status', 'enrolled'] }, 1, 0] } },
      },
    },
  ]);
  // The key for a source other than Meta ads never carries a campaign.
  const rows = groups.map((g) => ({
    ...g._id,
    campaign: g._id.source === 'meta_ads' ? g.campaign : null,
    created: g.created,
    enrolled: g.enrolled,
  }));

  let keptHigher = 0;
  if (opts.replace) {
    await LeadMonthStat.deleteMany({});
    if (rows.length) await LeadMonthStat.insertMany(rows);
  } else if (rows.length) {
    const existing = await LeadMonthStat.find({}).lean();
    const seen = new Map(
      existing.map((e) => [`${e.month}|${e.source}|${e.campaignKey}`, e] as const),
    );
    keptHigher = rows.filter((r) => {
      const e = seen.get(`${r.month}|${r.source}|${r.campaignKey}`);
      return e && (e.created > r.created || e.enrolled > r.enrolled);
    }).length;
    const gym = gymMatch(); // bulkWrite skips the gym plugin
    await LeadMonthStat.bulkWrite(
      rows.map((r) => ({
        updateOne: {
          filter: { ...gym, month: r.month, source: r.source, campaignKey: r.campaignKey },
          update: {
            $max: { created: r.created, enrolled: r.enrolled },
            $setOnInsert: { campaign: r.campaign },
          },
          upsert: true,
        },
      })),
    );
  }
  return {
    keys: rows.length,
    created: rows.reduce((n, r) => n + r.created, 0),
    enrolled: rows.reduce((n, r) => n + r.enrolled, 0),
    keptHigher,
  };
}
