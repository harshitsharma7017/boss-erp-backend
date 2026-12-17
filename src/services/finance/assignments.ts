import type { ClientSession, Types } from 'mongoose';
import type { AssignmentReason } from '../../contract';
import { TrainerAssignment } from '../../models/trainer-assignment';

interface Open {
  memberId: Types.ObjectId | string;
  trainerId: Types.ObjectId | string;
  membershipId: Types.ObjectId | string;
  from: string;
  reason: Extract<AssignmentReason, 'membership_start' | 'reassigned'>;
  by: string;
  at: Date;
}

/** Opens a stretch for a trainer. Call inside the membership transaction only. */
export async function openAssignment(a: Open, session: ClientSession) {
  await TrainerAssignment.create([{ ...a, to: null }], { session });
}

/**
 * Closes the membership's open stretch on `to` (never before it began). `reason` replaces the row's
 * reason when given (a void). Returns whether a row was open.
 */
export async function closeAssignment(
  membershipId: Types.ObjectId | string,
  to: string,
  at: Date,
  session: ClientSession,
  reason?: 'membership_void',
): Promise<boolean> {
  const open = await TrainerAssignment.findOne({ membershipId, to: null }).session(session);
  if (!open) return false;
  open.to = to < open.from ? open.from : to;
  open.at = at;
  if (reason) open.reason = reason;
  await open.save({ session });
  return true;
}
