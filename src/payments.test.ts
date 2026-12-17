import { randomUUID } from 'node:crypto';
import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { livePaidPaise, Payment } from './models/payment';
import { AuditLog } from './models/audit-log';
import { Counter } from './models/counter';
import { Membership } from './models/membership';
import { createUser, loginAs } from './test/auth-helpers';
import {
  FIN_NOW,
  FIN_TODAY,
  clearFinance,
  newMember,
  pay,
  seedCatalog,
  sell,
  syncFinanceIndexes,
  type SeededCatalog,
} from './test/finance-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
let now = FIN_NOW;
const app = createApp({ env: testEnv(), clock: () => now });
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let memberAgent: Agent;
let cat: SeededCatalog;

beforeAll(async () => {
  await connectTestDb();
  await syncFinanceIndexes();
  for (const r of ['owner', 'admin', 'trainer', 'member'] as const) await createUser(r);
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  memberAgent = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  now = FIN_NOW;
  await clearFinance();
  await AuditLog.deleteMany({});
  cat = await seedCatalog();
});

const id = (x: { _id: unknown }) => String(x._id);

/** A Gym 3 month membership (4,000 rupees) for a fresh member. */
async function sold(over: Record<string, unknown> = {}, name?: string) {
  const m = await newMember(name);
  const res = await sell(admin, { memberId: id(m), planId: id(cat.plans.gym3), ...over });
  expect(res.status).toBe(201);
  return res.body.membership as { id: string; member: { id: string } };
}

