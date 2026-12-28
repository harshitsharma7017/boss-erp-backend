import express, { Router, type ErrorRequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import type { AppContext } from '../context';
import { HttpError } from '../lib/http-error';
import { inPublicGym } from '../lib/gyms';
import { leadSuppressionKey } from '../lib/lead-suppression';
import { adapterFor } from '../services/calls/adapters';
import { ingestCall } from '../services/calls/ingest';
import { loadCallSettings } from '../services/calls/settings';

/**
 * Signed webhooks from the call provider, at /api/hooks/calls/:provider. No CORS, cookies or CSRF
 * (mounted before them); the raw body is kept for the signature. Off (404) unless a provider and
 * its secret are configured and the path names that provider. The server never places or answers calls.
 */
export function callHooksRouter({ env, clock }: AppContext): Router {
  const router = Router();
  const suppressionKey = leadSuppressionKey(env.SCAN_QR_SECRET);

  router.use(
    rateLimit({
      windowMs: 60_000,
      limit: 120,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
      handler: (_req, _res, next) => next(new HttpError(429, 'Too many requests', 'rate_limited')),
    }),
    express.raw({ type: 'application/json', limit: '256kb' }),
  );

  router.post('/:provider', inPublicGym(), async (req, res) => {
    const adapter = adapterFor(env);
    if (!adapter || req.params.provider !== env.calls.provider) throw HttpError.notFound();
    const raw: unknown = req.body;
    if (
      !Buffer.isBuffer(raw) ||
      !adapter.verify(req.headers, raw, env.CALLS_WEBHOOK_SECRET!, clock())
    ) {
      throw new HttpError(401, 'Invalid signature', 'bad_signature');
    }
    let event;
    try {
      event = adapter.parse(raw);
    } catch {
      throw new HttpError(400, 'Invalid event', 'invalid_event');
    }
    if (!(await loadCallSettings()).enabled) {
      res.status(202).json({ accepted: false });
      return;
    }
    const result = await ingestCall(adapter.name, event, clock(), suppressionKey);
    if (result.duplicate) {
      res.status(200).json({ accepted: true, duplicate: true });
      return;
    }
    res.status(202).json({ accepted: true });
  });

  // The global handler has no case for an oversized body (it would answer 500).
  const tooLarge: ErrorRequestHandler = (err, _req, res, next) => {
    if ((err as { type?: string } | null)?.type === 'entity.too.large') {
      res.status(413).json({ error: { code: 'payload_too_large', message: 'Request too large' } });
      return;
    }
    next(err);
  };
  router.use(tooLarge);
  return router;
}
