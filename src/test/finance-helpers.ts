import { BusinessSettings } from '../models/business-settings';
import { Batch } from '../models/batch';
import { Counter } from '../models/counter';
import { Expense } from '../models/expense';
import { Membership } from '../models/membership';
import { Mode } from '../models/mode';
import { Offer } from '../models/offer';
import { Payment, syncPaidPaise } from '../models/payment';
import { Plan } from '../models/plan';
import { RenewalContact } from '../models/renewal-contact';
import { RenewalReminder } from '../models/renewal-reminder';
import { TrainerAssignment } from '../models/trainer-assignment';
import { User } from '../models/user';

/** Builds every finance index; the partial uniques must exist before the duplicate tests run. */
export async function syncFinanceIndexes() {
  await Promise.all([
    User.syncIndexes(),
    Mode.syncIndexes(),
    Plan.syncIndexes(),
    Batch.syncIndexes(),
    Offer.syncIndexes(),
    Membership.syncIndexes(),
    Payment.syncIndexes(),
    Counter.syncIndexes(),
    TrainerAssignment.syncIndexes(),
    BusinessSettings.syncIndexes(),
    RenewalReminder.syncIndexes(),
    RenewalContact.syncIndexes(),
    Expense.syncIndexes(),
  ]);
}

/** Empties every finance collection (users are left alone). */
export async function clearFinance() {
  await Promise.all([
    Mode.deleteMany({}),
    Plan.deleteMany({}),
    Batch.deleteMany({}),
    Offer.deleteMany({}),
    Membership.deleteMany({}),
    Payment.deleteMany({}),
    Counter.deleteMany({}),
    TrainerAssignment.deleteMany({}),
    BusinessSettings.deleteMany({}),
    RenewalReminder.deleteMany({}),
    RenewalContact.deleteMany({}),
    Expense.deleteMany({}),
  ]);
}

// Catalog fixtures and API helpers for the finance tests.

import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import type request from 'supertest';
import { nameKeyOf } from '../domain/text/name-key';
import { addDays } from '../domain/roster-rules/week';
import { createUser } from './auth-helpers';
import { createTrainer, send } from './roster-helpers';

/** The fixed clock the finance API tests run on: 11:30 IST on Thursday 2026-12-17. */
export const FIN_NOW = new Date('2026-12-17T06:00:00Z');
export const FIN_TODAY = '2026-12-17';

type Agent = ReturnType<typeof request.agent>;
const creator = new Types.ObjectId();
const base = () => ({ createdBy: creator, updatedBy: creator, clientId: randomUUID() });

/**
 * Inserts Gym and Pilates with plans, batches and offers straight into the database. Gym's defaults
 * are the 3-month plan and the morning batch (trainer Rahul); Pilates has a 1-month default.
 */