describe('POST /admin/memberships/:id/payments (FIN-05)', () => {
  it('records a payment with the next receipt number and updates the balance', async () => {
    const ms = await sold();
    const a = await pay(admin, ms.id, {
      amountPaise: 150000,
      method: 'upi',
      reference: '412345678901',
    });
    expect(a.status).toBe(201);
    expect(a.body.payment).toMatchObject({
      receiptNo: 'BOSS/2026-27/000001',
      membershipId: ms.id,
      amountPaise: 150000,
      method: 'upi',
      reference: '412345678901',
      receivedOn: FIN_TODAY,
      recordedBy: { firstName: 'admin', role: 'admin' },
      voided: false,
      voidReason: null,
    });
    expect(a.body.membership).toMatchObject({ paidPaise: 150000, balancePaise: 250000 });
    const b = await pay(owner, ms.id, { amountPaise: 250000 });
    expect(b.body.payment.receiptNo).toBe('BOSS/2026-27/000002');
    expect(b.body.membership).toMatchObject({ paidPaise: 400000, balancePaise: 0 });
  });

  it('stops at the balance, counting an amount paid before the app', async () => {
    const ms = await sold();
    const over = await pay(admin, ms.id, { amountPaise: 400001 });
    expect([over.status, over.body.error.code, over.body.error.balancePaise]).toEqual([
      409,
      'overpayment',
      400000,
    ]);
    expect((await pay(admin, ms.id, { amountPaise: 400000 })).status).toBe(201);
    const none = await pay(admin, ms.id, { amountPaise: 1 });
    expect([none.status, none.body.error.code]).toEqual([409, 'overpayment']);
    expect(await Counter.findOne({}).lean()).toMatchObject({ seq: 1 }); // the refused ones used no number

    const m = await newMember();
    const migrated = await sell(owner, {
      memberId: id(m),
      planId: id(cat.plans.gym3),
      source: 'migrated',
      startDate: '2026-12-01',
      soldOn: '2026-12-01',
      priorPaidPaise: 300000,
    });
    const tooMuch = await pay(admin, migrated.body.membership.id, { amountPaise: 100001 });
    expect(tooMuch.body.error).toMatchObject({ code: 'overpayment', balancePaise: 100000 });
    expect((await pay(admin, migrated.body.membership.id, { amountPaise: 100000 })).status).toBe(
      201,
    );
  });

  it('refuses a UPI id or a phone number as the reference, and keeps a transaction id', async () => {
    const ms = await sold();
    for (const reference of ['rahul98@upi', '9876543210', '+919876543210', '98765 43210']) {
      const res = await pay(admin, ms.id, { reference });
      expect([res.status, res.body.error.code], reference).toEqual([400, 'reference_not_allowed']);
    }
    for (const reference of ['8821', 'UTR-12345', '412345678901', null]) {
      const res = await pay(admin, ms.id, { reference, amountPaise: 1000 });
      expect(res.status, String(reference)).toBe(201);
    }
    expect(await Payment.countDocuments()).toBe(4);
  });

  it('accepts a received date from 30 days ago to today only', async () => {
    const ms = await sold({ startDate: '2026-11-17', soldOn: '2026-11-17' });
    const ok = async (receivedOn: string) =>
      (await pay(admin, ms.id, { receivedOn, amountPaise: 1000 })).status;
    expect(await ok('2026-11-17')).toBe(201);
    expect(await ok('2026-12-17')).toBe(201);
    const early = await pay(admin, ms.id, { receivedOn: '2026-11-16' });
    expect([early.status, early.body.error.code]).toEqual([400, 'payment_date_invalid']);
    const future = await pay(admin, ms.id, { receivedOn: '2026-12-18' });
    expect([future.status, future.body.error.code]).toEqual([400, 'payment_date_invalid']);
  });

  it('replays by clientId: 200, the same receipt, nothing new written', async () => {
    const ms = await sold();
    const clientId = randomUUID();
    const a = await pay(admin, ms.id, { clientId });
    const b = await pay(admin, ms.id, { clientId });
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.body.payment.id).toBe(a.body.payment.id);
    expect(await Payment.countDocuments()).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'payment.record' })).toBe(1);
    expect((await Counter.findOne({}).lean())!.seq).toBe(1);
    expect(b.body.membership.paidPaise).toBe(100000);
  });

  it('gives 20 parallel payments 20 distinct, consecutive receipt numbers', async () => {
    const ms = await Promise.all(Array.from({ length: 5 }, () => sold()));
    const calls = Array.from({ length: 20 }, (_, i) =>
      pay(i % 2 ? owner : admin, ms[i % 5]!.id, { amountPaise: 1000 + i }),
    );
    const results = await Promise.all(calls);
    expect(results.map((r) => r.status)).toEqual(Array(20).fill(201));
    const numbers = results.map((r) => r.body.payment.receiptNo as string).sort();
    expect(new Set(numbers).size).toBe(20);
    expect(numbers).toEqual(
      Array.from({ length: 20 }, (_, i) => `BOSS/2026-27/${String(i + 1).padStart(6, '0')}`),
    );
    for (const m of ms) {
      expect(await livePaidPaise(m.id)).toBe((await Membership.findById(m.id).lean())!.paidPaise);
    }
  }, 60_000);

  it('collapses 5 parallel copies of one request into one payment', async () => {
    const ms = await sold();
    const clientId = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => pay(admin, ms.id, { clientId })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(await Payment.countDocuments()).toBe(1);
  });

  it('restarts the numbers on 1 April for the new financial year', async () => {
    const ms = await sold({ startDate: '2027-03-30', soldOn: '2026-12-17' });
    expect((await pay(admin, ms.id, { amountPaise: 1000 })).body.payment.receiptNo).toBe(
      'BOSS/2026-27/000001',
    );
    now = new Date('2027-03-31T19:00:00Z'); // 00:30 IST on 1 April 2027
    const next = await pay(admin, ms.id, { amountPaise: 1000, receivedOn: '2027-04-01' });
    expect(next.body.payment.receiptNo).toBe('BOSS/2027-28/000001');
    now = new Date('2027-03-31T18:00:00Z'); // 23:30 IST on 31 March
    const before = await pay(admin, ms.id, { amountPaise: 1000, receivedOn: '2027-03-31' });
    expect(before.body.payment.receiptNo).toBe('BOSS/2026-27/000002');
  });

  it('refuses a void or missing membership, and trainers and members', async () => {
    const ms = await sold();
    for (const agent of [trainer, memberAgent]) expect((await pay(agent, ms.id)).status).toBe(403);
    const missing = await pay(admin, '64b000000000000000000000');
    expect([missing.status, missing.body.error.code]).toEqual([404, 'membership_not_found']);
    expect((await pay(admin, 'nope')).body.error.code).toBe('membership_not_found');
    await send(owner, 'post', `/api/admin/memberships/${ms.id}/void`, { reason: 'wrong' });
    const voided = await pay(admin, ms.id);
    expect([voided.status, voided.body.error.code]).toEqual([409, 'membership_void']);
  });

  it('audits ids, the amount and the method only', async () => {
    const ms = await sold();
    await pay(admin, ms.id, {
      amountPaise: 123400,
      method: 'bank_transfer',
      reference: 'UTR998877',
    });
    const row = await AuditLog.findOne({ action: 'payment.record' }).lean();
    expect(row!.after).toEqual({
      membershipId: ms.id,
      amountPaise: 123400,
      method: 'bank_transfer',
    });
    expect(JSON.stringify(row)).not.toContain('UTR998877');
  });
});

