import type { Logger } from 'pino';
import type { NotificationChannel } from '../../domain/notifications';
import { Notification } from '../../models/notification';

export interface PushJobContext {
  channels: NotificationChannel[];
  logger: Pick<Logger, 'warn' | 'info'>;
  /** True on the last BullMQ attempt: a retryable failure is then recorded as failed, not thrown. */
  finalAttempt?: boolean;
}

/** Marks a push skipped (used when there is no queue). */
export async function markPushSkipped(notificationId: string): Promise<void> {
  await Notification.updateOne(
    { _id: notificationId, 'push.status': 'pending' },
    { $set: { 'push.status': 'skipped' } },
  );
}

export async function handlePushJob(
  data: { notificationId: string },
  ctx: PushJobContext,
): Promise<void> {
  const n = await Notification.findById(data.notificationId);
  if (!n || n.push!.status === 'sent') return; // gone, or a retry after success
  const channel = ctx.channels.find((c) => c.name === 'push' && c.enabled());
  if (!channel) {
    await markPushSkipped(data.notificationId);
    return;
  }
  const result = await channel.send({
    id: n.id,
    userId: n.userId.toString(),
    type: n.type,
    payload: n.payload,
  });
  if (result.status === 'sent') {
    await Notification.updateOne(
      { _id: n._id },
      { $set: { 'push.status': 'sent', sentAt: new Date() }, $inc: { 'push.attempts': 1 } },
    );
    return;
  }
  if (result.status === 'skipped') {
    await Notification.updateOne({ _id: n._id }, { $set: { 'push.status': 'skipped' } });
    return;
  }
  const giveUp = !result.retryable || ctx.finalAttempt;
  await Notification.updateOne(
    { _id: n._id },
    {
      $set: {
        'push.status': giveUp ? 'failed' : 'pending',
        'push.lastError': result.error ?? null,
      },
      $inc: { 'push.attempts': 1 },
    },
  );
  if (!giveUp) throw new Error(result.error ?? 'push failed'); // BullMQ retries with backoff
  ctx.logger.warn({ notificationId: n.id, error: result.error }, 'push failed');
}
