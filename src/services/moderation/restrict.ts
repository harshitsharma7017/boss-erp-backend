import type { ClientSession } from 'mongoose';
import { audit } from '../../lib/audit';
import { User } from '../../models/user';

/** Pauses a member's Community access (they can neither read nor post, and others stop seeing them). */
export async function restrictFeed(
  memberId: string,
  actorId: string,
  now: Date,
  session: ClientSession,
): Promise<void> {
  await User.updateOne(
    { _id: memberId },
    { $set: { feedRestrictedAt: now, feedRestrictedBy: actorId } },
    { session },
  );
  await audit(
    { actorId, action: 'feed.restrict', entity: 'user', entityId: memberId },
    { session },
  );
}

export async function unrestrictFeed(
  memberId: string,
  actorId: string,
  session?: ClientSession,
): Promise<void> {
  const opts = session ? { session } : {};
  await User.updateOne(
    { _id: memberId },
    { $set: { feedRestrictedAt: null, feedRestrictedBy: null } },
    opts,
  );
  await audit({ actorId, action: 'feed.unrestrict', entity: 'user', entityId: memberId }, opts);
}
