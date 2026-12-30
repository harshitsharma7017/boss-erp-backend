import { isValidObjectId } from 'mongoose';
import type { RenewalReminderPayload, ReminderMessageState } from '../../contract';
import { runSystem } from '../../lib/gym-context';
import { Notification, type WhatsAppStatus } from '../../models/notification';
import { RenewalReminder } from '../../models/renewal-reminder';
import type { StatusEvent } from './webhook';

// Queries run inside `runSystem(async () => await ...)`: Mongoose queries are lazy, and awaiting one
// outside the scope throws `unscoped_query`.

/** Moves `whatsapp.status` only if it is still one of `from`; returns whether it moved. */
export function settleWhatsApp(
  id: string,
  from: WhatsAppStatus[],
  set: { status: WhatsAppStatus; lastError?: string | null; messageId?: string },
): Promise<boolean> {
  return runSystem(async () => {
    const r = await Notification.updateOne(
      {
        _id: id,
        'whatsapp.status': { $in: from },
        // A message id is written once.
        ...(set.messageId ? { 'whatsapp.messageId': { $exists: false } } : {}),
      },
      {
        $set: {
          'whatsapp.status': set.status,
          'whatsapp.lastError': set.lastError ?? null,
          'whatsapp.at': new Date(),
          ...(set.messageId ? { 'whatsapp.messageId': set.messageId } : {}),
        },
      },
    );
    return r.matchedCount > 0;
  });
}

const MESSAGE_STATE: Partial<Record<WhatsAppStatus, ReminderMessageState>> = {
  sent: 'sent',
  delivered: 'sent',
  read: 'sent',
  failed: 'failed',
  skipped: 'not_configured',
};

/**
 * Copies a renewal reminder's WhatsApp state to its `renewal_reminders` row. Conditional, so a late
 * job write cannot undo a failed webhook. `recovered`: the send was accepted after another run had
 * marked it `failed` (`interrupted`), so `failed` may go back to `sent`.
 */
export function syncReminder(id: string, recovered = false): Promise<void> {
  return runSystem(async () => {
    const n = await Notification.findById(id, { type: 1, payload: 1, whatsapp: 1 }).lean();
    if (n?.type !== 'renewal_reminder' || !n.whatsapp) return;
    const message = MESSAGE_STATE[n.whatsapp.status];
    const p = n.payload as Partial<RenewalReminderPayload> | null;
    if (!message || !isValidObjectId(p?.membershipId)) return;
    const from: ReminderMessageState[] =
      message === 'failed' ? ['queued', 'sent'] : recovered ? ['queued', 'failed'] : ['queued'];
    await RenewalReminder.updateOne(
      {
        membershipId: p!.membershipId,
        stage: p!.stage,
        notificationId: n._id,
        message: { $in: from },
      },
      { $set: { message } },
    );
  });
}

export async function markWhatsAppSkipped(id: string, reason?: string): Promise<void> {
  if (await settleWhatsApp(id, ['pending'], { status: 'skipped', lastError: reason ?? null })) {
    await syncReminder(id);
  }
}

/** A webhook status only moves a message forward. */
const FORWARD_FROM: Record<Exclude<StatusEvent['status'], 'sent'>, WhatsAppStatus[]> = {
  delivered: ['sent'],
  read: ['sent', 'delivered'],
  failed: ['sent'],
};

/** Applies delivery webhooks; returns the message ids that no notification has (yet). */
export async function applyStatusEvents(events: StatusEvent[]): Promise<string[]> {
  const unknown: string[] = [];
  for (const e of events) {
    const found = await runSystem(
      async () => await Notification.exists({ 'whatsapp.messageId': e.id }),
    );
    if (!found) {
      unknown.push(e.id);
      continue;
    }
    const id = String(found._id);
    if (e.status !== 'sent') {
      await settleWhatsApp(id, FORWARD_FROM[e.status], { status: e.status, lastError: e.error });
    }
    await syncReminder(id); // also repairs a row left behind by an earlier failure
  }
  return unknown;
}
