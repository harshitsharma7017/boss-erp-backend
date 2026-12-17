import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeTestDb, connectTestDb } from '../test/helpers';
import { clearFinance, syncFinanceIndexes } from '../test/finance-helpers';
import { Batch } from './batch';
import { BusinessSettings } from './business-settings';
import { Counter } from './counter';
import { Membership } from './membership';
import { Mode } from './mode';
import { Offer } from './offer';
import { Payment, livePaidPaise, syncPaidPaise } from './payment';
import { Plan } from './plan';
import { TrainerAssignment } from './trainer-assignment';

beforeAll(async () => {
  await connectTestDb();
  await syncFinanceIndexes();
});
afterAll(closeTestDb);
beforeEach(clearFinance);

const oid = () => new Types.ObjectId();
const staff = oid();

function membership(over: Record<string, unknown> = {}) {
  return Membership.create({
    memberId: oid(),
    kind: 'new',
    plan: {
      planId: oid(),
      name: 'Gym 3M',
      modeId: oid(),
      modeName: 'Gym',
      durationMonths: 3,
      feePaise: 400000,
    },
    pricePaise: 400000,
    soldOn: '2026-12-01',
    startDate: '2026-12-01',
    endDate: '2027-02-28',
    soldBy: staff,
    clientId: randomUUID(),
    ...over,
  });
}

let receipt = 0;
function payment(membershipId: Types.ObjectId, over: Record<string, unknown> = {}) {
  return Payment.create({
    membershipId,
    memberId: oid(),
    amountPaise: 100000,
    method: 'cash',
    receivedOn: '2026-12-01',
    receiptNo: `BOSS/2026-27/${String(++receipt).padStart(6, '0')}`,
    recordedBy: staff,
    clientId: randomUUID(),
    ...over,
  });
}

