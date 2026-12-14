import type { ClientSession, Types } from 'mongoose';
import type { Streak } from '../../contract';
import { computeStreakStats, streakView } from '../../domain/checkins/streak';
import { CheckIn } from '../../models/check-in';
import { CheckInStats } from '../../models/check-in-stats';

type Id = Types.ObjectId | string;

/** Rebuilds a member's stored stats from their live check-in dates. Cheap: one row per gym day. */
export async function recomputeStats(memberId: Id, session?: ClientSession) {
  const dates = await CheckIn.distinct('date', { memberId, voidedAt: null }).session(
    session ?? null,
  );
  const stats = computeStreakStats(dates as string[]);
  await CheckInStats.updateOne(
    { memberId },
    { $set: { ...stats, updatedAt: new Date() } },
    { upsert: true, session },
  );
  return stats;
}

/** The member's streak as of today (decay applied on read). */
export async function streakFor(memberId: Id, today: string): Promise<Streak> {
  const stats = await CheckInStats.findOne({ memberId }).lean();
  return streakView(stats, today);
}

/** Rebuilds stats for every member with check-ins (seed, or after a rule change). Idempotent. */
export async function recomputeAllStats(): Promise<number> {
  const ids = (await CheckIn.distinct('memberId')) as Types.ObjectId[];
  for (const id of ids) await recomputeStats(id);
  return ids.length;
}
