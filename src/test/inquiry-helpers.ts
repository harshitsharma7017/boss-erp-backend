import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import type request from 'supertest';
import { addDays, todayIst } from '../domain/roster-rules';
import { statusFields } from '../domain/inquiries/rules';
import { Inquiry } from '../models/inquiry';
import { send } from './roster-helpers';

/** The unique partial index must be built before the duplicate tests run. */
export const syncInquiryIndexes = () => Inquiry.syncIndexes();

/** The fixed clock the inquiry API tests run on: 11:30 IST on 2026-12-16. */
export const INQUIRY_NOW = new Date('2026-12-16T06:00:00Z');
export const INQUIRY_TODAY = '2026-12-16';

let seq = 0;
/**
 * Inserts an inquiry directly (no API). Defaults: open `new`, due today (IST) on the test clock
 * (`INQUIRY_NOW`, never the real date), unique mobile.
 */
export async function seedInquiry(
  fields: Partial<Record<string, unknown>> & {
    status?: 'new' | 'follow_up' | 'enrolled' | 'lost';
  } = {},
  now = INQUIRY_NOW,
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

/** Midnight UTC of the IST date `days` from the test clock's today, as stored in `followUpOn`. */
export const followUpDate = (days: number, now = INQUIRY_NOW) =>
  new Date(`${addDays(todayIst(now), days)}T00:00:00Z`);

let phoneSeq = 0;
/** A fresh valid +91 mobile that does not clash with seedInquiry's. */
export const nextPhone = () => `+91900030${String(++phoneSeq).padStart(4, '0')}`;

/** POST /api/admin/inquiries with valid defaults (due tomorrow); `overrides` win. */
export function postInquiry(
  agent: ReturnType<typeof request.agent>,
  overrides: Record<string, unknown> = {},
) {
  return send(agent, 'post', '/api/admin/inquiries', {
    clientId: randomUUID(),
    name: 'Ananya Rao',
    phone: nextPhone(),
    source: 'walk_in',
    followUpOn: '2026-12-17',
    ...overrides,
  });
}
