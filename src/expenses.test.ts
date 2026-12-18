import { randomUUID } from 'node:crypto';
import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { createApp } from './app';
import { MONEY_MAX_PAISE, expensesPageSchema } from './contract';
import { AuditLog } from './models/audit-log';
import { Expense } from './models/expense';
import { createUser, loginAs } from './test/auth-helpers';
import { FIN_NOW, FIN_TODAY, clearFinance, syncFinanceIndexes } from './test/finance-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
const creator = new Types.ObjectId();
let now = FIN_NOW;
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
  await AuditLog.deleteMany({});
});

const spend = (agent: Agent, over: Record<string, unknown> = {}) =>
  send(agent, 'post', '/api/admin/expenses', {
    clientId: randomUUID(),
    date: FIN_TODAY,
    category: 'rent',
    amountPaise: 6000000,
    ...over,
  });

describe('POST /admin/expenses (FIN-14)', () => {
  it('records an expense and audits the category and amount only', async () => {
    const res = await spend(owner, { note: 'Landlord, December', date: '2026-12-01' });
    expect(res.status).toBe(201);
    expect(res.body.expense).toMatchObject({
      date: '2026-12-01',
      category: 'rent',
      amountPaise: 6000000,
      note: 'Landlord, December',
      channel: null,
      campaign: null,
      recordedBy: { firstName: 'owner', role: 'owner' },
      voided: false,
      voidReason: null,
    });
    const rows = await AuditLog.find({ action: 'expense.create' }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      entity: 'expense',
      after: { category: 'rent', amountPaise: 6000000 },
    });
    expect(JSON.stringify(rows[0])).not.toContain('Landlord');
  });

  it('is idempotent on the client id: a replay answers 200 with the same row and no second audit', async () => {
    const clientId = randomUUID();
    const first = await spend(owner, { clientId });
    const again = await spend(owner, { clientId, amountPaise: 1 });
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.body.expense.id).toBe(first.body.expense.id);
    expect(again.body.expense.amountPaise).toBe(6000000);
    expect(await Expense.countDocuments()).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'expense.create' })).toBe(1);
  });

  it('marketing carries a channel and a campaign; no channel is stored as other', async () => {
    const meta = await spend(owner, {
      category: 'marketing',
      channel: 'meta_ads',
      campaign: '  New Year Transformation ',
      amountPaise: 1200000,
    });
    expect(meta.status).toBe(201);
    expect(meta.body.expense).toMatchObject({
      category: 'marketing',
      channel: 'meta_ads',
      campaign: 'New Year Transformation',
    });
    expect(await Expense.findById(meta.body.expense.id).lean()).toMatchObject({
      campaignKey: 'new year transformation',
    });
    const plain = await spend(owner, { category: 'marketing', amountPaise: 50000 });
    expect(plain.body.expense).toMatchObject({ channel: 'other', campaign: null });
  });

  it('refuses a channel or a campaign on any other category (400 channel_not_allowed)', async () => {
    for (const extra of [{ channel: 'meta_ads' }, { campaign: 'Pilates Launch' }]) {
      const res = await spend(owner, { category: 'utilities', ...extra });
      expect([res.status, res.body.error.code]).toEqual([400, 'channel_not_allowed']);
    }
    // Null and blank values are no channel and no campaign.
    expect((await spend(owner, { channel: null, campaign: '   ' })).status).toBe(201);
    expect(await Expense.countDocuments()).toBe(1);
  });

  it('refuses a future date, by IST day, and accepts any past day', async () => {
    const tomorrow = await spend(owner, { date: '2026-12-18' });
    expect([tomorrow.status, tomorrow.body.error.code]).toEqual([400, 'date_invalid']);
    // 23:59:59 IST on 17 Dec is 18:29:59Z; one second later it is 18 Dec in India.
    now = new Date('2026-12-17T18:29:59Z');
    expect((await spend(owner, { date: '2026-12-18' })).status).toBe(400);
    now = new Date('2026-12-17T18:30:00Z');
    expect((await spend(owner, { date: '2026-12-18' })).status).toBe(201);
    expect((await spend(owner, { date: '2025-04-01' })).status).toBe(201);
  });

  it('takes whole positive rupee-paise only', async () => {
    for (const amountPaise of [0, -5, 10.5, '100', MONEY_MAX_PAISE + 1]) {
      const res = await spend(owner, { amountPaise });
      expect([res.status, res.body.error.code], String(amountPaise)).toEqual([
        400,
        'validation_error',
      ]);
    }
    expect((await spend(owner, { amountPaise: MONEY_MAX_PAISE })).status).toBe(201);
    for (const bad of [{ category: 'food' }, { channel: 'tv' }, { date: '17-12-2026' }]) {
      expect((await spend(owner, bad)).status).toBe(400);
    }
    expect(await Expense.countDocuments()).toBe(1);
  });

  it('only the owner: admin, trainer and member are refused, and nothing is written (anonymous is in the RBAC matrix)', async () => {
    for (const agent of [admin, trainer, member]) {
      expect((await spend(agent)).status).toBe(403);
    }
    expect(await Expense.countDocuments()).toBe(0);
  });
});

