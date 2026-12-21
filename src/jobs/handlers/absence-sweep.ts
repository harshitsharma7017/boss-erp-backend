import type { Logger } from 'pino';
import type { AbsenceClientPayload, AbsenceMemberPayload } from '../../contract';
import { alertDecision } from '../../domain/absences/rules';
import { inReminderHours } from '../../domain/finance/reminders';
import { todayIst } from '../../domain/roster-rules/week';
import { Absence } from '../../models/absence';
import { User } from '../../models/user';
import { awayMembers, type AwayMember } from '../../services/absences';
import type { Notifier } from '../../services/notifier';

export interface AbsenceSweepResult {
  /** Absences alerted (the member, and their trainer when there is an active one). */
  sent: number;
  /** Absences recorded as skipped: first seen more than 7 days into the absence. */
  skipped: number;
  /** Members that failed; the sweep carries on with the next one. */
  failed: number;
  /** True when the sweep ran outside 09:00 to 20:59 IST and did nothing. */
  outsideHours: boolean;
}

export interface AbsenceSweepDeps {
  notifier: Notifier;
  logger?: Pick<Logger, 'error'>;
}

const isDuplicate = (e: unknown) => (e as { code?: number }).code === 11000;

/**
 * Tells a member who has missed 3 or more whole IST days (and their trainer) once per absence, in the
 * app and by push, between 09:00 and 20:59 IST. It follows the claim-before-notify pattern of the
 * renewal sweep: the (member, anchorDate) row is claimed first and only the sweep that claims it
 * notifies, so a rerun or a concurrent sweep sends nothing twice. A crash after the claim loses that
 * one alert (the row stays `claimed`) rather than sending a duplicate. An absence first seen after
 * 7 days is recorded as skipped. Nothing is sent by WhatsApp or SMS: the messaging seam is not used.
 * `opts.anyHour` is for the one-off script and QA.
 */
export async function runAbsenceSweep(
  now: Date,
  deps: AbsenceSweepDeps,
  opts: { anyHour?: boolean } = {},
): Promise<AbsenceSweepResult> {
  const result: AbsenceSweepResult = { sent: 0, skipped: 0, failed: 0, outsideHours: false };
  if (!opts.anyHour && !inReminderHours(now)) {
    result.outsideHours = true;
    return result;
  }
  for (const away of await awayMembers(todayIst(now))) {
    try {
      await sweepMember(away, now, deps, result);
    } catch (err) {
      result.failed += 1;
      deps.logger?.error(
        {
          memberId: away.memberId,
          err: err instanceof Error ? err.message : 'absence alert failed',
        },
        'absence alert failed',
      );
    }
  }
  return result;
}

async function sweepMember(
  away: AwayMember,
  now: Date,
  deps: AbsenceSweepDeps,
  result: AbsenceSweepResult,
) {
  try {
    // A row made earlier by "Mark contacted" has alertStatus null and is claimed here. A row that
    // already has a status does not match, the upsert tries to insert it and the unique key refuses.
    await Absence.findOneAndUpdate(
      { memberId: away.memberId, anchorDate: away.anchorDate, alertStatus: null },
      {
        $set: {
          alertStatus: 'claimed',
          alertAt: now,
          membershipId: away.membershipId,
          trainerId: away.trainerId,
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true },
    );
  } catch (e) {
    if (isDuplicate(e)) return; // another sweep claimed it, or it was already handled
    throw e;
  }
  const where = { memberId: away.memberId, anchorDate: away.anchorDate };

  if (alertDecision(away.daysAway) === 'skip') {
    await Absence.updateOne(where, { $set: { alertStatus: 'skipped' } });
    result.skipped += 1;
    return;
  }

  const memberPayload: AbsenceMemberPayload = {
    daysAway: away.daysAway,
    lastVisit: away.lastVisit,
  };
  const ids = await deps.notifier.notify([away.memberId], 'absence_member', memberPayload);
  const trainer = away.trainerId
    ? await User.findOne(
        { _id: away.trainerId, role: 'trainer', status: 'active' },
        { _id: 1 },
      ).lean()
    : null;
  if (trainer) {
    const clientPayload: AbsenceClientPayload = {
      ...memberPayload,
      memberId: away.memberId,
      firstName: away.firstName,
    };
    ids.push(
      ...(await deps.notifier.notify([String(trainer._id)], 'absence_client', clientPayload)),
    );
  }
  await Absence.updateOne(where, {
    $set: { alertStatus: 'sent', notificationIds: ids, daysAwayAtAlert: away.daysAway },
  });
  result.sent += 1;
  await deps.notifier.dispatch(ids);
}
