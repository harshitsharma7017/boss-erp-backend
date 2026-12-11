import type { ClientSession, Types } from 'mongoose';
import type { NotificationEventType } from '../../contract';
import { BuddyInvite } from '../../models/buddy-invite';
import { BuddyMatch } from '../../models/buddy-match';
import { BuddyProfile } from '../../models/buddy-profile';
import { BuddySkip } from '../../models/buddy-skip';
import { Notification } from '../../models/notification';

export type EndReason = 'opt_out' | 'restricted' | 'ineligible' | 'blocked';

const BUDDY_NOTIFICATION_TYPES: NotificationEventType[] = [
  'buddy_invite',
  'buddy_match',
  'booking_reminder',
];

/**
 * Takes a member out of Gym Buddy inside the caller's transaction: deletes the profile and skips,
 * cancels pending invites, ends active matches and deletes their own buddy notifications. Partners'
 * stale invite notifications about them are deleted too. Idempotent.
 */
export async function removeFromBuddy(
  memberId: string | Types.ObjectId,
  reason: Exclude<EndReason, 'blocked'>,
  session: ClientSession,
): Promise<void> {
  const id = String(memberId);
  const now = new Date();
  await BuddyProfile.deleteOne({ memberId: id }, { session });
  await BuddySkip.deleteMany({ $or: [{ skipperId: id }, { skippedId: id }] }, { session });
  await BuddyInvite.updateMany(
    { status: 'pending', $or: [{ fromId: id }, { toId: id }] },
    { $set: { status: 'cancelled', cancelReason: reason, respondedAt: now } },
    { session },
  );
  await BuddyMatch.updateMany(
    { status: 'active', $or: [{ aId: id }, { bId: id }] },
    { $set: { status: 'ended', endedReason: reason, endedAt: now } },
    { session },
  );
  await Notification.deleteMany(
    { userId: id, type: { $in: BUDDY_NOTIFICATION_TYPES } },
    { session },
  );
  await Notification.deleteMany(
    { type: 'buddy_invite', readAt: null, 'payload.memberId': id },
    { session },
  );
}
