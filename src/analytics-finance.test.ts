import type request from 'supertest';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { EXPENSE_CATEGORIES, financeReportSchema, type FinanceReport } from './contract';
import { AuditLog } from './models/audit-log';
import { Expense } from './models/expense';
import { createUser, loginAs } from './test/auth-helpers';
import {
  FIN_NOW,
  clearFinance,
  insertMembership,
  insertPayment,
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
let now = FIN_NOW; // 11:30 IST on 2026-12-17
const app = createApp({ env: testEnv(), clock: () => now });
const spender = new Types.ObjectId();
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let member: Agent;

beforeAll(async () => {
  await connectTestDb();
  await syncFinanceIndexes();
  for (const r of ['owner', 'admin', 'trainer', 'member'] as const) await createUser(r);
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  member = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  now = FIN_NOW;
  await clearFinance();
  await AuditLog.deleteMany({});
});

let seq = 0;
const spend = (
  date: string,
  category: (typeof EXPENSE_CATEGORIES)[number],
  amountPaise: number,
  over: Record<string, unknown> = {},
) =>
  Expense.create({
    date,
    category,
    amountPaise,
    recordedBy: spender,
    clientId: `fx-${++seq}`,
    ...over,
  });

const report = async (from: string, to: string, agent: Agent = owner) => {
  const res = await agent.get(`/api/admin/analytics/finance?from=${from}&to=${to}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(financeReportSchema.safeParse(res.body).success).toBe(true);
  return res.body as FinanceReport;
};
const col = (r: FinanceReport, key: keyof FinanceReport['months'][number]) =>
  r.months.map((m) => m[key]);

/**
 * The fixture, in paise. Five members, today 2026-12-17.
 * M1 sale Oct 5, price 4,000: paid 1,500 on Oct 5, 1,000 on Nov 30 (23:59 month end), 500 on Dec 1;
 *    plus a 500 payment on Nov 11 that was voided.
 * M2 sale Nov 10, price 4,000, paid in full the same day.
 * M3 migrated (sold Sep 1), price 1,500 with 1,000 paid before the app; 200 paid on Dec 5.
 * M4 sale Dec 15, price 8,000, starts next month (Jan 5), nothing paid.
 * M5 sale Nov 20, price 9,999.99 and VOID.
 * Expenses: Oct rent 500; Nov rent 500 + Meta ads 1,000; Dec rent 500 + utilities 450 + a voided 7,777.
 */
async function fixture() {
  const [a, b, c, d, e] = await Promise.all(
    ['A', 'B', 'C', 'D', 'E'].map((n) => newMember(`Fx${n}`)),
  );
  const id = (u: { _id: unknown }) => String(u._id);
  const m1 = await insertMembership(id(a!), '2027-01-02', { soldOn: '2026-10-05' });
  const m2 = await insertMembership(id(b!), '2027-02-08', { soldOn: '2026-11-10' });
  const m3 = await insertMembership(id(c!), '2026-09-30', {
    source: 'migrated',
    soldOn: '2026-09-01',
    pricePaise: 150000,
    priorPaidPaise: 100000,
  });
  const m4 = await insertMembership(id(d!), '2027-04-04', {
    soldOn: '2026-12-15',
    startDate: '2027-01-05',
    pricePaise: 800000,
  });
  const m5 = await insertMembership(id(e!), '2027-02-19', {
    soldOn: '2026-11-20',
    pricePaise: 999999,
    voidedAt: new Date('2026-11-21T05:00:00Z'),
  });
  const p = (m: { id: string }, who: { _id: unknown }, amountPaise: number, receivedOn: string) =>
    insertPayment(m.id, id(who), { amountPaise, receivedOn });
  const paid = {
    oct: await p(m1, a!, 150000, '2026-10-05'),
    nov30: await p(m1, a!, 100000, '2026-11-30'),
    dec1: await p(m1, a!, 50000, '2026-12-01'),
    voided: await insertPayment(m1.id, id(a!), {
      amountPaise: 50000,
      receivedOn: '2026-11-11',
      voidedAt: new Date('2026-11-12T05:00:00Z'),
    }),
    full: await p(m2, b!, 400000, '2026-11-10'),
    dec5: await p(m3, c!, 20000, '2026-12-05'),
  };
  await spend('2026-10-01', 'rent', 50000);
  await spend('2026-11-01', 'rent', 50000);
  await spend('2026-11-30', 'marketing', 100000, { channel: 'meta_ads' });
  await spend('2026-12-01', 'rent', 50000);
  await spend('2026-12-17', 'utilities', 45000);
  await spend('2026-12-03', 'equipment', 777700, { voidedAt: new Date('2026-12-04T05:00:00Z') });
  return { m1, m2, m3, m4, m5, paid };
}

describe('GET /admin/analytics/finance (FIN-15)', () => {
  it('reports income, expenses, profit, billed and dues by IST month', async () => {
    await fixture();
    const r = await report('2026-08', '2026-12');
    expect(col(r, 'month')).toEqual(['2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    // Income: payments by receivedOn. The voided 500 and the 1,000 paid before the app never count.
    expect(col(r, 'incomePaise')).toEqual([0, 0, 150000, 500000, 70000]);
    expect(col(r, 'expensesPaise')).toEqual([0, 0, 50000, 150000, 95000]);
    expect(col(r, 'profitPaise')).toEqual([0, 0, 100000, 350000, -25000]);
    // Billed: live sales by soldOn. Not the migrated one (Sep) and not the void one (Nov).
    expect(col(r, 'billedPaise')).toEqual([0, 0, 400000, 400000, 800000]);
    // Dues at each month end; December is as of today.
    expect(col(r, 'duesOutstandingPaise')).toEqual([0, 50000, 300000, 200000, 930000]);
    expect(col(r, 'partial')).toEqual([false, false, false, false, true]);
    expect(r.currentMonth).toBe('2026-12');
    expect(r.totals).toEqual({
      incomePaise: 720000,
      expensesPaise: 295000,
      profitPaise: 425000,
      billedPaise: 1600000,
      closingDuesPaise: 930000,
    });
  });

  it('totals reconcile with the rows, categories sum to the month, and every number is integer paise', async () => {
    await fixture();
    const r = await report('2026-08', '2026-12');
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    expect(r.totals.incomePaise).toBe(sum(col(r, 'incomePaise') as number[]));
    expect(r.totals.expensesPaise).toBe(sum(col(r, 'expensesPaise') as number[]));
    expect(r.totals.profitPaise).toBe(r.totals.incomePaise - r.totals.expensesPaise);
    expect(r.totals.closingDuesPaise).toBe(r.months.at(-1)!.duesOutstandingPaise);
    for (const m of r.months) expect(m.profitPaise).toBe(m.incomePaise - m.expensesPaise);
    expect(r.byCategory.map((c) => c.category)).toEqual([...EXPENSE_CATEGORIES]);
    r.months.forEach((m, i) => {
      expect(sum(r.byCategory.map((c) => c.months[i]!))).toBe(m.expensesPaise);
    });
    expect(r.byCategory.find((c) => c.category === 'rent')).toMatchObject({
      months: [0, 0, 50000, 50000, 50000],
      totalPaise: 150000,
    });
    expect(r.byCategory.find((c) => c.category === 'marketing')?.months).toEqual([
      0, 0, 0, 100000, 0,
    ]);
    // The voided equipment expense is nowhere.
    expect(r.byCategory.find((c) => c.category === 'equipment')?.totalPaise).toBe(0);
    const nums: unknown[] = [];
    const walk = (v: unknown): void => {
      if (typeof v === 'number') nums.push(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(r);
    expect(nums.every((n) => Number.isInteger(n))).toBe(true);
  });

  it('shows months with no data as zeros, and a single month works', async () => {
    const empty = await report('2026-06', '2026-08');
    expect(empty.months).toHaveLength(3);
    expect(empty.months.every((m) => m.incomePaise === 0 && m.duesOutstandingPaise === 0)).toBe(
      true,
    );
    expect(empty.totals.profitPaise).toBe(0);
    await fixture();
    const one = await report('2026-11', '2026-11');
    expect(one.months).toHaveLength(1);
    expect(one.months[0]).toMatchObject({ month: '2026-11', incomePaise: 500000 });
  });

  it('puts a payment in the month it was received on, down to the last day (IST)', async () => {
    await fixture();
    const nov = await report('2026-11', '2026-11');
    // 2026-11-30 (1,000) is November; 2026-12-01 (500) is December.
    expect(nov.months[0]!.incomePaise).toBe(100000 + 400000);
    const dec = await report('2026-12', '2026-12');
    expect(dec.months[0]!.incomePaise).toBe(50000 + 20000);
  });

  it('dues: a payment voided later raises every month from its date and lowers that month income', async () => {
    const f = await fixture();
    const res = await send(owner, 'post', `/api/admin/payments/${f.paid.nov30.id}/void`, {
      reason: 'Bounced cheque',
    });
    expect(res.status).toBe(200);
    const r = await report('2026-09', '2026-12');
    expect(col(r, 'incomePaise')).toEqual([0, 150000, 400000, 70000]);
    // Oct end is unchanged (the payment was after it); Nov end and today owe the 1,000 again.
    expect(col(r, 'duesOutstandingPaise')).toEqual([50000, 300000, 300000, 1030000]);
  });

  it('dues: a membership voided later leaves billed and dues in every month from its sale', async () => {
    const f = await fixture();
    const res = await send(owner, 'post', `/api/admin/memberships/${f.m4.id}/void`, {
      reason: 'Sold by mistake',
    });
    expect(res.status).toBe(200);
    const r = await report('2026-11', '2026-12');
    expect(col(r, 'billedPaise')).toEqual([400000, 0]);
    expect(col(r, 'duesOutstandingPaise')).toEqual([200000, 130000]);
  });

  it('dues: a backdated payment lowers the dues of the month it was received in, and raises its income', async () => {
    const f = await fixture();
    const before = await report('2026-10', '2026-12');
    const res = await pay(admin, f.m1.id, { amountPaise: 60000, receivedOn: '2026-11-20' });
    expect(res.status).toBe(201);
    const after = await report('2026-10', '2026-12');
    expect(col(after, 'incomePaise')).toEqual([150000, 500000 + 60000, 70000]);
    // Oct end is before the payment; Nov end and today both owe 600 less.
    const dues = col(before, 'duesOutstandingPaise') as number[];
    expect(col(after, 'duesOutstandingPaise')).toEqual([
      dues[0],
      dues[1]! - 60000,
      dues[2]! - 60000,
    ]);
  });

  it('dues: a membership that starts next month is owed from the day it was sold', async () => {
    await fixture();
    const nov = await report('2026-11', '2026-11');
    const dec = await report('2026-12', '2026-12');
    // M4 (sold Dec 15, starts Jan 5) adds 8,000 to December; M1 paid 500 and M3 paid 200 in December.
    expect(dec.months[0]!.duesOutstandingPaise - nov.months[0]!.duesOutstandingPaise).toBe(
      800000 - 50000 - 20000,
    );
    expect(dec.months[0]!.billedPaise).toBe(800000);
  });

  it('dues: a migrated membership counts only what was unpaid, and is neither billed nor income', async () => {
    const f = await fixture();
    expect(f.m3.priorPaidPaise).toBe(100000);
    const sep = await report('2026-09', '2026-09');
    expect(sep.months[0]).toMatchObject({
      incomePaise: 0,
      billedPaise: 0,
      duesOutstandingPaise: 50000,
    });
  });

  it('shows a loss-making month as negative profit', async () => {
    await spend('2026-12-02', 'rent', 600000);
    const r = await report('2026-12', '2026-12');
    expect(r.months[0]).toMatchObject({
      incomePaise: 0,
      expensesPaise: 600000,
      profitPaise: -600000,
    });
    expect(r.totals.profitPaise).toBe(-600000);
  });

  it('follows the IST day at midnight: the current month changes at 00:00 IST, not UTC', async () => {
    await insertPayment(
      (
        await insertMembership(String((await newMember())._id), '2027-03-30', {
          soldOn: '2026-12-31',
        })
      ).id,
      String(new Types.ObjectId()),
      { amountPaise: 1000, receivedOn: '2026-12-31' },
    );
    now = new Date('2026-12-31T18:29:59Z'); // 23:59:59 IST, 31 Dec
    const dec = await report('2026-12', '2026-12');
    expect(dec).toMatchObject({ currentMonth: '2026-12' });
    expect(dec.months[0]).toMatchObject({ partial: true, incomePaise: 1000 });
    expect((await owner.get('/api/admin/analytics/finance?from=2026-12&to=2027-01')).status).toBe(
      400,
    );
    now = new Date('2026-12-31T18:30:00Z'); // 00:00 IST, 1 Jan
    const both = await report('2026-12', '2027-01');
    expect(both.currentMonth).toBe('2027-01');
    expect(col(both, 'partial')).toEqual([false, true]);
    expect(col(both, 'incomePaise')).toEqual([1000, 0]);
  });

  it('rolls over the financial year: March and April sit side by side, receipts restart', async () => {
    const cat: SeededCatalog = await seedCatalog();
    const buyer = await newMember('Fy');
    now = new Date('2027-03-31T18:29:00Z'); // 23:59 IST, 31 March
    const s = await sell(admin, {
      memberId: String(buyer._id),
      planId: String(cat.plans.gym3._id),
      startDate: '2027-03-31',
    });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    const march = await pay(admin, s.body.membership.id, {
      amountPaise: 100000,
      receivedOn: '2027-03-31',
    });
    now = new Date('2027-03-31T18:30:00Z'); // 00:00 IST, 1 April
    const april = await pay(admin, s.body.membership.id, {
      amountPaise: 50000,
      receivedOn: '2027-04-01',
    });
    expect(march.body.payment.receiptNo).toBe('BOSS/2026-27/000001');
    expect(april.body.payment.receiptNo).toBe('BOSS/2027-28/000001');
    await spend('2027-03-31', 'rent', 20000);
    await spend('2027-04-01', 'rent', 30000);
    now = new Date('2027-05-10T06:00:00Z');
    const r = await report('2027-02', '2027-05');
    expect(col(r, 'month')).toEqual(['2027-02', '2027-03', '2027-04', '2027-05']);
    expect(col(r, 'incomePaise')).toEqual([0, 100000, 50000, 0]);
    expect(col(r, 'expensesPaise')).toEqual([0, 20000, 30000, 0]);
    expect(col(r, 'billedPaise')).toEqual([0, 400000, 0, 0]);
    // 4,000 sold on 31 March: owed 3,000 at the end of March, 2,500 from April on.
    expect(col(r, 'duesOutstandingPaise')).toEqual([0, 300000, 250000, 250000]);
  });

  it('rejects a bad range: more than 24 months, backwards, future, or malformed', async () => {
    now = new Date('2028-06-01T06:00:00Z');
    expect((await report('2026-07', '2028-06')).months).toHaveLength(24);
    for (const q of [
      'from=2026-06&to=2028-06',
      'from=2026-12&to=2026-11',
      'from=2026-12&to=2028-07',
    ]) {
      const res = await owner.get(`/api/admin/analytics/finance?${q}`);
      expect([res.status, res.body.error.code], q).toEqual([400, 'range_invalid']);
    }
    for (const q of ['', 'from=2026-12', 'from=2026-13&to=2026-12', 'from=Dec&to=2026-12']) {
      const res = await owner.get(`/api/admin/analytics/finance?${q}`);
      expect([res.status, res.body.error.code], q).toEqual([400, 'validation_error']);
    }
  });

  it('is owner only: admin, trainer and member get 403', async () => {
    await fixture();
    for (const agent of [admin, trainer, member]) {
      const res = await agent.get('/api/admin/analytics/finance?from=2026-12&to=2026-12');
      expect(res.status).toBe(403);
      expect(JSON.stringify(res.body)).not.toMatch(/incomePaise|duesOutstanding/);
    }
  });
});
