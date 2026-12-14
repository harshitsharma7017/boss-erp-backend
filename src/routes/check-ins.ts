import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import mongoose from 'mongoose';
import QRCode from 'qrcode';
import {
  checkInRequestSchema,
  checkInResultSchema,
  deskQrSchema,
  myCheckInsQuerySchema,
  myCheckInsSchema,
} from '../contract';
import type { AppContext } from '../context';
import { addDays, todayIst } from '../domain/roster-rules';
import { HttpError } from '../lib/http-error';
import { DESK_QR_REFRESH_SECONDS, makeDeskQr, verifyDeskQr } from '../lib/qr';
import { requireAuth, requireRole } from '../middleware/auth';
import { CheckIn } from '../models/check-in';
import { recomputeStats, streakFor } from '../services/checkins/stats';

const QR_ERRORS = {
  invalid: [400, 'That is not the check-in code', 'invalid_qr'],
  expired: [400, 'That code has expired. Scan the screen again.', 'qr_expired'],
  trainer_qr: [400, 'Scan the code on the front-desk screen', 'use_desk_qr'],
} as const;

/** Member check-in at the front desk, separate from trainer attendance. Mounted at /check-ins. */
export function checkInsRouter({ env, clock }: AppContext): Router {
  const router = Router();
  router.use(requireAuth(env));

  const scanLimit = rateLimit({
    windowMs: 60_000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => req.user!.id,
    message: { error: { code: 'rate_limited', message: 'Too many scans, try again in a minute' } },
  });

  router.post('/', requireRole('member'), scanLimit, async (req, res) => {
    const { qr } = checkInRequestSchema.parse(req.body);
    const now = clock();
    const check = verifyDeskQr(env.SCAN_QR_SECRET, env.SCAN_LOCATION_ID, qr, now);
    if (!check.ok) {
      const [status, message, code] = QR_ERRORS[check.reason];
      throw new HttpError(status, message, code);
    }
    const memberId = req.user!.id;
    const date = todayIst(now);
    let alreadyCheckedIn = false;
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await CheckIn.create([{ memberId, date, at: now, createdAt: now }], { session });
        await recomputeStats(memberId, session);
      });
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      alreadyCheckedIn = true; // the first check-in of the day stands
    } finally {
      await session.endSession();
    }
    const row = (await CheckIn.findOne({ memberId, date, voidedAt: null }).lean())!;
    res.status(alreadyCheckedIn ? 200 : 201).json(
      checkInResultSchema.parse({
        checkIn: { date: row.date, at: row.at.toISOString() },
        alreadyCheckedIn,
        streak: await streakFor(memberId, date),
      }),
    );
  });

  router.get('/me', requireRole('member'), async (req, res) => {
    const { days } = myCheckInsQuerySchema.parse(req.query);
    const today = todayIst(clock());
    const dates = await CheckIn.distinct('date', {
      memberId: req.user!.id,
      voidedAt: null,
      date: { $gte: addDays(today, -(days - 1)), $lte: today },
    });
    res.json(
      myCheckInsSchema.parse({
        today,
        dates: (dates as string[]).sort(),
        streak: await streakFor(req.user!.id, today),
      }),
    );
  });

  router.get('/display-qr', requireRole('owner', 'admin'), async (_req, res) => {
    const { payload, expiresAt } = makeDeskQr(env.SCAN_QR_SECRET, env.SCAN_LOCATION_ID, clock());
    const svg = await QRCode.toString(payload, {
      type: 'svg',
      margin: 2,
      errorCorrectionLevel: 'M',
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json(
      deskQrSchema.parse({
        payload,
        svg,
        expiresAt: expiresAt.toISOString(),
        refreshAfterSeconds: DESK_QR_REFRESH_SECONDS,
      }),
    );
  });

  return router;
}
