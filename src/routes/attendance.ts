import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import QRCode from 'qrcode';
import {
  attendanceBoardSchema,
  deskQrSchema,
  gymQrSchema,
  myAttendanceSchema,
  scanRequestSchema,
  scanResultSchema,
  isoDateSchema,
  type AttendanceSegment,
  type Segment,
} from '../contract';
import type { AppContext } from '../context';
import { classifyScan, istInstant } from '../domain/attendance';
import { todayIst } from '../domain/roster-rules';
import { HttpError } from '../lib/http-error';
import {
  DESK_QR_REFRESH_SECONDS,
  makeQrPayload,
  makeStaffQr,
  verifyQrPayload,
  verifyStaffQr,
} from '../lib/qr';
import { requireAuth, requireRole } from '../middleware/auth';
import { Attendance } from '../models/attendance';
import { RosterEntry } from '../models/roster-entry';
import { User } from '../models/user';
import { loadClubSettings } from '../services/club-settings';
import { plainSegments } from '../services/roster-week';
import { loadSettings } from './settings';
import { scanLocationFor } from '../services/gyms/scan-location';

type AttendanceDoc = InstanceType<typeof Attendance>;
type EntryDoc = InstanceType<typeof RosterEntry>;

/** An entry's segments with their recorded status. Past segments with no record show as missed. */
function segmentViews(
  entry: EntryDoc | undefined,
  records: AttendanceDoc[],
  now: Date,
): AttendanceSegment[] {
  if (!entry) return [];
  return plainSegments(entry.segments).map((seg: Segment, segment) => {
    const rec = records.find((r) => r.rosterEntryId.equals(entry._id) && r.segment === segment);
    const ended = istInstant(entry.date, seg.end).getTime() <= now.getTime();
    return {
      segment,
      start: rec?.segmentTimes?.start ?? seg.start,
      end: rec?.segmentTimes?.end ?? seg.end,
      status: rec ? rec.status : ended ? 'missed' : 'not_yet',
      scannedAt: rec?.scannedAt ? rec.scannedAt.toISOString() : null,
      lateMinutes: rec?.lateMinutes ?? 0,
    };
  });
}

const recordView = (r: AttendanceDoc): AttendanceSegment => ({
  segment: r.segment,
  start: r.segmentTimes!.start!,
  end: r.segmentTimes!.end!,
  status: r.status,
  scannedAt: r.scannedAt ? r.scannedAt.toISOString() : null,
  lateMinutes: r.lateMinutes,
});

// Future hardware (shape only, not mounted): POST /attendance/device-scan with
// `Authorization: Bearer DEVICE_API_KEY` and { trainerId, scannedAt, deviceId }. It would write
// source: 'device' through the same classifyScan.

