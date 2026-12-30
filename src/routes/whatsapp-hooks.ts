import { timingSafeEqual } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import express, { Router, type ErrorRequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import type { AppContext } from '../context';
import { HttpError } from '../lib/http-error';
import { applyStatusEvents } from '../services/whatsapp/status';
import { parseStatusEvents, verifySignature } from '../services/whatsapp/webhook';

const sameText = (a: unknown, b: string) =>
  typeof a === 'string' &&
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Meta's WhatsApp delivery webhook, at /api/hooks/whatsapp. No CORS, cookies or CSRF (mounted before
 * them); the raw body is kept for the signature. Off (404) unless WhatsApp is configured.
 */
export function whatsappHooksRouter(
  { env }: AppContext,
  opts: { retryUnknownMs?: number } = {},
): Router {
  const router = Router();

  router.use(
    rateLimit({
      windowMs: 60_000,
      limit: 1200,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
      handler: (_req, _res, next) => next(new HttpError(429, 'Too many requests', 'rate_limited')),
    }),
    express.raw({ type: 'application/json', limit: '3mb' }), // Meta batches events
  );

  // The handshake Meta does once, when the webhook URL is saved.
  router.get('/', (req, res) => {
    if (!env.whatsapp) throw HttpError.notFound();
    const challenge = req.query['hub.challenge'];
    if (
      req.query['hub.mode'] !== 'subscribe' ||
      !sameText(req.query['hub.verify_token'], env.whatsapp.verifyToken) ||
      typeof challenge !== 'string'
    ) {
      throw new HttpError(403, 'Forbidden', 'forbidden');
    }
    res.type('text/plain').send(challenge);
  });

  router.post('/', async (req, res) => {
    if (!env.whatsapp) throw HttpError.notFound();
    const raw: unknown = req.body;
    if (
      !Buffer.isBuffer(raw) ||
      !verifySignature(env.whatsapp.appSecret, raw, req.headers['x-hub-signature-256'])
    ) {
      throw new HttpError(401, 'Invalid signature', 'bad_signature');
    }
    // A database error answers 500, so Meta redelivers; the updates are idempotent.
    const events = parseStatusEvents(raw, env.whatsapp.phoneNumberId);
    const unknown = await applyStatusEvents(events);
    if (unknown.length > 0) {
      // A status can arrive before the job has saved the message id: look once more.
      await sleep(opts.retryUnknownMs ?? 1000);
      await applyStatusEvents(events.filter((e) => unknown.includes(e.id)));
    }
    res.sendStatus(200);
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
