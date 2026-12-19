import { Types } from 'mongoose';
import { LEADERBOARD_SIZE, type Board, type BoardEntry, type MyLevels } from '../../contract';
import { todayIst } from '../../domain/roster-rules/week';
import { levelFor, levelProgress } from '../../domain/xp/levels';
import { xpRules } from '../../domain/xp/rules';
import { User } from '../../models/user';
import { XpEvent } from '../../models/xp-event';
import { XpStats } from '../../models/xp-stats';
import { loadClubSettings } from '../club-settings';

interface Scored {
  memberId: string;
  xp: number;
}

/**
 * Ranks scored members (already filtered to the people who may appear): highest XP first, ties share
 * a competition rank (1, 1, 3). A row carries no user id: only rank, first name (or null), XP, level
 * and whether it is the caller.
 */
export function buildBoard(
  rows: Scored[],
  opts: {
    callerId: string;
    showNames: boolean;
    firstNameOf: (id: string) => string;
    levelOf: (id: string) => number;
  },
): Board {
  const sorted = rows
    .filter((r) => r.xp > 0)
    .sort((a, b) => b.xp - a.xp || a.memberId.localeCompare(b.memberId));
  const all: BoardEntry[] = [];
  sorted.forEach((r, i) => {
    const rank = i > 0 && sorted[i - 1]!.xp === r.xp ? all[i - 1]!.rank : i + 1;
    all.push({
      rank,
      firstName: opts.showNames ? opts.firstNameOf(r.memberId) : null,
      xp: r.xp,
      level: opts.levelOf(r.memberId),
      you: r.memberId === opts.callerId,
    });
  });
  const entries = all.slice(0, LEADERBOARD_SIZE);
  const callerIndex = sorted.findIndex((r) => r.memberId === opts.callerId);
  return {
    entries,
    you: callerIndex >= LEADERBOARD_SIZE ? all[callerIndex]! : null,
    rankedCount: sorted.length,
  };
}

/** The member's Levels page: own XP and events, the rules, and both leaderboards. */
export async function levelsFor(memberId: string, now: Date): Promise<MyLevels> {
  const id = new Types.ObjectId(memberId);
  const today = todayIst(now);
  const monthStart = `${today.slice(0, 7)}-01`;
  const [club, me, stats, recent, month, members] = await Promise.all([
    loadClubSettings(),
    User.findById(id, { rankingOptOut: 1 }).lean(),
    XpStats.findOne({ memberId: id }).lean(),
    XpEvent.find({ memberId: id }).sort({ date: -1, _id: -1 }).limit(10).lean(),
    XpEvent.aggregate<{ _id: Types.ObjectId; xp: number }>([
      { $match: { date: { $gte: monthStart, $lte: today } } },
      { $group: { _id: '$memberId', xp: { $sum: '$xp' } } },
    ]),
    // Only active members who have not left the gym ranking may appear (staff and suspended never do).
    User.find(
      { role: 'member', status: 'active', rankingOptOut: { $ne: true } },
      { firstName: 1 },
    ).lean(),
  ]);
  const names = new Map(members.map((m) => [String(m._id), m.firstName]));
  const total = stats?.total ?? 0;
  const optedOut = !!me?.rankingOptOut;

  const totals = await XpStats.find(
    { total: { $gt: 0 } },
    { memberId: 1, total: 1, level: 1 },
  ).lean();
  const eligibleTotals = totals.filter((t) => names.has(String(t.memberId)));
  const levels = new Map(totals.map((t) => [String(t.memberId), t.level]));
  const board = (rows: Scored[]) =>
    buildBoard(rows, {
      callerId: memberId,
      showNames: club.leaderboardNames,
      firstNameOf: (mid) => names.get(mid) ?? '',
      levelOf: (mid) => levels.get(mid) ?? 1,
    });

  const allTime = board(eligibleTotals.map((t) => ({ memberId: String(t.memberId), xp: t.total })));
  const monthly = board(
    month
      .filter((m) => names.has(String(m._id)))
      .map((m) => ({ memberId: String(m._id), xp: m.xp })),
  );
  const progress = levelProgress(total);
  return {
    level: stats?.level ?? levelFor(total),
    xp: total,
    levelStartXp: progress.levelStartXp,
    nextLevelXp: progress.nextLevelXp,
    rules: xpRules(),
    recent: recent.map((e) => ({
      id: String(e._id),
      date: e.date,
      source: e.source,
      xp: e.xp,
      mealSlot: e.mealSlot ?? null,
      badgeId: e.badgeId ?? null,
    })),
    ranking: optedOut
      ? 'opted_out'
      : allTime.entries.some((e) => e.you) || allTime.you
        ? 'ranked'
        : 'unranked',
    leaderboard: { month: monthly, allTime },
  };
}
