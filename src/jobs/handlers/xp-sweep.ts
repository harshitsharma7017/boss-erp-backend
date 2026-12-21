import mongoose from 'mongoose';
import type { Logger } from 'pino';
import { CheckIn } from '../../models/check-in';
import { MealLog } from '../../models/meal-log';
import { User } from '../../models/user';
import { XpStats } from '../../models/xp-stats';
import { refreshXp } from '../../services/xp/refresh';
import type { Notifier } from '../../services/notifier';

export interface XpSweepResult {
  /** Members refreshed. */
  members: number;
  /** Level-up notifications sent (only in 09:00 to 20:59 IST). */
  leveledUp: number;
  /** Members whose refresh failed; the sweep carries on with the next one. */
  failed: number;
}

export interface XpSweepDeps {
  notifier: Notifier;
  logger?: Pick<Logger, 'error'>;
}

/**
 * Rebuilds the XP of every member who has check-ins, saved meals, badges or an XP row, one at a time.
 * This is how badges from the nightly badge sweep and the first build after a deploy are counted.
 * It is idempotent (a second run changes nothing) and never sends a level-up outside 09:00 to 20:59
 * IST: `refreshXp` claims the level before it notifies and checks the hour itself.
 */
export async function runXpSweep(now: Date, deps: XpSweepDeps): Promise<XpSweepResult> {
  const raw = mongoose.connection.db;
  const [checkIns, meals, stats, badges] = await Promise.all([
    CheckIn.distinct('memberId'),
    MealLog.distinct('memberId', { status: 'logged' }),
    XpStats.distinct('memberId'),
    raw ? raw.collection('badge_awards').distinct('memberId') : [],
  ]);
  const ids = [...new Set([...checkIns, ...meals, ...stats, ...badges].map(String))];
  const members = await User.find({ _id: { $in: ids }, role: 'member' }, { _id: 1 })
    .sort({ _id: 1 })
    .lean();

  const result: XpSweepResult = { members: 0, leveledUp: 0, failed: 0 };
  for (const m of members) {
    try {
      const r = await refreshXp(String(m._id), now, deps);
      result.members += 1;
      if (r.leveledUp) result.leveledUp += 1;
    } catch (err) {
      result.failed += 1;
      deps.logger?.error(
        { memberId: String(m._id), err: err instanceof Error ? err.message : 'xp refresh failed' },
        'xp sweep member failed',
      );
    }
  }
  return result;
}
