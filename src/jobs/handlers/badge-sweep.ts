import type { Logger } from 'pino';
import { BodyMeasurement } from '../../models/body-measurement';
import { CheckIn } from '../../models/check-in';
import { MealLog } from '../../models/meal-log';
import { User } from '../../models/user';
import { awardBadges } from '../../services/progress/badges';
import type { Notifier } from '../../services/notifier';

export interface BadgeSweepResult {
  members: number;
  awarded: number;
  failed: number;
}

/**
 * Awards any badge the hooks missed (a failed hook, the first run after a deploy, rule changes).
 * Idempotent: the unique award row is the claim, so a second run awards and notifies nothing.
 */
export async function runBadgeSweep(
  now: Date,
  deps: { notifier: Notifier; logger?: Pick<Logger, 'error'> },
): Promise<BadgeSweepResult> {
  const [checkIns, meals, measured] = await Promise.all([
    CheckIn.distinct('memberId', { voidedAt: null }),
    MealLog.distinct('memberId', { status: 'logged' }),
    BodyMeasurement.distinct('memberId'),
  ]);
  const ids = [...new Set([...checkIns, ...meals, ...measured].map(String))];
  const members = await User.find({ _id: { $in: ids }, role: 'member' }, { _id: 1 })
    .sort({ _id: 1 })
    .lean();
  const result: BadgeSweepResult = { members: 0, awarded: 0, failed: 0 };
  for (const m of members) {
    try {
      result.awarded += (await awardBadges(String(m._id), now, deps)).length;
      result.members += 1;
    } catch (err) {
      result.failed += 1;
      deps.logger?.error(
        { memberId: String(m._id), err: err instanceof Error ? err.message : 'badge sweep failed' },
        'badge sweep member failed',
      );
    }
  }
  return result;
}
