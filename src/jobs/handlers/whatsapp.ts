import type { Logger } from 'pino';
import type { ShiftChangedPayload } from '../../contract';
import { buildWhatsAppTemplate } from '../../domain/notifications';
import { normaliseIndianMobile } from '../../domain/leads/phone';
import { runSystem } from '../../lib/gym-context';
import { Notification } from '../../models/notification';
import { User } from '../../models/user';
import type { WhatsAppSender } from '../../services/whatsapp/client';
import { markWhatsAppSkipped, settleWhatsApp, syncReminder } from '../../services/whatsapp/status';

/** Older than this is not sent, so a worker outage does not end in a burst of old messages. */
const STALE_MS = 24 * 60 * 60 * 1000;

export interface WhatsAppJobContext {
  /** Null when WhatsApp is off. */
  sender: WhatsAppSender | null;
  /** `all`, or the only numbers that may be messaged. */
  sendTo: 'all' | string[];
  now: Date;
  logger: Pick<Logger, 'warn'>;
  /** True on the last BullMQ attempt: a retryable failure is then recorded as failed, not thrown. */
  finalAttempt?: boolean;
}

/**
 * Sends one notification on WhatsApp, at most once: only the run that moves it from `pending` to
 * `sending` calls Meta, and an unclear result is `failed`, never resent.
 */
export function handleWhatsAppJob(
  data: { notificationId: string },
  ctx: WhatsAppJobContext,
): Promise<void> {
  return runSystem(() => run(data.notificationId, ctx));
}

async function run(id: string, ctx: WhatsAppJobContext): Promise<void> {
  const n = await Notification.findById(id);
  if (!n?.whatsapp) return;
  const fail = async (error: string) => {
    await settleWhatsApp(id, [n.whatsapp!.status], { status: 'failed', lastError: error });
    ctx.logger.warn({ notificationId: id, lastError: error }, 'WhatsApp failed');
    await syncReminder(id);
  };
  if (n.whatsapp.status !== 'pending') {
    // Still `sending`: an earlier run died mid-call, so the message may or may not have gone.
    if (n.whatsapp.status === 'sending') return fail('interrupted');
    return syncReminder(id); // repairs a crash between the two writes
  }

  const skip = (reason: string) => markWhatsAppSkipped(id, reason);
  if (!ctx.sender) return skip('off');
  if (ctx.now.getTime() - n.createdAt.getTime() > STALE_MS) return skip('stale');
  if (n.type === 'shift_changed' && (await superseded(n))) return skip('superseded');
  const user = await User.findById(n.userId, { status: 1 }).select('+phone').lean();
  if (!user) return skip('no_user');
  if (user.status !== 'active') return skip('inactive');
  const phone = user.phone ? normaliseIndianMobile(user.phone) : null;
  if (!phone) return skip('no_phone');
  if (ctx.sendTo !== 'all' && !ctx.sendTo.includes(phone)) return skip('not_allowed');

  let template;
  try {
    template = buildWhatsAppTemplate(n.type, n.payload);
  } catch {
    return fail('bad_payload');
  }
  const claimed = await Notification.findOneAndUpdate(
    { _id: n._id, 'whatsapp.status': 'pending' },
    {
      $set: { 'whatsapp.status': 'sending', 'whatsapp.at': ctx.now },
      $inc: { 'whatsapp.attempts': 1 },
    },
  );
  if (!claimed) return;

  const result = await ctx.sender(phone, template);
  if (result.kind === 'accepted') {
    const set = { status: 'sent' as const, messageId: result.messageId };
    // A duplicate run may have marked it `failed` meanwhile; the real send wins.
    const recovered =
      !(await settleWhatsApp(id, ['sending'], set)) && (await settleWhatsApp(id, ['failed'], set));
    return syncReminder(id, recovered);
  }
  const retry = result.kind === 'retry' && !ctx.finalAttempt;
  await settleWhatsApp(id, ['sending'], {
    status: retry ? 'pending' : 'failed',
    lastError: result.error,
  });
  if (retry) throw new Error(result.error); // BullMQ retries with backoff
  ctx.logger.warn({ notificationId: id, lastError: result.error }, 'WhatsApp failed');
  await syncReminder(id);
}

/**
 * A newer change for the same trainer and date makes this one out of date. A shift-type change means
 * "from this date on", so it is compared only with its own kind and shift code, never with a day edit.
 */
async function superseded(n: InstanceType<typeof Notification>): Promise<boolean> {
  const p = n.payload as Partial<ShiftChangedPayload>;
  const newer = await Notification.exists({
    userId: n.userId,
    type: 'shift_changed',
    whatsapp: { $ne: null },
    'payload.date': p.date,
    ...(p.cause === 'shift_type'
      ? { 'payload.cause': 'shift_type', 'payload.shiftCode': p.shiftCode }
      : { 'payload.cause': { $ne: 'shift_type' } }),
    // Ids from two processes are not ordered within a second, so the creation time comes first.
    $or: [{ createdAt: { $gt: n.createdAt } }, { createdAt: n.createdAt, _id: { $gt: n._id } }],
  });
  return newer !== null;
}