describe('GET /admin/expenses (FIN-14)', () => {
  const day = (date: string, over: Record<string, unknown> = {}) => spend(owner, { date, ...over });

  it('lists one IST month, newest first, with the live total', async () => {
    now = new Date('2027-02-10T06:00:00Z');
    await day('2026-11-30', { amountPaise: 111 });
    await day('2026-12-01', { amountPaise: 6000000 });
    await day('2026-12-17', { category: 'utilities', amountPaise: 450000 });
    await day('2026-12-31', { category: 'other', amountPaise: 999 });
    await day('2027-01-01', { amountPaise: 222 });
    const res = await owner.get('/api/admin/expenses?month=2026-12');
    expect(res.status).toBe(200);
    expectParsed(res.body);
    expect(res.body.expenses.map((e: { date: string }) => e.date)).toEqual([
      '2026-12-31',
      '2026-12-17',
      '2026-12-01',
    ]);
    expect(res.body.totalPaise).toBe(6000000 + 450000 + 999);
    expect(res.body.nextCursor).toBeNull();
    const nov = await owner.get('/api/admin/expenses?month=2026-11');
    expect(nov.body.totalPaise).toBe(111);
    const empty = await owner.get('/api/admin/expenses?month=2026-10');
    expect(empty.body).toEqual({ expenses: [], totalPaise: 0, nextCursor: null });
  });

  it('filters by category', async () => {
    await day('2026-12-01');
    await day('2026-12-02', { category: 'utilities', amountPaise: 700 });
    const res = await owner.get('/api/admin/expenses?month=2026-12&category=utilities');
    expect(res.body.expenses).toHaveLength(1);
    expect(res.body.totalPaise).toBe(700);
    expect((await owner.get('/api/admin/expenses?month=2026-12&category=food')).status).toBe(400);
  });

  it('pages 50 at a time and the total covers every page', async () => {
    await Expense.insertMany(
      Array.from({ length: 55 }, (_, i) => ({
        date: `2026-12-${String((i % 28) + 1).padStart(2, '0')}`,
        category: 'other',
        amountPaise: 100,
        recordedBy: creator,
        clientId: `bulk-${i}`,
      })),
    );
    const first = await owner.get('/api/admin/expenses?month=2026-12');
    expect(first.body.expenses).toHaveLength(50);
    expect(first.body.totalPaise).toBe(5500);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const second = await owner.get(
      `/api/admin/expenses?month=2026-12&cursor=${first.body.nextCursor}`,
    );
    expect(second.body.expenses).toHaveLength(5);
    expect(second.body.nextCursor).toBeNull();
    const ids = [...first.body.expenses, ...second.body.expenses].map((e: { id: string }) => e.id);
    expect(new Set(ids).size).toBe(55);
    expect((await owner.get('/api/admin/expenses?month=2026-12&cursor=zzz')).status).toBe(400);
  });

  it('needs a valid month', async () => {
    for (const q of ['', '?month=2026-13', '?month=2026-1', '?month=December']) {
      expect((await owner.get(`/api/admin/expenses${q}`)).status, q).toBe(400);
    }
  });

  it('is owner only', async () => {
    await day('2026-12-01');
    for (const agent of [admin, trainer, member]) {
      expect((await agent.get('/api/admin/expenses?month=2026-12')).status).toBe(403);
    }
  });
});

describe('POST /admin/expenses/:id/void (FIN-14)', () => {
  it('voids with a reason: the row stays, marked, and leaves the total', async () => {
    const keep = await spend(owner, { amountPaise: 1000 });
    const gone = await spend(owner, { amountPaise: 5000, note: 'Wrong month' });
    const res = await send(owner, 'post', `/api/admin/expenses/${gone.body.expense.id}/void`, {
      reason: 'Entered twice',
    });
    expect(res.status).toBe(200);
    expect(res.body.expense).toMatchObject({ voided: true, voidReason: 'Entered twice' });
    const list = await owner.get('/api/admin/expenses?month=2026-12');
    expect(list.body.expenses).toHaveLength(2);
    expect(list.body.totalPaise).toBe(1000);
    expect(
      list.body.expenses.find((e: { id: string }) => e.id === keep.body.expense.id).voided,
    ).toBe(false);
    const rows = await AuditLog.find({ action: 'expense.void' }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ after: { category: 'rent', amountPaise: 5000 } });
    expect(JSON.stringify(rows[0])).not.toMatch(/Entered twice|Wrong month/);
  });

  it('needs a reason, and refuses a second void, an unknown id and a bad id', async () => {
    const e = await spend(owner);
    const path = `/api/admin/expenses/${e.body.expense.id}/void`;
    expect((await send(owner, 'post', path, {})).status).toBe(400);
    expect((await send(owner, 'post', path, { reason: '   ' })).status).toBe(400);
    expect((await send(owner, 'post', path, { reason: 'Mistake' })).status).toBe(200);
    const again = await send(owner, 'post', path, { reason: 'Mistake' });
    expect([again.status, again.body.error.code]).toEqual([409, 'already_void']);
    const unknown = await send(owner, 'post', '/api/admin/expenses/64b000000000000000000000/void', {
      reason: 'x',
    });
    expect([unknown.status, unknown.body.error.code]).toEqual([404, 'expense_not_found']);
    expect(
      (await send(owner, 'post', '/api/admin/expenses/nope/void', { reason: 'x' })).status,
    ).toBe(404);
    expect(await AuditLog.countDocuments({ action: 'expense.void' })).toBe(1);
  });

  it('is owner only', async () => {
    const e = await spend(owner);
    for (const agent of [admin, trainer, member]) {
      const res = await send(agent, 'post', `/api/admin/expenses/${e.body.expense.id}/void`, {
        reason: 'x',
      });
      expect(res.status).toBe(403);
    }
    expect((await Expense.findById(e.body.expense.id).lean())?.voidedAt).toBeNull();
  });
});

function expectParsed(body: unknown) {
  expect(expensesPageSchema.safeParse(body).success).toBe(true);
}
