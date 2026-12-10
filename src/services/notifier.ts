import type { ClientSession } from 'mongoose';
import type { Logger } from 'pino';
import type { NotificationEventType } from '../domain/notifications';
import type { JobQueue } from '../jobs/queue';
import { Notification } from '../models/notification';

export class Notifier {
  constructor(
    private readonly queue: JobQueue,
    private readonly logger?: Pick<Logger, 'error'>,
  ) {}

  /** Inserts the notifications inside the caller's transaction; returns their ids to dispatch after commit. */
  async notify(
    userIds: string[],
    type: NotificationEventType,
    payload: object,
    opts: { session?: ClientSession } = {},
  ): Promise<string[]> {
    const unique = [...new Set(userIds)];
    if (unique.length === 0) return [];
    const docs = await Notification.insertMany(
      unique.map((userId) => ({ userId, type, payload })),
      opts.session ? { session: opts.session } : {},
    );
    return docs.map((d) => d.id as string);
  }

  /** After commit: queue the push jobs. A queue failure never fails the request; the in-app item stays. */
  async dispatch(ids: string[]): Promise<void> {
    for (const id of ids) {
      try {
        await this.queue.enqueuePush(id);
      } catch (err) {
        this.logger?.error({ err, notificationId: id }, 'could not enqueue push');
      }
    }
  }
}