describe('POST /admin/payments/:id/void (FIN-06)', () => {
  it('is owner only, needs a reason, keeps the row and restores the balance', async () => {
    const ms = await sold();
    const p = await pay(admin, ms.id, { amountPaise: 400000 });
    const pid = p.body.payment.id;
    for (const agent of [admin, trainer, memberAgent]) {
      expect(
        (await send(agent, 'post', `/api/admin/payments/${pid}/void`, { reason: 'x' })).status,
      ).toBe(403);
    }
    expect((await send(owner, 'post', `/api/admin/payments/${pid}/void`, {})).body.error.code).toBe(
      'validation_error',
    );
    const res = await send(owner, 'post', `/api/admin/payments/${pid}/void`, {
      reason: 'Cash not received',
    });
    expect(res.status).toBe(200);
    expect(res.body.payment).toMatchObject({
      receiptNo: 'BOSS/2026-27/000001',
      voided: true,
      voidReason: 'Cash not received',
    });
    expect(res.body.membership).toMatchObject({ paidPaise: 0, balancePaise: 400000 });
    expect(await Payment.countDocuments()).toBe(1);
    const again = await send(owner, 'post', `/api/admin/payments/${pid}/void`, { reason: 'again' });
    expect([again.status, again.body.error.code]).toEqual([409, 'already_void']);
    const missing = await send(owner, 'post', '/api/admin/payments/64b000000000000000000000/void', {
      reason: 'x',
    });
    expect(missing.body.error.code).toBe('payment_not_found');
    // The balance is payable again, and the next receipt does not reuse the number.
    const next = await pay(admin, ms.id, { amountPaise: 400000 });
    expect(next.body.payment.receiptNo).toBe('BOSS/2026-27/000002');
    const audit = await AuditLog.findOne({ action: 'payment.void' }).lean();
    expect(audit!.after).toEqual({ membershipId: ms.id, amountPaise: 400000 });
    expect(JSON.stringify(audit)).not.toContain('Cash not received');
  });

  it('keeps paidPaise equal to a recount after any mix of records and voids', async () => {
    const ms = await sold();
    const a = await pay(admin, ms.id, { amountPaise: 100000 });
    const b = await pay(admin, ms.id, { amountPaise: 50000 });
    await pay(admin, ms.id, { amountPaise: 25000 });
    await send(owner, 'post', `/api/admin/payments/${a.body.payment.id}/void`, { reason: 'x' });
    await pay(admin, ms.id, { amountPaise: 75000 });
    await send(owner, 'post', `/api/admin/payments/${b.body.payment.id}/void`, { reason: 'y' });
    const stored = (await Membership.findById(ms.id).lean())!.paidPaise;
    expect(stored).toBe(100000);
    expect(stored).toBe(await livePaidPaise(ms.id));
  });
});

describe('GET /admin/payments (FIN-05)', () => {
  async function ledger() {
    const a = await sold({ startDate: '2026-12-01', soldOn: '2026-12-01' });
    const b = await sold({ startDate: '2026-12-01', soldOn: '2026-12-01' });
    await pay(admin, a.id, { amountPaise: 100000, receivedOn: '2026-12-10' });
    const voided = await pay(admin, a.id, { amountPaise: 50000, receivedOn: '2026-12-12' });
    await pay(owner, b.id, { amountPaise: 200000, receivedOn: '2026-12-17' });
    await pay(admin, b.id, { amountPaise: 30000, receivedOn: '2026-12-17' });
    await send(owner, 'post', `/api/admin/payments/${voided.body.payment.id}/void`, {
      reason: 'x',
    });
  }

  it('gives the owner a range with a total that skips voids', async () => {
    await ledger();
    const res = await owner.get('/api/admin/payments?from=2026-12-01&to=2026-12-17');
    expect(res.status).toBe(200);
    expect(res.body.payments).toHaveLength(4);
    expect(res.body.totalPaise).toBe(330000);
    expect(res.body.payments[0].receivedOn).toBe('2026-12-17');
    expect(res.body.payments.map((p: { receivedOn: string }) => p.receivedOn)).toEqual([
      '2026-12-17',
      '2026-12-17',
      '2026-12-12',
      '2026-12-10',
    ]);
    expect(res.body.payments[2]).toMatchObject({
      voided: true,
      member: { firstName: expect.any(String) },
    });
    expect(res.body.nextCursor).toBeNull();
    const narrow = await owner.get('/api/admin/payments?from=2026-12-11&to=2026-12-16');
    expect(narrow.body.payments).toHaveLength(1);
    expect(narrow.body.totalPaise).toBe(0);
  });

  it('defaults the owner to the last 30 days and the admin to today', async () => {
    await ledger();
    expect((await owner.get('/api/admin/payments')).body.payments).toHaveLength(4);
    const today = await admin.get('/api/admin/payments');
    expect(today.body.payments).toHaveLength(2);
    expect(today.body.totalPaise).toBe(230000);
    expect((await admin.get(`/api/admin/payments?from=${FIN_TODAY}&to=${FIN_TODAY}`)).status).toBe(
      200,
    );
  });

  it('refuses an admin outside today, and any reversed or huge range', async () => {
    const past = await admin.get('/api/admin/payments?from=2026-12-01&to=2026-12-17');
    expect([past.status, past.body.error.code]).toEqual([403, 'range_not_allowed']);
    expect((await admin.get('/api/admin/payments?from=2026-12-10')).status).toBe(403);
    for (const q of ['from=2026-12-17&to=2026-12-01', 'from=2024-01-01&to=2026-12-17']) {
      const res = await owner.get(`/api/admin/payments?${q}`);
      expect([res.status, res.body.error.code], q).toEqual([400, 'range_invalid']);
    }
    expect((await trainer.get('/api/admin/payments')).status).toBe(403);
    expect((await memberAgent.get('/api/admin/payments')).status).toBe(403);
  });

  it('pages 20 at a time with no gaps or repeats', async () => {
    const ms = await sold();
    for (let i = 0; i < 25; i++) {
      await pay(admin, ms.id, {
        amountPaise: 1000,
        receivedOn: i < 10 ? '2026-12-16' : '2026-12-17',
      });
    }
    const first = await owner.get('/api/admin/payments');
    expect(first.body.payments).toHaveLength(20);
    expect(first.body.nextCursor).toBeTruthy();
    const second = await owner.get(`/api/admin/payments?cursor=${first.body.nextCursor}`);
    expect(second.body.payments).toHaveLength(5);
    expect(second.body.nextCursor).toBeNull();
    const all = [...first.body.payments, ...second.body.payments].map((p: { id: string }) => p.id);
    expect(new Set(all).size).toBe(25);
    expect(first.body.totalPaise).toBe(25000);
    expect((await owner.get('/api/admin/payments?cursor=junk')).body.error.code).toBe(
      'invalid_cursor',
    );
  });
});

