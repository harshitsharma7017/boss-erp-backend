import { isValidObjectId, Types } from 'mongoose';
import { HttpError } from '../../lib/http-error';

const nf = (message: string, code: string) => () => new HttpError(404, message, code);

export const notFound = {
  mode: nf('Mode not found', 'mode_not_found'),
  plan: nf('Plan not found', 'plan_not_found'),
  batch: nf('Batch not found', 'batch_not_found'),
  offer: nf('Offer not found', 'offer_not_found'),
  member: nf('Member not found', 'member_not_found'),
  membership: nf('Membership not found', 'membership_not_found'),
  payment: nf('Payment not found', 'payment_not_found'),
  trainer: nf('Trainer not found', 'trainer_not_found'),
  expense: nf('Expense not found', 'expense_not_found'),
};

export const nameTaken = () => new HttpError(409, 'That name is already in use', 'name_taken');
export const modeMismatch = (message = 'That does not belong to the chosen mode') =>
  new HttpError(400, message, 'mode_mismatch');
export const trainerInvalid = () => new HttpError(400, 'Pick an active trainer', 'trainer_invalid');

/** An id string as an ObjectId, or null when it is not one. */
export function toOid(id: string): Types.ObjectId | null {
  return isValidObjectId(id) && /^[0-9a-f]{24}$/i.test(id) ? new Types.ObjectId(id) : null;
}

/** True for a duplicate-key error (E11000), optionally on a given index field. */
export function isDuplicate(e: unknown, field?: string): boolean {
  const err = e as { code?: number; keyPattern?: Record<string, unknown>; message?: string };
  if (err?.code !== 11000) return false;
  if (!field) return true;
  return field in (err.keyPattern ?? {}) || !!err.message?.includes(`${field}_`);
}
