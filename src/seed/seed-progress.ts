import { addDays, todayIst } from '../domain/roster-rules';
import { BadgeAward } from '../models/badge-award';
import { BodyMeasurement } from '../models/body-measurement';
import { ProgressInsight } from '../models/progress-insight';
import { User } from '../models/user';
import { awardBadges } from '../services/progress/badges';
import type { Notifier } from '../services/notifier';
import { byKey } from './fixtures/users';

export const progressIndexes = () => [
  BodyMeasurement.syncIndexes(),
  ProgressInsight.syncIndexes(),
  BadgeAward.syncIndexes(),
];

/** Aarav's 12 weekly weigh-ins, oldest first, ending 3 days ago: 82.4 kg down to 79.1 kg. */
export function aaravMeasurements(now: Date) {
  const today = todayIst(now);
  const aarav = byKey('aarav')._id;
  const weights = [82.4, 82.0, 81.9, 81.5, 81.6, 81.0, 80.7, 80.4, 80.2, 79.8, 79.5, 79.1];
  const bodyFat: Record<number, number> = { 0: 24.0, 4: 23.4, 8: 22.7, 11: 22.1 };
  const waist: Record<number, number> = { 0: 92.0, 6: 90.0, 11: 88.5 };
  return weights.map((weightKg, i) => ({
    memberId: aarav,
    date: addDays(today, -3 - (weights.length - 1 - i) * 7),
    weightKg,
    bodyFatPct: bodyFat[i] ?? null,
    waistCm: waist[i] ?? null,
    recordedBy: aarav,
    recordedByRole: 'member' as const,
  }));
}

/**
 * Measurements, then every member's badges from the seeded data, without notifications (nobody
 * starts with a pile of "new badge" alerts). Runs before the XP rebuild so badges count.
 */
export async function seedProgress(now: Date) {
  await BodyMeasurement.insertMany(aaravMeasurements(now));
  const silent = { notify: async () => [], dispatch: async () => undefined } as unknown as Notifier;
  const members = await User.find({ role: 'member' }, { _id: 1 }).sort({ _id: 1 }).lean();
  for (const m of members)
    await awardBadges(String(m._id), now, { notifier: silent }, { notify: false });
}