export async function seedCatalog() {
  const rahul = await createTrainer('Rahul');
  const neha = await createTrainer('Neha');
  const mode = (name: string, sortOrder: number) =>
    Mode.create({ name, nameKey: nameKeyOf(name), sortOrder, ...base() });
  const [gym, pilates] = [await mode('Gym', 0), await mode('Pilates', 1)];
  const plan = (m: { _id: Types.ObjectId }, name: string, months: number, fee: number) =>
    Plan.create({
      modeId: m._id,
      name,
      nameKey: nameKeyOf(name),
      durationMonths: months,
      feePaise: fee,
      ...base(),
    });
  const gym1 = await plan(gym, 'Gym 1 month', 1, 150000);
  const gym3 = await plan(gym, 'Gym 3 months', 3, 400000);
  const gym12 = await plan(gym, 'Gym 12 months', 12, 1200000);
  const pil1 = await plan(pilates, 'Pilates 1 month', 1, 300000);
  const pil3 = await plan(pilates, 'Pilates 3 months', 3, 800000);
  const pil12 = await plan(pilates, 'Pilates 12 months', 12, 2800000);
  const batch = (
    m: { _id: Types.ObjectId },
    name: string,
    start: string,
    end: string,
    t: Types.ObjectId | null,
    capacity: number,
  ) =>
    Batch.create({
      modeId: m._id,
      name,
      days: [1, 2, 3, 4, 5, 6],
      startTime: start,
      endTime: end,
      trainerId: t,
      capacity,
      ...base(),
    });
  const morning = await batch(gym, 'Morning floor', '06:00', '10:00', rahul._id, 60);
  const evening = await batch(gym, 'Evening floor', '17:00', '21:00', null, 60);
  const seven = await batch(pilates, '7 AM', '07:00', '08:00', neha._id, 2);
  await Mode.updateOne({ _id: gym._id }, { defaultPlanId: gym3._id, defaultBatchId: morning._id });
  await Mode.updateOne(
    { _id: pilates._id },
    { defaultPlanId: pil1._id, defaultBatchId: seven._id },
  );
  const offer = (
    name: string,
    kind: 'percent' | 'flat',
    value: number,
    from: string,
    to: string,
    planIds: Types.ObjectId[] = [],
    active = true,
  ) =>
    Offer.create({ name, kind, value, validFrom: from, validTo: to, planIds, active, ...base() });
  const newYear = await offer('New Year 10%', 'percent', 10, '2026-12-01', '2026-12-31');
  const flat500 = await offer('Flat 500 off annual', 'flat', 50000, '2026-09-01', '2027-02-15', [
    gym12._id,
  ]);
  const monsoon = await offer('Monsoon 15%', 'percent', 15, '2026-06-01', '2026-08-31', [], false);
  return {
    rahul,
    neha,
    gym,
    pilates,
    plans: { gym1, gym3, gym12, pil1, pil3, pil12 },
    batches: { morning, evening, seven },
    offers: { newYear, flat500, monsoon },
  };
}
export type SeededCatalog = Awaited<ReturnType<typeof seedCatalog>>;

/** POST /api/admin/memberships. `overrides` win; startDate defaults to today. */
export function sell(agent: Agent, overrides: Record<string, unknown>) {
  return send(agent, 'post', '/api/admin/memberships', {
    clientId: randomUUID(),
    startDate: FIN_TODAY,
    ...overrides,
  });
}

/** POST /api/admin/memberships/:id/payments. `overrides` win; defaults to cash today. */
export function pay(agent: Agent, membershipId: string, overrides: Record<string, unknown> = {}) {
  return send(agent, 'post', `/api/admin/memberships/${membershipId}/payments`, {
    clientId: randomUUID(),
    amountPaise: 100000,
    method: 'cash',
    receivedOn: FIN_TODAY,
    ...overrides,
  });
}

let memberSeq = 0;
/** A member with a unique email and no phone (the matrix member keeps the shared one). */
export async function newMember(
  firstName = `Member${++memberSeq}`,
  extra: { phone?: string; status?: 'active' | 'suspended' } = {},
) {
  return createUser('member', {
    firstName,
    email: `${firstName.toLowerCase()}.${++memberSeq}@boss.test`,
    phone: extra.phone ?? null,
    ...(extra.status ? { status: extra.status } : {}),
  });
}

let membershipSeq = 0;
/**
 * Inserts a live membership straight into the database, ending on `endDate` (3 months, Gym). Dates
 * are plain strings, so a test can place a membership anywhere around the fixed clock.
 */
export async function insertMembership(
  memberId: string,
  endDate: string,
  over: Record<string, unknown> = {},
) {
  return Membership.create({
    memberId,
    kind: 'new',
    source: 'sale',
    plan: {
      planId: creator,
      name: 'Gym 3 months',
      modeId: creator,
      modeName: 'Gym',
      durationMonths: 3,
      feePaise: 400000,
    },
    discountPaise: 0,
    pricePaise: 400000,
    soldOn: addDays(endDate, -89),
    startDate: addDays(endDate, -89),
    endDate,
    soldBy: creator,
    clientId: `test-membership-${++membershipSeq}-${randomUUID()}`,
    ...over,
  });
}

let receiptSeq = 0;
/** Inserts a live payment straight into the database and refreshes the membership's paid cache. */
export async function insertPayment(
  membershipId: string,
  memberId: string,
  over: Record<string, unknown> = {},
) {
  const row = await Payment.create({
    membershipId,
    memberId,
    amountPaise: 100000,
    method: 'cash',
    receivedOn: FIN_TODAY,
    receiptNo: `BOSS/TEST/${String(++receiptSeq).padStart(6, '0')}`,
    recordedBy: creator,
    clientId: randomUUID(),
    ...over,
  });
  await syncPaidPaise(membershipId);
  return row;
}
