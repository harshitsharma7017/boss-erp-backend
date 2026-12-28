import cors from 'cors';
import express, { Router, type ErrorRequestHandler, type RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import {
  enquiryFormTokenSchema,
  publicEnquiryAcceptedSchema,
  publicEnquirySchema,
  PUBLIC_ENQUIRY_CONSENT_VERSION,
} from '../contract';
import type { AppContext } from '../context';
import { todayIst } from '../domain/roster-rules';
import { HttpError } from '../lib/http-error';
import { inPublicGym } from '../lib/gyms';
import { leadSuppressionKey } from '../lib/lead-suppression';
import {
  checkFormToken,
  FORM_EXPIRES_SECONDS,
  FORM_MIN_SUBMIT_SECONDS,
  makeFormToken,
  mobileLimitId,
  publicLimitKey,
} from '../lib/public-form';
import { PublicEnquiryLimit } from '../models/public-enquiry-limit';
import { createSystemInquiry } from '../services/inquiries/system-create';

/** Enquiries one mobile may send per IST day; the rest are accepted and dropped. */
export const PUBLIC_ENQUIRIES_PER_MOBILE_PER_DAY = 3;

const limited = (windowMs: number, limit: number): RequestHandler =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
    handler: (_req, _res, next) =>
      next(new HttpError(429, 'Too many requests. Try again later.', 'rate_limited')),
  });

/** True when this is the visitor's 1st to 3rd enquiry from this mobile today (IST). */
async function withinMobileLimit(secret: string, phone: string, now: Date): Promise<boolean> {
  const date = todayIst(now);
  const _id = mobileLimitId(publicLimitKey(secret), phone, date);
  const expiresAt = new Date(now.getTime() + 2 * 24 * 3600_000);
  const bump = () =>
    PublicEnquiryLimit.findOneAndUpdate(
      { _id },
      { $inc: { count: 1 }, $setOnInsert: { expiresAt } },
      { upsert: true, returnDocument: 'after' },
    ).lean();
  let row;
  try {
    row = await bump();
  } catch (e) {
    if ((e as { code?: number }).code !== 11000) throw e;
    row = await bump(); // two first enquiries raced to create the row
  }
  return (row?.count ?? 1) <= PUBLIC_ENQUIRIES_PER_MOBILE_PER_DAY;
}

/**
 * The website's enquiry form. No session, no cookies, no CSRF; mounted before the global CORS and
 * JSON parser at /api/public. Off (404 everywhere) unless PUBLIC_SITE_ORIGINS is set. Whatever
 * happens to a valid enquiry the answer is the same 202, so the form cannot be used to find out who
 * is a member, a lead or erased. The name, mobile and message are never logged.
 */
export function publicRouter({ env, clock }: AppContext): Router {
  const router = Router();
  const origins = env.publicSiteOrigins;
  const secret = env.SCAN_QR_SECRET;
  const suppressionKey = leadSuppressionKey(secret);

  router.use((_req, _res, next) => {
    if (origins.length === 0) return next(HttpError.notFound());
    next();
  });
  router.use(
    cors({
      origin: (origin, cb) => cb(null, !!origin && origins.includes(origin)),
      credentials: false,
      methods: ['GET', 'POST'],
      allowedHeaders: ['Content-Type'],
      maxAge: 600,
    }),
  );
  router.use(express.json({ limit: '4kb' }));

  router.get('/enquiries/form-token', limited(15 * 60_000, 30), (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(
      enquiryFormTokenSchema.parse({
        token: makeFormToken(secret, clock()),
        minSubmitSeconds: FORM_MIN_SUBMIT_SECONDS,
        expiresInSeconds: FORM_EXPIRES_SECONDS,
      }),
    );
  });

  const perIp15m = limited(15 * 60_000, 5);
  const perIpDay = limited(24 * 3600_000, 20);
  router.post('/enquiries', perIp15m, perIpDay, inPublicGym(), async (req, res) => {
    const origin = req.get('origin');
    if (!origin || !origins.includes(origin)) {
      throw new HttpError(403, 'Origin not allowed', 'origin_not_allowed');
    }
    const body = publicEnquirySchema.parse(req.body);
    const now = clock();
    const accepted = () =>
      res.status(202).json(publicEnquiryAcceptedSchema.parse({ status: 'received' }));

    if (body.website && body.website.trim() !== '') return accepted();
    if (checkFormToken(secret, body.formToken, now) !== 'ok') return accepted();
    const phone = `+91${body.mobile}`;
    if (!(await withinMobileLimit(secret, phone, now))) return accepted();

    await createSystemInquiry(
      'website',
      {
        name: body.name,
        phone,
        goal: body.goal,
        preferredTime: body.time,
        notes: body.message,
        consent: { version: PUBLIC_ENQUIRY_CONSENT_VERSION, at: now },
      },
      now,
      suppressionKey,
    );
    return accepted();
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
