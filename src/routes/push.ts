import { Router } from 'express';
import { pushSubscribeRequestSchema, pushUnsubscribeRequestSchema } from '../contract';
import type { Env } from '../config/env';
import { requireAuth } from '../middleware/auth';
import { PushSubscription } from '../models/push-subscription';

export function pushRouter(env: Env): Router {
  const router = Router();
  router.use(requireAuth(env));

  router.get('/vapid-public-key', (_req, res) => {
    res.json({
      enabled: env.pushEnabled,
      publicKey: env.pushEnabled ? (env.VAPID_PUBLIC_KEY ?? null) : null,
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

  return router;
}
