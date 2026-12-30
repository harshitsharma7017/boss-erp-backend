import type { ClientSession } from 'mongoose';
import type { Logger } from 'pino';
import { isWhatsAppType, type NotificationEventType } from '../domain/notifications';
import type { JobQueue } from '../jobs/queue';
import { Notification } from '../models/notification';
import { settleWhatsApp, syncReminder } from './whatsapp/status';

/** A roster edit is often corrected at once: waiting lets the job send only the newest. */
const SHIFT_CHANGE_DELAY_MS = 120_000;

export class Notifier {
  readonly whatsappEnabled: boolean;

  constructor(
    private readonly queue: JobQueue,
    private readonly logger?: Pick<Logger, 'error'>,
    opts: { whatsapp?: boolean } = {},
  ) {
    this.whatsappEnabled = opts.whatsapp ?? false;
  }

  /** Inserts the notifications inside the caller's transaction; returns their ids to dispatch after commit. */
  async notify(
    userIds: string[],
    type: NotificationEventType,
    payload: object,
    opts: { session?: ClientSession } = {},
  ): Promise<string[]> {
    const unique = [...new Set(userIds)];
    if (unique.length === 0) return [];
    const whatsapp =
      this.whatsappEnabled && isWhatsAppType(type)
        ? { whatsapp: { status: 'pending', at: new Date() } }
        : {};
    const docs = await Notification.insertMany(
      unique.map((userId) => ({ userId, type, payload, ...whatsapp })),
      opts.session ? { session: opts.session } : {},
    );
    return docs.map((d) => d.id as string);
  }

  /** After commit: queue the push and WhatsApp jobs. A queue failure never fails the request; the in-app item stays. */
  async dispatch(ids: string[]): Promise<void> {
    for (const id of ids) {
      try {
        await this.queue.enqueuePush(id);
      } catch (err) {
        this.logger?.error({ err, notificationId: id }, 'could not enqueue push');
      }
    }
    if (this.whatsappEnabled && ids.length > 0) await this.dispatchWhatsApp(ids);
  }

  private async dispatchWhatsApp(ids: string[]): Promise<void> {
    try {
      const pending = await Notification.find(
        { _id: { $in: ids }, 'whatsapp.status': 'pending' },
        { type: 1 },
      ).lean();
      for (const n of pending) {
        const id = String(n._id);
        try {
          await this.queue.enqueueWhatsApp(
            id,
            n.type === 'shift_changed' ? SHIFT_CHANGE_DELAY_MS : 0,
          );
        } catch (err) {
          this.logger?.error({ err, notificationId: id }, 'could not enqueue WhatsApp');
          await settleWhatsApp(id, ['pending'], { status: 'failed', lastError: 'not_queued' });
          await syncReminder(id);
        }
      }
    } catch (err) {
      this.logger?.error({ err }, 'could not queue WhatsApp messages');
    }
  }
}
