import type { ClientSession, Types } from 'mongoose';
import type { NotificationEventType } from '../../contract';
import { Booking } from '../../models/booking';
import { BuddyInvite } from '../../models/buddy-invite';
import { BuddyMatch } from '../../models/buddy-match';
import { BuddyProfile } from '../../models/buddy-profile';
import { BuddySkip } from '../../models/buddy-skip';
import { Notification } from '../../models/notification';
import { User } from '../../models/user';
import type { Notifier } from '../notifier';

export type EndReason = 'opt_out' | 'restricted' | 'ineligible' | 'blocked';

const BUDDY_NOTIFICATION_TYPES: NotificationEventType[] = [
  'buddy_invite',
  'buddy_match',
  'booking_created',
  'booking_cancelled',
  'booking_reminder',
];

/** Also cleaned between a blocked pair: the commenter's id is `payload.memberId`. */
const PAIR_NOTIFICATION_TYPES: NotificationEventType[] = [
  ...BUDDY_NOTIFICATION_TYPES,
  'comment_on_post',
];

/** Cancels the booked, not yet started sessions matching `filter`, and their pending reminders. */
async function cancelFutureBookings(
  filter: Record<string, unknown>,
  by: string | Types.ObjectId,
  reason: 'opt_out' | 'restricted' | 'ineligible' | 'blocked',
  now: Date,
  session: ClientSession,
) {
  const rows = await Booking.find({ ...filter, status: 'booked', startsAt: { $gt: now } }).session(
    session,
  );
  for (const b of rows) {
    b.status = 'cancelled';
    b.cancelledBy = by as Types.ObjectId;
    b.cancelReason = reason;
    for (const r of b.reminders) if (r.status === 'pending') r.status = 'cancelled';
    await b.save({ session });
  }
  return rows;
}

/**
 * Takes a member out of Gym Buddy inside the caller's transaction: deletes the profile and skips,
 * cancels pending invites, ends active matches, cancels their future sessions (partners are told
 * the session was cancelled) and deletes their own buddy notifications. Partners' stale invite
 * notifications about them are deleted too. Idempotent. Returns notification ids to dispatch
 * after commit.
 */
export async function removeFromBuddy(
  memberId: string | Types.ObjectId,
  reason: Exclude<EndReason, 'blocked'>,
  session: ClientSession,
  ctx: { now: Date; notifier: Notifier },
): Promise<string[]> {
  const id = String(memberId);
  const { now } = ctx;
  const cancelled = await cancelFutureBookings({ memberIds: id }, id, reason, now, session);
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

  const ids: string[] = [];
  if (cancelled.length > 0) {
    const leaver = await User.findById(id, { firstName: 1 }).session(session).lean();
    for (const b of cancelled) {
      const partners = b.memberIds.map(String).filter((m) => m !== id);
      ids.push(
        ...(await ctx.notifier.notify(
          partners,
          'booking_cancelled',
          {
            bookingId: b.id,
            memberId: id,
            firstName: leaver?.firstName ?? '',
            date: b.date,
            startTime: b.startTime,
          },
          { session },
        )),
      );
    }
  }
  return ids;
}

/**
 * Silent separation of two members (a block): cancels pending invites, ends the match, cancels
 * future sessions and deletes each one's notifications about the other (buddy and comment).
 * Nobody is notified.
 */
export async function severPair(
  a: string | Types.ObjectId,
  b: string | Types.ObjectId,
  session: ClientSession,
  now: Date,
): Promise<void> {
  const [x, y] = [String(a), String(b)];
  const pair = [
    { fromId: x, toId: y },
    { fromId: y, toId: x },
  ];
  await BuddyInvite.updateMany(
    { status: 'pending', $or: pair },
    { $set: { status: 'cancelled', cancelReason: 'blocked', respondedAt: now } },
    { session },
  );
  await BuddyMatch.updateMany(
    {
      status: 'active',
      $or: [
        { aId: x, bId: y },
        { aId: y, bId: x },
      ],
    },
    { $set: { status: 'ended', endedReason: 'blocked', endedAt: now } },
    { session },
  );
  await cancelFutureBookings({ memberIds: { $all: [x, y] } }, x, 'blocked', now, session);
  for (const [owner, other] of [
    [x, y],
    [y, x],
  ] as const) {
    await Notification.deleteMany(
      { userId: owner, type: { $in: PAIR_NOTIFICATION_TYPES }, 'payload.memberId': other },
      { session },
    );
  }
}
