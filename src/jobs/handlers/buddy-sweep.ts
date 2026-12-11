import { dueReminders } from '../../domain/buddy';
import { Booking } from '../../models/booking';
import { BuddyInvite } from '../../models/buddy-invite';
import { User } from '../../models/user';
import type { Notifier } from '../../services/notifier';

export interface BuddySweepResult {
  remindersSent: number;
  remindersSkipped: number;
  invitesExpired: number;
}

/**
 * Sends due booking reminders and expires old invites. Idempotent: a reminder is claimed by an atomic
 * pending to sent flip, so a rerun or a concurrent sweep sends nothing twice.
 * A reminder whose session has started is skipped; suspended members are not notified.
 */
export async function runBuddySweep(
  now: Date,
  deps: { notifier: Notifier },
): Promise<BuddySweepResult> {
  const result: BuddySweepResult = { remindersSent: 0, remindersSkipped: 0, invitesExpired: 0 };

  const bookings = await Booking.find({
    status: 'booked',
    reminders: { $elemMatch: { status: 'pending', sendAt: { $lte: now } } },
  });
  for (const b of bookings) {
    const due = dueReminders(
      {
        startsAt: b.startsAt,
        reminders: b.reminders.map((r) => ({ kind: r.kind, sendAt: r.sendAt, status: r.status })),
      },
      now,
    );
    for (const kind of due.skip) {
      const res = await Booking.updateOne(
        { _id: b._id, reminders: { $elemMatch: { kind, status: 'pending' } } },
        { $set: { 'reminders.$.status': 'skipped' } },
      );
      result.remindersSkipped += res.modifiedCount;
    }
    for (const kind of due.send) {
      // Claim first: only the sweep that flips pending to sent notifies. A crash between the claim and
      // the inserts loses one reminder (at most once), which is better than a duplicate buzz.
      const claim = await Booking.updateOne(
        {
          _id: b._id,
          status: 'booked',
          reminders: { $elemMatch: { kind, status: 'pending' } },
        },
        { $set: { 'reminders.$.status': 'sent', 'reminders.$.sentAt': now } },
      );
      if (claim.modifiedCount !== 1) continue;
      const users = await User.find(
        { _id: { $in: b.memberIds } },
        { firstName: 1, status: 1 },
      ).lean();
      const ids: string[] = [];
      for (const u of users) {
        if (u.status !== 'active') continue;
        const partner = users.find((p) => String(p._id) !== String(u._id));
        ids.push(
          ...(await deps.notifier.notify([String(u._id)], 'booking_reminder', {
            bookingId: b.id,
            memberId: partner ? String(partner._id) : '',
            firstName: partner?.firstName ?? '',
            date: b.date,
            startTime: b.startTime,
            kind,
          })),
        );
      }
      result.remindersSent += 1;
      await deps.notifier.dispatch(ids);
    }
  }

  const expired = await BuddyInvite.updateMany(
    { status: 'pending', expiresAt: { $lte: now } },
    { $set: { status: 'expired' } },
  );
  result.invitesExpired = expired.modifiedCount;
  return result;
}
