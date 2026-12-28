import mongoose, { Types } from 'mongoose';
import { todayIst } from '../../domain/roster-rules';
import { audit } from '../../lib/audit';
import { runInGym, runSystem, scopedGymId } from '../../lib/gym-context';
import { HttpError } from '../../lib/http-error';
import { Gym } from '../../models/gym';
import { RosterEntry } from '../../models/roster-entry';
import { User } from '../../models/user';
import { removeFromBuddy } from '../buddy/cascade';
import type { Notifier } from '../notifier';

/**
 * Moves an admin, trainer or member from the gym in scope to `toGymId` (docs/multi-gym-plan.md, MG-09).
 * - A member leaves Gym Buddy in the old gym (profile, invites, matches and future sessions end);
 *   their memberships and payments stay in the old gym's books. Feed, ranks and check-in follow
 *   the new gym at once, because every request reads the user's gym afresh.
 * - Staff lose their future roster entries in the old gym.
 * Audited in both gyms with ids only.
 */
export async function moveUserToGym(
  actorId: string,
  userId: string,
  toGymId: string,
  ctx: { now: Date; notifier: Notifier },
): Promise<void> {
  const fromGymId = scopedGymId();
  if (toGymId === fromGymId) {
    throw new HttpError(400, 'They are already in that gym', 'same_gym');
  }
  const target = await runSystem(() => Gym.findById(toGymId, { active: 1 }).lean().exec());
  if (!target) throw new HttpError(404, 'Unknown gym', 'gym_not_found');
  if (!target.active) throw new HttpError(409, 'That gym is archived', 'gym_archived');

  const user = await User.findById(userId); // the gym in scope only: another gym's id is not found
  if (!user) throw HttpError.notFound();
  if (user.role === 'owner')
    throw new HttpError(400, 'The owner works in every gym', 'not_movable');

  const notifyIds: string[] = [];
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      notifyIds.length = 0;
      if (user.role === 'member') {
        notifyIds.push(...(await removeFromBuddy(user.id as string, 'ineligible', session, ctx)));
      } else {
        await RosterEntry.deleteMany(
          { trainerId: user._id, date: { $gt: todayIst(ctx.now) } },
          { session },
        );
      }
      // The only write that crosses gyms: the raw driver, outside the plugin's same-gym guard.
      await User.collection.updateOne(
        { _id: user._id },
        { $set: { gymId: new Types.ObjectId(toGymId) } },
        { session },
      );
      const entry = {
        actorId,
        action: 'user.move_gym' as const,
        entity: 'user',
        entityId: user.id as string,
        before: { gymId: fromGymId },
        after: { gymId: toGymId },
      };
      await audit(entry, { session });
      await runInGym(toGymId, () => audit(entry, { session }));
    });
  } finally {
    await session.endSession();
  }
  await ctx.notifier.dispatch(notifyIds);
}
