import { RANK_WINDOW_DAYS, type MyRank } from '../../contract';
import { competitionRank, rankWindow } from '../../domain/checkins/rank';
import { CheckIn } from '../../models/check-in';
import { User } from '../../models/user';

/**
 * The caller's own rank by gym days in the rolling window. Suspended and opted-out members are not
 * counted. Only two integers about other members leave this function: rankedCount and the rank.
 */
export async function myRank(memberId: string, today: string): Promise<MyRank> {
  const { from, to } = rankWindow(today);
  const inWindow = { date: { $gte: from, $lte: to }, voidedAt: null };
  const [me, visits] = await Promise.all([
    User.findById(memberId, { rankingOptOut: 1 }).lean(),
    CheckIn.countDocuments({ memberId, ...inWindow }),
  ]);
  const base = { visits, windowDays: RANK_WINDOW_DAYS };
  if (me?.rankingOptOut) return { ...base, status: 'opted_out', rank: null, rankedCount: null };
  if (visits === 0) return { ...base, status: 'unranked', rank: null, rankedCount: null };
  const excluded = await User.find(
    { $or: [{ status: { $ne: 'active' } }, { rankingOptOut: true }] },
    { _id: 1 },
  ).lean();
  const [counts] = await CheckIn.aggregate<{ ranked: { n: number }[]; above: { n: number }[] }>([
    { $match: { ...inWindow, memberId: { $nin: excluded.map((u) => u._id) } } },
    { $group: { _id: '$memberId', visits: { $sum: 1 } } },
    {
      $facet: {
        ranked: [{ $count: 'n' }],
        above: [{ $match: { visits: { $gt: visits } } }, { $count: 'n' }],
      },
    },
  ]);
  return {
    ...base,
    status: 'ranked',
    rank: competitionRank(visits, counts?.above[0]?.n ?? 0),
    rankedCount: counts?.ranked[0]?.n ?? 0,
  };
}
