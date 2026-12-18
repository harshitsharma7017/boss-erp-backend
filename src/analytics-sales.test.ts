import { Types } from 'mongoose';
import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { salesReportSchema, type SalesReport } from './contract';
import { createUser, loginAs } from './test/auth-helpers';
import {
  FIN_NOW,
  clearFinance,
  insertMembership,
  insertPayment,
  newMember,
  syncFinanceIndexes,
} from './test/finance-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';

type Agent = ReturnType<typeof request.agent>;
let now = FIN_NOW; // 11:30 IST on 2026-12-17
const app = createApp({ env: testEnv(), clock: () => now });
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
});

const report = async (from: string, to: string) => {
  const res = await owner.get(`/api/admin/analytics/sales?from=${from}&to=${to}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(salesReportSchema.safeParse(res.body).success).toBe(true);
  return res.body as SalesReport;
};

const offerA = new Types.ObjectId();
const offerB = new Types.ObjectId();
const snap = (months: number, feePaise: number, name = `Gym ${months} months`) => ({
  planId: new Types.ObjectId(),
  name,
  modeId: new Types.ObjectId(),
  modeName: 'Gym',
  durationMonths: months,
  feePaise,
});
const offer = (id: Types.ObjectId, name: string, kind: 'flat' | 'percent', value: number) => ({
  offerId: id,
  name,
  kind,
  value,
});

/**
 * The sales fixture, in paise, today 2026-12-17. Seven members, one membership each.
 * S1 Oct 5  new      Gym 3M   fee 4,000 no offer              price 4,000   paid 4,000
 * S2 Oct 20 new      Gym 12M  fee 12,000 "Flat 500" (A)       price 11,500  paid 6,000 (discount 500)
 * S3 Nov 3  renewal  Gym 3M   fee 4,000 "Ten percent" (B)     price 3,600   paid 3,600 (discount 400)
 * S4 Nov 15 new      VOID: never counts
 * S5 Nov 10 MIGRATED price 1,500: not a sale
 * S6 Dec 2  new      Pilates 3M fee 8,000 "Ten percent" (B)   price 7,200   paid 0     (discount 800)
 * S7 Dec 10 renewal  Gym 12M  fee 12,000 no offer             price 12,000  paid 12,000
 */
async function salesFixture() {
  const [a, b, c, d, e, f, g] = await Promise.all(
    'ABCDEFG'.split('').map((n) => newMember(`Sale${n}`)),
  );
  const id = (u: { _id: unknown }) => String(u._id);
  const mk = (u: { _id: unknown }, soldOn: string, over: Record<string, unknown>, paid = 0) =>
    insertMembership(id(u), '2027-03-01', { soldOn, ...over }).then(async (m) => {
      if (paid) await insertPayment(m.id, id(u), { amountPaise: paid, receivedOn: soldOn });
      return m;
    });
  await mk(a!, '2026-10-05', { plan: snap(3, 400000), pricePaise: 400000 }, 400000);
  await mk(
    b!,
    '2026-10-20',
    {
      plan: snap(12, 1200000),
      offer: offer(offerA, 'Flat 500', 'flat', 50000),
      discountPaise: 50000,
      pricePaise: 1150000,
    },
    600000,
  );
  await mk(
    c!,
    '2026-11-03',
    {
      kind: 'renewal',
      plan: snap(3, 400000),
      offer: offer(offerB, 'Ten percent', 'percent', 10),
      discountPaise: 40000,
      pricePaise: 360000,
    },
    360000,
  );
  await mk(d!, '2026-11-15', {
    pricePaise: 999999,
    voidedAt: new Date('2026-11-16T05:00:00Z'),
    offer: offer(offerB, 'Ten percent', 'percent', 10),
    discountPaise: 99999,
  });
  await mk(e!, '2026-11-10', { source: 'migrated', pricePaise: 150000, priorPaidPaise: 100000 });
  await mk(f!, '2026-12-02', {
    plan: snap(3, 800000, 'Pilates 3 months'),
    offer: offer(offerB, 'Ten percent', 'percent', 10),
    discountPaise: 80000,
    pricePaise: 720000,
  });
  await mk(
    g!,
    '2026-12-10',
    { kind: 'renewal', plan: snap(12, 1200000), pricePaise: 1200000 },
    1200000,
  );
}

describe('GET /admin/analytics/sales: months (ANA-04)', () => {
  it('counts new and renewal sales, billed and discount by IST month, with voided and migrated left out', async () => {
    await salesFixture();
    const r = await report('2026-09', '2026-12');
    expect(r.months).toEqual([
      {
        month: '2026-09',
        newCount: 0,
        renewalCount: 0,
        billedPaise: 0,
        discountPaise: 0,
        partial: false,
      },
      {
        month: '2026-10',
        newCount: 2,
        renewalCount: 0,
        billedPaise: 1550000,
        discountPaise: 50000,
        partial: false,
      },
      {
        month: '2026-11',
        newCount: 0,
        renewalCount: 1,
        billedPaise: 360000,
        discountPaise: 40000,
        partial: false,
      },
      {
        month: '2026-12',
        newCount: 1,
        renewalCount: 1,
        billedPaise: 1920000,
        discountPaise: 80000,
        partial: true,
      },
    ]);
    expect(r.totals).toMatchObject({
      newCount: 3,
      renewalCount: 2,
      billedPaise: 3830000,
      discountPaise: 170000,
    });
    expect([r.from, r.to, r.currentMonth]).toEqual(['2026-09', '2026-12', '2026-12']);
  });

  it('puts a sale in its IST month: a membership sold on the 31st is that month, whatever time it was typed in', async () => {
    const [u] = [await newMember('Edge')];
    await insertMembership(String(u._id), '2027-03-01', {
      soldOn: '2026-10-31',
      pricePaise: 400000,
    });
    await insertMembership(String(u._id), '2027-03-02', {
      soldOn: '2026-11-01',
      pricePaise: 100000,
    });
    const r = await report('2026-10', '2026-11');
    expect(r.months.map((m) => [m.month, m.newCount, m.billedPaise])).toEqual([
      ['2026-10', 1, 400000],
      ['2026-11', 1, 100000],
    ]);
  });

  it('returns zeros, not nulls or NaN, for a month with nothing', async () => {
    const r = await report('2026-12', '2026-12');
    expect(r.months[0]).toMatchObject({ newCount: 0, renewalCount: 0, billedPaise: 0 });
    expect(r.offers).toEqual([]);
    expect(r.conversion[0]).toMatchObject({ ended: 0, rate: null });
    expect(r.totals.conversion).toEqual({ ended: 0, toYear: 0, rate: null });
  });
});

describe('GET /admin/analytics/sales: offers (ANA-05)', () => {
  it('gives count, gross, discount, net and collected per offer, plus No offer last', async () => {
    await salesFixture();
    const r = await report('2026-10', '2026-12');
    expect(r.offers).toEqual([
      {
        offerId: String(offerB),
        name: 'Ten percent',
        count: 2, // S3 and S6; the voided S4 is out
        grossPaise: 1200000,
        discountPaise: 120000,
        netPaise: 1080000,
        collectedPaise: 360000,
      },
      {
        offerId: String(offerA),
        name: 'Flat 500',
        count: 1,
        grossPaise: 1200000,
        discountPaise: 50000,
        netPaise: 1150000,
        collectedPaise: 600000,
      },
      {
        offerId: null,
        name: 'No offer',
        count: 2,
        grossPaise: 1600000,
        discountPaise: 0,
        netPaise: 1600000,
        collectedPaise: 1600000,
      },
    ]);
    // Every sale is in exactly one row: the rows add up to the monthly totals.
    expect(r.offers.reduce((n, o) => n + o.count, 0)).toBe(
      r.totals.newCount + r.totals.renewalCount,
    );
    expect(r.offers.reduce((n, o) => n + o.netPaise, 0)).toBe(r.totals.billedPaise);
    expect(r.offers.reduce((n, o) => n + o.discountPaise, 0)).toBe(r.totals.discountPaise);
  });

  it('counts only the months asked for, and collected ignores a voided payment', async () => {
    await salesFixture();
    const r = await report('2026-11', '2026-11');
    expect(r.offers.map((o) => [o.name, o.count])).toEqual([['Ten percent', 1]]);
    const [u] = [await newMember('Voided')];
    const m = await insertMembership(String(u._id), '2027-03-01', {
      soldOn: '2026-11-20',
      pricePaise: 400000,
      offer: offer(offerA, 'Flat 500', 'flat', 50000),
      discountPaise: 50000,
    });
    await insertPayment(m.id, String(u._id), { amountPaise: 100000, receivedOn: '2026-11-20' });
    await insertPayment(m.id, String(u._id), {
      amountPaise: 200000,
      receivedOn: '2026-11-21',
      voidedAt: new Date('2026-11-22T05:00:00Z'),
    });
    const after = await report('2026-11', '2026-11');
    expect(after.offers.find((o) => o.offerId === String(offerA))?.collectedPaise).toBe(100000);
  });
});

describe('GET /admin/analytics/sales: 3-month to 1-year conversion (ANA-06)', () => {
  /**
   * Every row is a 3-month Gym membership unless noted; "into" is its live renewal.
   * Oct:  C1 ends 10-10 into 12M | C2 10-20 into 1M | C3 10-25 none | C4 10-28 MIGRATED into 12M |
   *       C5 10-29 VOID | C6 10-30 whose renewal was voided | plus a 6-month ending 10-12 (not a cohort)
   * Nov:  C7 ends 11-20 none (27 days ago: can still renew)
   * Dec:  C8 ends 12-16 with a 12M queued early | C9 ends today | C10 ends 12-31 (still running)
   */
  async function conversionFixture() {
    const mem = async (name: string, endDate: string, over: Record<string, unknown> = {}) => {
      const u = await newMember(name);
      const m = await insertMembership(String(u._id), endDate, over);
      return { u, m };
    };
    const renew = (
      u: { _id: unknown },
      from: { id: string },
      months: number,
      over: Record<string, unknown> = {},
    ) =>
      insertMembership(String(u._id), '2027-12-31', {
        kind: 'renewal',
        previousMembershipId: from.id,
        plan: snap(months, 1200000),
        ...over,
      });
    const c1 = await mem('C1', '2026-10-10');
    await renew(c1.u, c1.m, 12);
    const c2 = await mem('C2', '2026-10-20');
    await renew(c2.u, c2.m, 1);
    await mem('C3', '2026-10-25');
    const c4 = await mem('C4', '2026-10-28', { source: 'migrated' });
    await renew(c4.u, c4.m, 12);
    const c5 = await mem('C5', '2026-10-29', { voidedAt: new Date('2026-11-01T05:00:00Z') });
    await renew(c5.u, c5.m, 12); // a renewal of a voided membership does not revive it
    const c6 = await mem('C6', '2026-10-30');
    await renew(c6.u, c6.m, 12, { voidedAt: new Date('2026-11-05T05:00:00Z') });
    await mem('Six', '2026-10-12', { plan: snap(6, 700000) });
    await mem('C7', '2026-11-20');
    const c8 = await mem('C8', '2026-12-16');
    await renew(c8.u, c8.m, 12, { startDate: '2026-12-17' });
    await mem('C9', '2026-12-17');
    await mem('C10', '2026-12-31');
  }

  it('counts toYear, toOther and notRenewed by the month the 3-month term ended', async () => {
    await conversionFixture();
    const r = await report('2026-10', '2026-12');
    expect(r.conversion).toEqual([
      {
        month: '2026-10',
        ended: 5,
        toYear: 2,
        toOther: 1,
        notRenewed: 2,
        pending: 0,
        rate: 0.4,
        partial: false,
      },
      {
        month: '2026-11',
        ended: 1,
        toYear: 0,
        toOther: 0,
        notRenewed: 1,
        pending: 1,
        rate: 0,
        partial: false,
      },
      {
        month: '2026-12',
        ended: 1,
        toYear: 1,
        toOther: 0,
        notRenewed: 0,
        pending: 0,
        rate: 1,
        partial: true,
      },
    ]);
    expect(r.totals.conversion).toEqual({ ended: 7, toYear: 3, rate: 3 / 7 });
  });

  it('keeps the rule in step with the clock: a membership that ends today starts counting tomorrow', async () => {
    await conversionFixture();
    now = new Date('2026-12-17T20:00:00Z'); // 01:30 IST on the 18th
    const r = await report('2026-12', '2026-12');
    expect(r.conversion[0]).toMatchObject({ ended: 2, toYear: 1, notRenewed: 1, pending: 1 });
  });

  it('follows the seeded example: a 3-month Pilates renewed into 12 months converts, a lapsed 3-month does not', async () => {
    const diya = await newMember('Diya');
    const first = await insertMembership(String(diya._id), '2026-09-08', {
      plan: snap(3, 800000, 'Pilates 3 months'),
    });
    await insertMembership(String(diya._id), '2027-09-08', {
      kind: 'renewal',
      previousMembershipId: first.id,
      plan: snap(12, 2800000, 'Pilates 12 months'),
    });
    const rohan = await newMember('Rohan');
    await insertMembership(String(rohan._id), '2026-11-07', {});
    const r = await report('2026-09', '2026-11');
    expect(r.conversion.map((c) => [c.month, c.ended, c.toYear, c.notRenewed])).toEqual([
      ['2026-09', 1, 1, 0],
      ['2026-10', 0, 0, 0],
      ['2026-11', 1, 0, 1],
    ]);
  });
});

describe('GET /admin/analytics/sales: access and range (X-01)', () => {
  it('is owner only: admin, trainer and member get 403, anonymous 401', async () => {
    const path = '/api/admin/analytics/sales?from=2026-12&to=2026-12';
    for (const a of [admin, trainer, member]) expect((await a.get(path)).status).toBe(403);
    const { default: supertest } = await import('supertest');
    expect((await supertest(app).get(path)).status).toBe(401);
    expect((await owner.get(path)).status).toBe(200);
  });

  it('rejects a bad range with 400', async () => {
    const bad = async (q: string) =>
      (await owner.get(`/api/admin/analytics/sales?${q}`)).body.error.code;
    expect(await bad('from=2026-12&to=2027-01')).toBe('range_invalid'); // past the current month
    expect(await bad('from=2026-12&to=2026-11')).toBe('range_invalid'); // backwards
    expect(await bad('from=2024-01&to=2026-01')).toBe('range_invalid'); // more than 24 months
    expect(await bad('from=2026-1&to=2026-12')).toBe('validation_error');
    expect(await bad('from=2026-12')).toBe('validation_error');
  });
});
