import { WATER_GOAL, type MyWater, type WaterDay, WATER_DROP_ML } from '../../contract';
import { addDays, todayIst } from '../../domain/roster-rules/week';
import { zeroFill } from '../../domain/water/rules';
import { User } from '../../models/user';
import { WaterLog } from '../../models/water-log';

/** The caller's goal and the last `days` days (today last), zero-filled. */
export async function myWater(memberId: string, now: Date, days: number): Promise<MyWater> {
  const today = todayIst(now);
  const [rows, user] = await Promise.all([
    WaterLog.find(
      { memberId, date: { $gte: addDays(today, -(days - 1)), $lte: today } },
      { date: 1, ml: 1 },
    ).lean(),
    User.findById(memberId, { waterGoalMl: 1 }).lean(),
  ]);
  return {
    today,
    goalMl: user?.waterGoalMl ?? WATER_GOAL.default,
    dropMl: WATER_DROP_ML,
    days: zeroFill(rows, today, days),
  };
}

/** Sets the day's total to an absolute value (last write wins). A repeat of the same call changes nothing. */
export async function putWaterDay(
  memberId: string,
  date: string,
  ml: number,
  now: Date,
): Promise<WaterDay> {
  const write = () =>
    WaterLog.updateOne(
      { memberId, date },
      { $set: { ml, updatedAt: now }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true },
    );
  try {
    await write();
  } catch (e) {
    // Two devices created the day at once: the second write is a plain update.
    if ((e as { code?: number }).code !== 11000) throw e;
    await write();
  }
  return { date, ml };
}

export async function putWaterGoal(memberId: string, goalMl: number): Promise<number> {
  await User.updateOne({ _id: memberId }, { $set: { waterGoalMl: goalMl } });
  return goalMl;
}
