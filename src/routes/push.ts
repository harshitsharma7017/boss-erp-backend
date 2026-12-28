import { Router } from 'express';
import {
  pushSubscribeRequestSchema,
  pushUnsubscribeRequestSchema,
  registerDeviceRequestSchema,
  unregisterDeviceRequestSchema,
} from '../contract';
import type { Env } from '../config/env';
import { requireAuth } from '../middleware/auth';
import { DeviceToken } from '../models/device-token';
import { PushSubscription } from '../models/push-subscription';

export function pushRouter(env: Env): Router {
  const router = Router();
  router.use(requireAuth(env));

  router.get('/vapid-public-key', (_req, res) => {
    res.json({
      enabled: env.pushEnabled,
      publicKey: env.pushEnabled ? (env.VAPID_PUBLIC_KEY ?? null) : null,
      native: { android: env.fcm !== null, ios: env.apns !== null },
    });
  });

  // Upsert by endpoint: a device that signs in as someone else is reassigned to them.
  router.post('/subscribe', async (req, res) => {
    const input = pushSubscribeRequestSchema.parse(req.body);
    await PushSubscription.findOneAndUpdate(
      { endpoint: input.endpoint },
      {
        $set: {
          userId: req.user!.id,
          keys: input.keys,
          userAgent: req.get('user-agent')?.slice(0, 300) ?? null,
        },
      },
      { upsert: true },
    );
    res.json({ ok: true });
  });

  router.delete('/subscribe', async (req, res) => {
    const input = pushUnsubscribeRequestSchema.parse(req.body);
    await PushSubscription.deleteOne({ endpoint: input.endpoint, userId: req.user!.id });
    res.json({ ok: true });
  });

  // Native apps: upsert by token, so a phone that signs in as someone else moves to them.
  router.put('/devices', async (req, res) => {
    const input = registerDeviceRequestSchema.parse(req.body);
    await DeviceToken.findOneAndUpdate(
      { token: input.token },
      { $set: { userId: req.user!.id, platform: input.platform } },
      { upsert: true },
    );
    res.json({ ok: true });
  });

  // Called by the app before it signs out; only the owner's own token is removed.
  router.delete('/devices', async (req, res) => {
    const input = unregisterDeviceRequestSchema.parse(req.body);
    await DeviceToken.deleteOne({ token: input.token, userId: req.user!.id });
    res.json({ ok: true });
  });

  return router;
}
