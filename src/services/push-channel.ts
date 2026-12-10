import { sendNotification } from 'web-push';
import type { Env } from '../config/env';
import { renderPushText, type NotificationChannel, type SendResult } from '../domain/notifications';
import { PushSubscription } from '../models/push-subscription';

export type PushSender = (
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
) => Promise<unknown>;

type VapidEnv = Pick<
  Env,
  'pushEnabled' | 'VAPID_PUBLIC_KEY' | 'VAPID_PRIVATE_KEY' | 'VAPID_SUBJECT'
>;

export function createPushChannel(env: VapidEnv, sender?: PushSender): NotificationChannel {
  const send: PushSender =
    sender ??
    ((sub, payload) =>
      sendNotification(sub, payload, {
        TTL: 3600,
        vapidDetails: {
          subject: env.VAPID_SUBJECT!,
          publicKey: env.VAPID_PUBLIC_KEY!,
          privateKey: env.VAPID_PRIVATE_KEY!,
        },
      }));

  return {
    name: 'push',
    enabled: () => env.pushEnabled,
    async send(n): Promise<SendResult> {
      const subs = await PushSubscription.find({ userId: n.userId });
      if (subs.length === 0) return { status: 'skipped' };
      const payload = JSON.stringify(renderPushText(n.type, n.payload));
      let sent = 0;
      let retryableError: string | undefined;
      for (const sub of subs) {
        try {
          await send({ endpoint: sub.endpoint, keys: sub.keys! as never }, payload);
          sent++;
          await PushSubscription.updateOne({ _id: sub._id }, { lastSuccessAt: new Date() });
        } catch (err) {
          const code = (err as { statusCode?: number }).statusCode;
          if (code === 404 || code === 410) {
            await PushSubscription.deleteOne({ _id: sub._id }); // the browser dropped it
          } else {
            retryableError = `${code ?? 'error'}: ${(err as Error).message}`;
          }
        }
      }
      if (sent > 0) return { status: 'sent' };
      if (retryableError) return { status: 'failed', retryable: true, error: retryableError };
      return { status: 'skipped' }; // every subscription was gone
    },
  };
}
