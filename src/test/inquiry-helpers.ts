import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import { addDays, todayIst } from '../domain/roster-rules';
import { statusFields } from '../domain/inquiries/rules';
import { Inquiry } from '../models/inquiry';

/** The unique partial index must be built before the duplicate tests run. */
export const syncInquiryIndexes = () => Inquiry.syncIndexes();

let seq = 0;
/** Inserts an inquiry directly (no API). Defaults: open `new`, due today (IST), unique mobile. */
export async function seedInquiry(
  fields: Partial<Record<string, unknown>> & {
    status?: 'new' | 'follow_up' | 'enrolled' | 'lost';
  } = {},
  now = new Date(),
) {
  const n = ++seq;
  const status = fields.status ?? 'new';
  const { open } = statusFields(status);
  const today = todayIst(now);
  return Inquiry.create({
    name: `Lead ${n}`,
    phone: open ? `+91900020${String(n).padStart(4, '0')}` : null,
    source: 'walk_in',
    followUpOn: open ? new Date(`${today}T00:00:00Z`) : null,
    createdBy: new Types.ObjectId(),
    updatedBy: new Types.ObjectId(),
    clientId: randomUUID(),
    ...fields,
    ...statusFields(status),
  });
}

/** Midnight UTC of the IST date `days` from today, as stored in `followUpOn`. */
export const followUpDate = (days: number, now = new Date()) =>
  new Date(`${addDays(todayIst(now), days)}T00:00:00Z`);
