import { sendNotification } from 'web-push';
import type { Env } from '../config/env';
import { renderPushText, type NotificationChannel, type SendResult } from '../domain/notifications';
import { DeviceToken } from '../models/device-token';
import { PushSubscription } from '../models/push-subscription';
import { nativeSendersFor, type NativeSenders } from './native-push';

export type PushSender = (
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
) => Promise<unknown>;

type VapidEnv = Pick<
  Env,
  'pushEnabled' | 'VAPID_PUBLIC_KEY' | 'VAPID_PRIVATE_KEY' | 'VAPID_SUBJECT'
> &
  Partial<Pick<Env, 'fcm' | 'apns'>>;

/**
 * Push to every browser subscription (web push) and every native app token (FCM, APNs) the user has.
 * Each transport is on only when its keys are set. A subscription or token the provider says is gone
 * is deleted; any other failure makes the job retry when nothing was delivered.
 */
export function createPushChannel(
  env: VapidEnv,
  sender?: PushSender,
  nativeSenders: NativeSenders = nativeSendersFor({ fcm: env.fcm ?? null, apns: env.apns ?? null }),
): NotificationChannel {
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
    enabled: () => env.pushEnabled || Object.keys(nativeSenders).length > 0,
    async send(n): Promise<SendResult> {
      const subs = env.pushEnabled ? await PushSubscription.find({ userId: n.userId }) : [];
      const platforms = Object.keys(nativeSenders) as ('android' | 'ios')[];
      const devices =
        platforms.length > 0
          ? await DeviceToken.find({ userId: n.userId, platform: { $in: platforms } })
          : [];
      if (subs.length === 0 && devices.length === 0) return { status: 'skipped' };
      const text = renderPushText(n.type, n.payload);
      const payload = JSON.stringify(text);
      let sent = 0;
      let retryableError: string | undefined;
      for (const device of devices) {
        try {
          const result = await nativeSenders[device.platform as 'android' | 'ios']!(
            device.token,
            text,
          );
          if (result === 'gone') {
            await DeviceToken.deleteOne({ _id: device._id }); // uninstalled or the token was rotated
          } else {
            sent++;
            await DeviceToken.updateOne({ _id: device._id }, { lastSuccessAt: new Date() });
          }
        } catch (err) {
          retryableError = (err as Error).message;
        }
      }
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