export function attendanceRouter({ env, clock }: AppContext): Router {
  const router = Router();

  /**
   * The static wall code (BOSS1) and the rotating kiosk code (BOSS3) are each accepted according to the
   * owner's `staffQrMode`: static = BOSS1 only, both (default) = either, rotating = BOSS3 only.
   */
  async function checkStaffQr(qr: string, now: Date): Promise<void> {
    const { staffQrMode } = await loadClubSettings();
    if (verifyQrPayload(env.SCAN_QR_SECRET, await scanLocationFor(env.SCAN_LOCATION_ID), qr)) {
      if (staffQrMode === 'rotating') {
        throw new HttpError(400, 'Scan the code on the front-desk screen', 'static_qr_retired');
      }
      return;
    }
    const rotating = verifyStaffQr(
      env.SCAN_QR_SECRET,
      await scanLocationFor(env.SCAN_LOCATION_ID),
      qr,
      now,
    );
    if (staffQrMode !== 'static') {
      if (rotating.ok) return;
      if (rotating.reason === 'expired') {
        throw new HttpError(400, 'That code has expired. Scan the screen again.', 'qr_expired');
      }
    }
    throw new HttpError(400, 'That is not the gym QR code', 'invalid_qr');
  }

  router.use(requireAuth(env));

  const scanLimit = rateLimit({
    windowMs: 60_000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => req.user!.id,
    message: { error: { code: 'rate_limited', message: 'Too many scans, try again in a minute' } },
  });

  router.post('/scan', requireRole('trainer'), scanLimit, async (req, res) => {
    const { qr } = scanRequestSchema.parse(req.body);
    const now = clock();
    await checkStaffQr(qr, now);
    const date = todayIst(now);
    const trainerId = req.user!.id;
    const entry = await RosterEntry.findOne({ trainerId, date });
    const segments = entry ? plainSegments(entry.segments) : [];
    if (!entry || segments.length === 0) {
      throw new HttpError(409, 'You have no shift today', 'no_shift_today');
    }
    const { settings } = await loadSettings();
    const result = classifyScan({
      date,
      segments,
      scannedAt: now,
      graceMinutes: settings.graceMinutes,
    });
    if (result.kind !== 'match') {
      throw new HttpError(409, 'Outside the scan window for your shift', 'outside_scan_window');
    }
    let record: AttendanceDoc;
    let alreadyRecorded = false;
    try {
      record = await Attendance.create({
        rosterEntryId: entry._id,
        trainerId,
        date,
        segment: result.segment,
        segmentTimes: segments[result.segment],
        status: result.status,
        scannedAt: now,
        lateMinutes: result.lateMinutes,
        source: 'qr',
      });
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      // Same segment scanned again: idempotent, the first record stands.
      record = (await Attendance.findOne({ rosterEntryId: entry._id, segment: result.segment }))!;
      alreadyRecorded = true;
    }
    res.json(
      scanResultSchema.parse({
        attendance: recordView(record),
        shiftCode: entry.shiftCode,
        alreadyRecorded,
      }),
    );
  });

  router.get('/me', requireRole('trainer'), async (req, res) => {
    const now = clock();
    const date = todayIst(now);
    const entry = (await RosterEntry.findOne({ trainerId: req.user!.id, date })) ?? undefined;
    const records = entry ? await Attendance.find({ rosterEntryId: entry._id }) : [];
    res.json(
      myAttendanceSchema.parse({
        date,
        shiftCode: entry?.shiftCode ?? null,
        segments: segmentViews(entry, records, now),
      }),
    );
  });

  // The rotating trainer code for the front-desk screen (owner or admin session, like the member kiosk).
  router.get('/display-qr', requireRole('owner', 'admin'), async (_req, res) => {
    const { payload, expiresAt } = makeStaffQr(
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

  router.get('/qr', requireRole('owner'), async (_req, res) => {
    const payload = makeQrPayload(env.SCAN_QR_SECRET, await scanLocationFor(env.SCAN_LOCATION_ID));
    const svg = await QRCode.toString(payload, {
      type: 'svg',
      margin: 2,
      errorCorrectionLevel: 'M',
    });
    res.json(gymQrSchema.parse({ payload, svg }));
  });

  router.get('/', requireRole('owner', 'admin'), async (req, res) => {
    const now = clock();
    const date =
      req.query.date === undefined
        ? todayIst(now)
        : (() => {
            const parsed = isoDateSchema.safeParse(req.query.date);
            if (!parsed.success) throw new HttpError(400, 'Invalid date', 'validation_error');
            return parsed.data;
          })();
    const entries = await RosterEntry.find({ date });
    const records = await Attendance.find({ date });
    const trainers = await User.find({
      role: 'trainer',
      $or: [{ status: 'active' }, { _id: { $in: entries.map((e) => e.trainerId) } }],
    }).sort({ firstName: 1 });
    res.json(
      attendanceBoardSchema.parse({
        date,
        rows: trainers.map((t) => {
          const entry = entries.find((e) => e.trainerId.equals(t._id));
          return {
            trainerId: t.id,
            firstName: t.firstName,
            shiftCode: entry?.shiftCode ?? null,
            segments: segmentViews(entry, records, now),
          };
        }),
      }),
    );
  });

  return router;
}
