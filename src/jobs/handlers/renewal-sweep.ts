import type { Logger } from 'pino';
import type { RenewalReminderPayload, RenewalStage } from '../../contract';
import {
  REMINDER_LOOKBACK_DAYS,
  inReminderHours,
  reminderPlan,
} from '../../domain/finance/reminders';
import { RENEWAL_DUE_DAYS } from '../../contract';
import { addDays, todayIst } from '../../domain/roster-rules/week';
import { Membership, type MembershipRow } from '../../models/membership';
import { RenewalReminder } from '../../models/renewal-reminder';
import { User } from '../../models/user';
import { isDuplicate } from '../../services/finance/errors';
import { unrenewedLatest } from '../../services/finance/renewals';
import type { MessageChannel } from '../../services/messaging/channel';
import type { Notifier } from '../../services/notifier';

export interface RenewalSweepResult {
  /** Reminders created (an in-app notification each). */
  sent: number;
  /** Stages recorded as skipped: a late sweep, or a member who is suspended. */
  skipped: number;
  /** Memberships that failed; the sweep carries on with the next one. */
  failed: number;
  /** True when the sweep ran outside 09:00 to 20:59 IST and did nothing. */
  outsideHours: boolean;
}

export interface RenewalSweepDeps {
  notifier: Notifier;
  /** Outside message channel (WhatsApp or SMS). Disabled today: reminders then record `not_configured`. */
  channel: MessageChannel;
  logger?: Pick<Logger, 'error'>;
}

/**
 * Sends the in-app (and push) renewal reminders: 7 days before the end date, 3 days before, on it and
 * the day after, once per stage, between 09:00 and 20:59 IST. Only the most advanced due stage is sent,
 * so a sweep that runs late never sends two at once. It follows the claim-before-notify pattern of the
 * buddy sweep: a (membership, stage) row is inserted first and only the sweep that inserts it notifies,
 * so a rerun or a concurrent sweep sends nothing twice. A crash between the claim and the notification
 * loses that one reminder (the row stays `claimed`) rather than sending a duplicate.
 * Renewed, voided and suspended members get nothing. `opts.anyHour` is for the one-off script and QA.
 */
export async function runRenewalSweep(
  now: Date,
  deps: RenewalSweepDeps,
  opts: { anyHour?: boolean } = {},
): Promise<RenewalSweepResult> {
  const result: RenewalSweepResult = { sent: 0, skipped: 0, failed: 0, outsideHours: false };
  if (!opts.anyHour && !inReminderHours(now)) {
    result.outsideHours = true;
    return result;
  }
  const today = todayIst(now);
  const memberships = await unrenewedLatest({
    from: addDays(today, -REMINDER_LOOKBACK_DAYS),
    to: addDays(today, RENEWAL_DUE_DAYS),
  });
  if (!memberships.length) return result;

  const handled = await RenewalReminder.find(
    { membershipId: { $in: memberships.map((m) => m._id) } },
    { membershipId: 1, stage: 1 },
  ).lean();
  const doneOf = new Map<string, RenewalStage[]>();
  for (const r of handled) {
    doneOf.set(String(r.membershipId), [...(doneOf.get(String(r.membershipId)) ?? []), r.stage]);
  }
  const users = await User.find(
    { _id: { $in: memberships.map((m) => m.memberId) } },
    { status: 1 },
  ).lean();
  const active = new Map(users.map((u) => [String(u._id), u.status === 'active']));

  for (const m of memberships) {
    try {
      await sweepMembership(m, today, now, doneOf.get(String(m._id)) ?? [], active, deps, result);
    } catch (err) {
      result.failed += 1;
      deps.logger?.error({ err, membershipId: String(m._id) }, 'renewal reminder failed');
    }
  }
  return result;
}

async function sweepMembership(
  m: MembershipRow,
  today: string,
  now: Date,
  done: RenewalStage[],
  active: Map<string, boolean>,
  deps: RenewalSweepDeps,
  result: RenewalSweepResult,
) {
  const plan = reminderPlan(m.endDate, today, done);
  if (!plan.send && !plan.skip.length) return;
  // The membership may have been voided or renewed since the list was read.
  const live = await Membership.exists({ _id: m._id, voidedAt: null });
  const renewed = await Membership.exists({ previousMembershipId: m._id, voidedAt: null });
  if (!live || renewed) return;

  const base = { membershipId: m._id, memberId: m.memberId, at: now };
  const record = async (stage: RenewalStage, status: 'claimed' | 'skipped'): Promise<boolean> => {
    try {
      await RenewalReminder.create({ ...base, stage, status });
      return true;
    } catch (e) {
      if (isDuplicate(e)) return false; // another sweep claimed this stage
      throw e;
    }
  };
  for (const stage of plan.skip) if (await record(stage, 'skipped')) result.skipped += 1;
  if (!plan.send) return;
  const stage = plan.send;

  if (!active.get(String(m.memberId))) {
    if (await record(stage, 'skipped')) result.skipped += 1;
    return;
  }
  if (!(await record(stage, 'claimed'))) return;

  const payload: RenewalReminderPayload = {
    membershipId: String(m._id),
    stage,
    endDate: m.endDate,
    planName: m.plan.name,
  };
  const ids = await deps.notifier.notify([String(m.memberId)], 'renewal_reminder', payload);
  const message = await sendMessage(deps.channel, {
    id: ids[0] ?? '',
    userId: String(m.memberId),
    payload,
  });
  await RenewalReminder.updateOne(
    { membershipId: m._id, stage },
    { $set: { status: 'sent', notificationId: ids[0] ?? null, message } },
  );
  result.sent += 1;
  await deps.notifier.dispatch(ids);
}

/**
 * The outside message. `sent` only when a channel confirmed it; a disabled channel, or one that
 * skipped, is `not_configured`; an error is `failed`. Nothing is ever recorded as messaged otherwise.
 */
async function sendMessage(
  channel: MessageChannel,
  n: { id: string; userId: string; payload: RenewalReminderPayload },
): Promise<'not_configured' | 'sent' | 'failed'> {
  if (!channel.enabled()) return 'not_configured';
  try {
    const r = await channel.send({ ...n, type: 'renewal_reminder' });
    return r.status === 'sent' ? 'sent' : r.status === 'failed' ? 'failed' : 'not_configured';
  } catch {
    return 'failed';
  }
}
