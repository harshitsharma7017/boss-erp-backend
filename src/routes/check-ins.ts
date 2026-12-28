import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import mongoose from 'mongoose';
import QRCode from 'qrcode';
import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import {
  isoDateSchema,
  staffCheckInSchema,
  staffCheckInsSchema,
  voidCheckInSchema,
  checkInRequestSchema,
  checkInResultSchema,
  deskQrSchema,
  myCheckInsQuerySchema,
  myCheckInsSchema,
  passScanRequestSchema,
  passScanResultSchema,
} from '../contract';
import type { AppContext } from '../context';
import { addDays, todayIst } from '../domain/roster-rules';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import { DESK_QR_REFRESH_SECONDS, makeDeskQr, verifyDeskQr, verifyMemberPass } from '../lib/qr';
import { requireAuth, requireRole } from '../middleware/auth';
import { CheckIn } from '../models/check-in';
import { scanPass } from '../services/checkins/pass';
import { recomputeStats, streakFor } from '../services/checkins/stats';
import { loadClubSettings } from '../services/club-settings';
import { loadAuthors } from '../services/feed/dto';
import { afterBadges } from '../services/progress/badges';
import { afterXp } from '../services/xp/refresh';
import { scanLocationFor } from '../services/gyms/scan-location';

const QR_ERRORS = {
  invalid: [400, 'That is not the check-in code', 'invalid_qr'],
  expired: [400, 'That code has expired. Scan the screen again.', 'qr_expired'],
  trainer_qr: [400, 'Scan the code on the front-desk screen', 'use_desk_qr'],
  member_pass: [400, 'Scan the code on the front-desk screen', 'use_desk_qr'],
} as const;

/** Member check-in at the front desk, separate from trainer attendance. Mounted at /check-ins. */
export function checkInsRouter(ctx: AppContext): Router {
  const { env, clock } = ctx;
  const router = Router();
  const badges = afterBadges(ctx);
  const xp = afterXp(ctx);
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
    const check = verifyDeskQr(
      env.SCAN_QR_SECRET,
      await scanLocationFor(env.SCAN_LOCATION_ID),
      qr,
      now,
    );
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
    await badges(memberId);
    await xp(memberId);
    const row = (await CheckIn.findOne({ memberId, date, voidedAt: null }).lean())!;
    res.status(alreadyCheckedIn ? 200 : 201).json(
      checkInResultSchema.parse({
        checkIn: { date: row.date, at: row.at.toISOString() },
        alreadyCheckedIn,
        streak: await streakFor(memberId, date),
      }),
    );
  });

  // Staff scan a member's entry pass. The code is read from the body and never logged.
  const passScanLimit = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => req.user!.id,
    message: { error: { code: 'rate_limited', message: 'Too many scans, try again in a minute' } },
  });

  router.post('/pass-scan', requireRole('owner', 'admin'), passScanLimit, async (req, res) => {
    const { qr } = passScanRequestSchema.parse(req.body);
    const now = clock();
    const check = verifyMemberPass(
      env.SCAN_QR_SECRET,
      await scanLocationFor(env.SCAN_LOCATION_ID),
      qr,
      now,
    );
    if (!check.ok) {
      if (check.reason === 'expired') {
        throw new HttpError(
          400,
          'That pass has expired. Ask the member to refresh it.',
          'pass_expired',
        );
      }
      throw new HttpError(400, 'That is not a member pass', 'invalid_pass');
    }
    if (!(await loadClubSettings()).memberPass) {
      throw new HttpError(409, 'The member pass is switched off', 'pass_disabled');
    }
    const { result, created } = await scanPass(check.passRef, req.user!.id, now);
    if (result.entry === 'allow') {
      await badges(result.member.id);
      await xp(result.member.id);
    }
    res.status(created ? 201 : 200).json(passScanResultSchema.parse(result));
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
    const { payload, expiresAt } = makeDeskQr(
      env.SCAN_QR_SECRET,
      await scanLocationFor(env.SCAN_LOCATION_ID),
      clock(),
    );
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

  // Staff: the day's member check-ins, newest first, voided rows flagged. People are public fields only.
  router.get('/', requireRole('owner', 'admin'), async (req, res) => {
    const date = isoDateSchema.optional().parse(req.query.date) ?? todayIst(clock());
    const rows = await CheckIn.find({ date }).sort({ at: -1, _id: -1 }).lean();
    const items = await staffViews(rows);
    res.json(
      staffCheckInsSchema.parse({ date, total: items.filter((i) => !i.voided).length, items }),
    );
  });

  router.post('/:id/void', requireRole('owner', 'admin'), async (req, res) => {
    const { reason } = voidCheckInSchema.parse(req.body);
    const id = String(req.params.id);
    if (!isValidObjectId(id)) throw notFound();
    const now = clock();
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const row = await CheckIn.findById(id).session(session);
        if (!row) throw notFound();
        if (row.voidedAt) throw new HttpError(409, 'Already voided', 'already_voided');
        row.voidedAt = now;
        row.voidedBy = req.user!.id as never;
        await row.save({ session });
        await recomputeStats(row.memberId, session);
        await audit(
          {
            actorId: req.user!.id,
            action: 'check_in.void',
            entity: 'check_in',
            entityId: row._id,
            after: { memberId: String(row.memberId), date: row.date, reason },
          },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }
    const [checkIn] = await staffViews([(await CheckIn.findById(id).lean())!]);
    await badges(checkIn!.member.id);
    await xp(checkIn!.member.id);
    res.json(z.object({ checkIn: staffCheckInSchema }).parse({ checkIn }));
  });

  return router;
}

const notFound = () => new HttpError(404, 'Check-in not found', 'check_in_not_found');

interface CheckInRow {
  _id: unknown;
  memberId: mongoose.Types.ObjectId;
  date: string;
  at: Date;
  voidedAt?: Date | null;
  voidedBy?: mongoose.Types.ObjectId | null;
}

async function staffViews(rows: CheckInRow[]) {
  const people = await loadAuthors(
    rows.flatMap((r) => (r.voidedBy ? [r.memberId, r.voidedBy] : [r.memberId])),
  );
  return rows.map((r) => ({
    id: String(r._id),
    member: people.get(String(r.memberId))!,
    date: r.date,
    at: r.at.toISOString(),
    voided: !!r.voidedAt,
    voidedAt: r.voidedAt ? r.voidedAt.toISOString() : null,
    voidedBy: r.voidedBy ? (people.get(String(r.voidedBy)) ?? null) : null,
  }));
}
