import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { AuditLog } from './models/audit-log';
import { assertNoPersonalData } from './test/assert-no-phone';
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
const app = createApp({ env: testEnv(), clock: () => FIN_NOW });
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let cat: SeededCatalog;

beforeAll(async () => {
  await connectTestDb();
  await syncFinanceIndexes();
  for (const r of ['owner', 'admin', 'trainer'] as const) await createUser(r);
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
});
afterAll(closeTestDb);
beforeEach(async () => {
  await clearFinance();
  await AuditLog.deleteMany({});
  cat = await seedCatalog();
});

const id = (x: { _id: unknown }) => String(x._id);

async function member(name: string) {
  const m = await newMember(name);
  return { m, agent: await loginAs(app, 'member', m.email) };
}

describe('GET /members/me/membership (FIN-08)', () => {
  it('shows the current membership with the plan, trainer first name, batch and money', async () => {
    const { m, agent } = await member('Aarav');
    await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym3),
      batchId: id(cat.batches.morning),
      offerId: id(cat.offers.newYear),
    });
    const res = await agent.get('/api/members/me/membership');
    expect(res.status).toBe(200);
    expect(res.body.current).toMatchObject({
      plan: { name: 'Gym 3 months', modeName: 'Gym', durationMonths: 3 },
      startDate: FIN_TODAY,
      endDate: '2027-03-16',
      state: 'active',
      renewal: null,
      daysLeft: 89,
      batchLabel: 'Morning floor 06:00–10:00',
      trainer: { firstName: 'Rahul' },
      offer: { name: 'New Year 10%' },
      feePaise: 400000,
      discountPaise: 40000,
      pricePaise: 360000,
      paidPaise: 0,
      balancePaise: 360000,
    });
    expect(res.body.upcoming).toBeNull();
    expect(res.body.history).toEqual([]);
    expect(res.body.trainer).toEqual({ firstName: 'Rahul' });
    expect(res.body.batchLabel).toBe('Morning floor 06:00–10:00');
    expect(JSON.stringify(res.body)).not.toMatch(
      /phone|email|soldBy|clientId|note|"id":"[0-9a-f]{24}","role"/,
    );
  });

  it('splits current, upcoming and history, and leaves out voided ones', async () => {
    const { m, agent } = await member('Diya');
    const old = await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym1),
      startDate: '2026-11-17',
      soldOn: '2026-11-17',
    });
    await sell(admin, { memberId: id(m), planId: id(cat.plans.gym1), startDate: '2026-12-17' });
    await sell(admin, { memberId: id(m), planId: id(cat.plans.gym1), startDate: '2027-01-17' });
    const voided = await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym1),
      startDate: '2027-03-17',
    });
    await send(owner, 'post', `/api/admin/memberships/${voided.body.membership.id}/void`, {
      reason: 'x',
    });
    const res = await agent.get('/api/members/me/membership');
    expect(res.body.current.startDate).toBe('2026-12-17');
    expect(res.body.upcoming.startDate).toBe('2027-01-17');
    expect(res.body.history.map((h: { id: string }) => h.id)).toEqual([old.body.membership.id]);
    expect(res.body.history[0].state).toBe('expired');
  });

  it('shows a membership that is due so the app can say so (the data, not a banner)', async () => {
    const { m, agent } = await member('Meera');
    await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym1),
      startDate: '2026-11-25',
      soldOn: '2026-11-25',
    });
    const res = await agent.get('/api/members/me/membership');
    expect(res.body.current).toMatchObject({ state: 'active', renewal: 'due', daysLeft: 7 });
  });

  it('is empty for a member with nothing, and staff get 403', async () => {
    const { agent } = await member('Ishaan');
    expect((await agent.get('/api/members/me/membership')).body).toEqual({
      current: null,
      upcoming: null,
      history: [],
      trainer: null,
      batchLabel: null,
    });
    for (const staff of [owner, admin, trainer]) {
      expect((await staff.get('/api/members/me/membership')).status).toBe(403);
    }
  });

  it('never shows another member their data', async () => {
    const a = await member('Kabir');
    const b = await member('Rohan');
    await sell(admin, { memberId: id(a.m), planId: id(cat.plans.gym3) });
    const res = await b.agent.get('/api/members/me/membership');
    expect(res.body.current).toBeNull();
  });
});

describe('GET /members/me/payments and receipts (FIN-08)', () => {
  it('lists only their own payments with the plan name, and returns their receipt', async () => {
    const a = await member('Aarav');
    const b = await member('Kabir');
    const ma = await sell(admin, { memberId: id(a.m), planId: id(cat.plans.gym3) });
    const mb = await sell(admin, { memberId: id(b.m), planId: id(cat.plans.gym3) });
    const pa = await pay(admin, ma.body.membership.id, {
      amountPaise: 150000,
      method: 'upi',
      reference: '4421',
    });
    const pb = await pay(admin, mb.body.membership.id, { amountPaise: 99000 });
    const list = await a.agent.get('/api/members/me/payments');
    expect(list.status).toBe(200);
    expect(list.body.payments).toEqual([
      {
        id: pa.body.payment.id,
        receiptNo: 'BOSS/2026-27/000001',
        amountPaise: 150000,
        method: 'upi',
        reference: '4421',
        receivedOn: FIN_TODAY,
        planName: 'Gym 3 months',
        voided: false,
      },
    ]);
    const receipt = await a.agent.get(`/api/members/me/payments/${pa.body.payment.id}/receipt`);
    expect(receipt.status).toBe(200);
    expect(receipt.body).toMatchObject({
      receiptNo: 'BOSS/2026-27/000001',
      member: { firstName: 'Aarav' },
      paidToDatePaise: 150000,
      balancePaise: 250000,
    });
    assertNoPersonalData(list.body, { path: 'payments', extraKeys: ['memberId'] });
    // Another member's receipt, an unknown id and a malformed id are all the same 404.
    for (const url of [
      `/api/members/me/payments/${pb.body.payment.id}/receipt`,
      '/api/members/me/payments/64b000000000000000000000/receipt',
      '/api/members/me/payments/nope/receipt',
    ]) {
      const res = await a.agent.get(url);
      expect([res.status, res.body.error.code], url).toEqual([404, 'payment_not_found']);
    }
  });

  it('shows a voided payment as voided, and staff get 403', async () => {
    const a = await member('Aarav');
    const ms = await sell(admin, { memberId: id(a.m), planId: id(cat.plans.gym3) });
    const p = await pay(admin, ms.body.membership.id);
    await send(owner, 'post', `/api/admin/payments/${p.body.payment.id}/void`, { reason: 'x' });
    const list = await a.agent.get('/api/members/me/payments');
    expect(list.body.payments[0]).toMatchObject({ voided: true, receiptNo: 'BOSS/2026-27/000001' });
    expect(JSON.stringify(list.body)).not.toContain('"x"');
    for (const staff of [owner, admin, trainer]) {
      expect((await staff.get('/api/members/me/payments')).status).toBe(403);
      expect(
        (await staff.get(`/api/members/me/payments/${p.body.payment.id}/receipt`)).status,
      ).toBe(403);
    }
  });
});
