import type { Types } from 'mongoose';
import { computeStreakStats } from '../domain/checkins/streak';
import { CheckIn } from '../models/check-in';
import { CheckInStats } from '../models/check-in-stats';
import { GymEventModel } from '../models/event';

/** Inserts live check-ins on the given IST dates and rebuilds the member's stats. */
export async function seedCheckIns(memberId: Types.ObjectId | string, dates: string[]) {
  await CheckIn.insertMany(
    dates.map((date) => ({ memberId, date, at: new Date(`${date}T03:30:00Z`) })),
  );
  const all = await CheckIn.distinct('date', { memberId, voidedAt: null });
  await CheckInStats.updateOne(
    { memberId },
    { $set: computeStreakStats(all as string[]) },
    { upsert: true },
  );
}

export async function syncCheckInIndexes() {
  await Promise.all([CheckIn, CheckInStats, GymEventModel].map((m) => m.syncIndexes()));
}