describe('GET /admin/payments/:id/receipt (FIN-05)', () => {
  it('returns the receipt, with the paid-to-date at that payment', async () => {
    const ms = await sold({}, 'Aarav');
    const a = await pay(admin, ms.id, { amountPaise: 150000, method: 'cash' });
    const b = await pay(owner, ms.id, { amountPaise: 100000, method: 'card', reference: '4421' });
    const first = await admin.get(`/api/admin/payments/${a.body.payment.id}/receipt`);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      receiptNo: 'BOSS/2026-27/000001',
      receivedOn: FIN_TODAY,
      amountPaise: 150000,
      method: 'cash',
      reference: null,
      member: { firstName: 'Aarav' },
      plan: { name: 'Gym 3 months', modeName: 'Gym' },
      period: { startDate: FIN_TODAY, endDate: '2027-03-16' },
      pricePaise: 400000,
      paidToDatePaise: 150000,
      balancePaise: 250000,
      recordedBy: { firstName: 'admin' },
      voided: false,
    });
    const second = await owner.get(`/api/admin/payments/${b.body.payment.id}/receipt`);
    expect(second.body).toMatchObject({
      paidToDatePaise: 250000,
      balancePaise: 150000,
      reference: '4421',
      recordedBy: { firstName: 'owner' },
    });
    await send(owner, 'post', `/api/admin/payments/${b.body.payment.id}/void`, { reason: 'x' });
    expect((await owner.get(`/api/admin/payments/${b.body.payment.id}/receipt`)).body.voided).toBe(
      true,
    );
  });

  it('orders payments recorded in the same millisecond by receipt number', async () => {
    const ms = await sold();
    const ids: string[] = [];
    for (const amountPaise of [100000, 50000, 25000]) {
      ids.push((await pay(admin, ms.id, { amountPaise })).body.payment.id);
    }
    // The raw driver: mongoose keeps createdAt immutable.
    await Payment.collection.updateMany({}, { $set: { createdAt: FIN_NOW } });
    const paidToDate = [];
    for (const p of ids) {
      const r = (await admin.get(`/api/admin/payments/${p}/receipt`)).body;
      paidToDate.push([r.receiptNo, r.paidToDatePaise, r.balancePaise]);
    }
    expect(paidToDate).toEqual([
      ['BOSS/2026-27/000001', 100000, 300000],
      ['BOSS/2026-27/000002', 150000, 250000],
      ['BOSS/2026-27/000003', 175000, 225000],
    ]);
  });

  it('is for owner and admin, and 404 for an unknown id', async () => {
    const ms = await sold();
    const p = await pay(admin, ms.id);
    const url = `/api/admin/payments/${p.body.payment.id}/receipt`;
    expect((await trainer.get(url)).status).toBe(403);
    expect((await memberAgent.get(url)).status).toBe(403);
    const missing = await admin.get('/api/admin/payments/64b000000000000000000000/receipt');
    expect([missing.status, missing.body.error.code]).toEqual([404, 'payment_not_found']);
  });
});
