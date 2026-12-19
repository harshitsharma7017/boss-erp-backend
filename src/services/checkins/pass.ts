import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import type { PassScanResult } from '../../contract';
import { membershipState } from '../../domain/finance/membership';
import { todayIst } from '../../domain/roster-rules/week';
import { HttpError } from '../../lib/http-error';
import { CheckIn } from '../../models/check-in';
import { Membership } from '../../models/membership';
import { User } from '../../models/user';
import { recomputeStats } from './stats';

const newPassRef = () => randomBytes(12).toString('base64url'); // 16 characters, no personal data

/** The member's pass reference, created on first use. Safe to call from two devices at once. */
export async function passRefFor(memberId: string): Promise<string> {
  const existing = await User.findById(memberId, { passRef: 1 }).select('+passRef').lean();
  if (existing?.passRef) return existing.passRef;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await User.updateOne(
        { _id: memberId, passRef: { $exists: false } },
        { $set: { passRef: newPassRef() } },
      );
      break;
    } catch (e) {
      // A duplicate key means two members drew the same 96-bit value: draw again.
      if ((e as { code?: number }).code !== 11000) throw e;
    }
  }
  const row = await User.findById(memberId, { passRef: 1 }).select('+passRef').lean();
  if (!row?.passRef) throw new Error('pass reference could not be created');
  return row.passRef;
}

/**
 * Staff scanned a member's pass. Entry is allowed only for an active account with a live membership
 * active today, and only then is a `source: 'pass'` check-in recorded (the first one of the day
 * stands). Otherwise nothing is recorded. The result carries a first name and the plan, never a phone.
 */
export async function scanPass(
  passRef: string,
  staffId: string,
  now: Date,
): Promise<{ result: PassScanResult; created: boolean }> {
  const user = await User.findOne({ passRef, role: 'member' }, { firstName: 1, status: 1 }).select(
    '+passRef',
  );
  if (!user) throw new HttpError(400, 'That is not a member pass', 'invalid_pass');
  const date = todayIst(now);
  const memberId = String(user._id);
  const member = { id: memberId, firstName: user.firstName };

  const active = await Membership.findOne({
    memberId,
    voidedAt: null,
    startDate: { $lte: date },
    endDate: { $gte: date },
  })
    .sort({ endDate: -1 })
    .lean();
  const membership = active
    ? {
        planName: active.plan.name,
        modeName: active.plan.modeName,
        endDate: active.endDate,
        state: membershipState({ ...active, voided: false }, date),
      }
    : null;

  if (user.status !== 'active' || !active) {
    return {
      created: false,
      result: {
        entry: 'deny',
        reason: user.status !== 'active' ? 'suspended' : 'no_active_membership',
        member,
        membership,
        checkIn: null,
        alreadyCheckedIn: false,
      },
    };
  }

  let created = true;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await CheckIn.create(
        [{ memberId, date, at: now, createdAt: now, source: 'pass', recordedBy: staffId }],
        { session },
      );
      await recomputeStats(memberId, session);
    });
  } catch (err) {
    if ((err as { code?: number }).code !== 11000) throw err;
    created = false; // the first check-in of the day stands
  } finally {
    await session.endSession();
  }
  const row = (await CheckIn.findOne({ memberId, date, voidedAt: null }).lean())!;
  return {
    created,
    result: {
      entry: 'allow',
      reason: null,
      member,
      membership,
      checkIn: { date: row.date, at: row.at.toISOString() },
      alreadyCheckedIn: !created,
    },
  };
}