describe('one live renewal per membership', () => {
  it('rejects a second live renewal of the same membership', async () => {
    const first = await membership();
    await membership({ kind: 'renewal', previousMembershipId: first._id });
    await expect(
      membership({ kind: 'renewal', previousMembershipId: first._id }),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('frees the link once the renewal is voided', async () => {
    const first = await membership();
    const renewal = await membership({ kind: 'renewal', previousMembershipId: first._id });
    await Membership.updateOne({ _id: renewal._id }, { $set: { voidedAt: new Date() } });
    await expect(
      membership({ kind: 'renewal', previousMembershipId: first._id }),
    ).resolves.toBeTruthy();
  });

  it('lets any number of memberships have no previous one', async () => {
    await membership();
    await membership();
    await membership({ previousMembershipId: null });
    expect(await Membership.countDocuments()).toBe(3);
  });

  it('is idempotent per seller and clientId', async () => {
    const row = await membership();
    await expect(membership({ clientId: row.clientId })).rejects.toMatchObject({ code: 11000 });
    await expect(membership({ clientId: row.clientId, soldBy: oid() })).resolves.toBeTruthy();
  });

  it('keeps snapshots and defaults', async () => {
    const row = (await Membership.findById((await membership())._id).lean())!;
    expect(row).toMatchObject({
      source: 'sale',
      offer: null,
      discountPaise: 0,
      priorPaidPaise: 0,
      paidPaise: 0,
      voidedAt: null,
      batchId: null,
      trainerId: null,
    });
    expect(row.plan).toMatchObject({ name: 'Gym 3M', modeName: 'Gym', feePaise: 400000 });
  });

  it('refuses a malformed date or a negative amount', async () => {
    await expect(membership({ startDate: '17/12/2026' })).rejects.toThrow();
    await expect(membership({ pricePaise: -1 })).rejects.toThrow();
  });
});

describe('payments', () => {
  it('has a unique receipt number', async () => {
    const m = await membership();
    const first = await payment(m._id);
    await expect(payment(m._id, { receiptNo: first.receiptNo })).rejects.toMatchObject({
      code: 11000,
    });
  });

  it('is idempotent per recorder and clientId', async () => {
    const m = await membership();
    const first = await payment(m._id);
    await expect(payment(m._id, { clientId: first.clientId })).rejects.toMatchObject({
      code: 11000,
    });
  });

  it('recounts paidPaise from live payments only', async () => {
    const m = await membership();
    await payment(m._id, { amountPaise: 150000 });
    const voided = await payment(m._id, { amountPaise: 90000 });
    await payment(m._id, { amountPaise: 50000 });
    await Payment.updateOne({ _id: voided._id }, { $set: { voidedAt: new Date() } });
    expect(await livePaidPaise(m._id)).toBe(200000);
    expect(await syncPaidPaise(m._id)).toBe(200000);
    expect((await Membership.findById(m._id).lean())!.paidPaise).toBe(200000);
    await Payment.deleteMany({});
    expect(await syncPaidPaise(m._id)).toBe(0);
    expect((await Membership.findById(m._id).lean())!.paidPaise).toBe(0);
  });

  it('refuses a zero amount', async () => {
    const m = await membership();
    await expect(payment(m._id, { amountPaise: 0 })).rejects.toThrow();
  });
});

describe('catalog models', () => {
  const base = { createdBy: staff, updatedBy: staff };

  it('keeps mode names unique regardless of case', async () => {
    await Mode.create({ ...base, name: 'Gym', nameKey: 'gym', clientId: randomUUID() });
    await expect(
      Mode.create({ ...base, name: 'GYM', nameKey: 'gym', clientId: randomUUID() }),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('keeps plan names unique within a mode only', async () => {
    const [a, b] = [oid(), oid()];
    const plan = (modeId: Types.ObjectId, nameKey = '3 months') =>
      Plan.create({
        ...base,
        modeId,
        name: nameKey,
        nameKey,
        durationMonths: 3,
        feePaise: 1,
        clientId: randomUUID(),
      });
    await plan(a);
    await expect(plan(a)).rejects.toMatchObject({ code: 11000 });
    await expect(plan(b)).resolves.toBeTruthy();
    await expect(plan(a, '6 months')).resolves.toBeTruthy();
  });

  it('bounds plan duration and fee', async () => {
    const make = (over: object) =>
      Plan.create({
        ...base,
        modeId: oid(),
        name: 'X',
        nameKey: 'x',
        durationMonths: 3,
        feePaise: 1,
        clientId: randomUUID(),
        ...over,
      });
    await expect(make({ durationMonths: 25 })).rejects.toThrow();
    await expect(make({ durationMonths: 0 })).rejects.toThrow();
    await expect(make({ feePaise: 1_000_000_001 })).rejects.toThrow();
  });

  it('stores batches and offers', async () => {
    const batch = await Batch.create({
      ...base,
      modeId: oid(),
      name: 'Morning',
      days: [1, 2, 3],
      startTime: '06:00',
      endTime: '10:00',
      capacity: 60,
      clientId: randomUUID(),
    });
    expect(batch.trainerId).toBeNull();
    await expect(
      Batch.create({
        ...base,
        modeId: oid(),
        name: 'Bad',
        days: [1],
        startTime: '06:10',
        endTime: '10:00',
        capacity: 5,
        clientId: randomUUID(),
      }),
    ).rejects.toThrow();
    const offer = await Offer.create({
      ...base,
      name: 'NY',
      kind: 'percent',
      value: 10,
      validFrom: '2026-12-01',
      validTo: '2026-12-31',
      clientId: randomUUID(),
    });
    expect(offer.planIds).toEqual([]);
  });
});

describe('counters, assignments and settings', () => {
  it('increments a receipt counter atomically', async () => {
    await Counter.updateOne(
      { _id: 'receipt:2026-27' },
      { $setOnInsert: { seq: 0 } },
      { upsert: true },
    );
    const seqs = await Promise.all(
      Array.from({ length: 10 }, () =>
        Counter.findOneAndUpdate(
          { _id: 'receipt:2026-27' },
          { $inc: { seq: 1 } },
          { returnDocument: 'after' },
        ),
      ),
    );
    expect(seqs.map((c) => c!.seq).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('writes assignment rows with an open end', async () => {
    const row = await TrainerAssignment.create({
      memberId: oid(),
      trainerId: oid(),
      membershipId: oid(),
      from: '2026-12-01',
      reason: 'membership_start',
      by: staff,
      at: new Date(),
    });
    expect(row.to).toBeNull();
    await expect(
      TrainerAssignment.create({
        memberId: oid(),
        trainerId: oid(),
        membershipId: oid(),
        from: '2026-12-01',
        reason: 'other' as never,
        by: staff,
        at: new Date(),
      }),
    ).rejects.toThrow();
  });

  it('has one business settings document with a limit of 25 by default', async () => {
    const row = await BusinessSettings.create({});
    expect(row.trainerClientLimit).toBe(25);
    await expect(BusinessSettings.create({})).rejects.toMatchObject({ code: 11000 });
    await expect(
      BusinessSettings.create({ key: 'other', trainerClientLimit: 501 }),
    ).rejects.toThrow();
  });
});
