import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { KPI_KEYS, kpiTargetsSchema, kpisSchema, type KpiTile } from './contract';
import { AuditLog } from './models/audit-log';
import { CheckIn } from './models/check-in';
import { KpiTarget } from './models/kpi-target';
import { LeadMonthStat } from './models/lead-month-stat';
import { createUser, loginAs } from './test/auth-helpers';
import { seedCheckIns, syncCheckInIndexes } from './test/checkin-helpers';
import {
  FIN_NOW,
  clearFinance,
  insertMembership,
  insertPayment,
  newMember,
  syncFinanceIndexes,
} from './test/finance-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';
import { clearTeam, syncTeamIndexes } from './test/team-helpers';

type Agent = ReturnType<typeof request.agent>;
let now = FIN_NOW; // 11:30 IST on 2026-12-17: day 17 of 31
const app = createApp({ env: testEnv(), clock: () => now });
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let member: Agent;

beforeAll(async () => {
  await connectTestDb();
  await syncFinanceIndexes();
  await syncTeamIndexes();
  await syncCheckInIndexes();
  for (const r of ['owner', 'admin', 'trainer', 'member'] as const) await createUser(r);
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  member = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  now = FIN_NOW;
  await Promise.all([
    clearFinance(),
    clearTeam(),
    CheckIn.deleteMany({}),
    LeadMonthStat.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
});

const kpis = async (query = '') => {
  const res = await owner.get(`/api/admin/analytics/kpis${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(kpisSchema.safeParse(res.body).success).toBe(true);
  return res.body as { month: string; tiles: KpiTile[] };
};
const tile = (k: { tiles: KpiTile[] }, key: (typeof KPI_KEYS)[number]) =>
  k.tiles.find((t) => t.kpi === key)!;
const putTargets = (targets: Record<string, number | null>, month = '2026-12') =>
  send(owner, 'put', '/api/admin/kpi-targets', { month, targets });

/**
 * A December with known figures (today is the 17th):
 * revenue 450,000 paise; 3 new members; 3 ended, 1 renewed; 5 active; 20 check-ins in 17 days;
 * 8 leads, 2 enrolled; 1,300,000 billed, 400,000 collected.
 */
async function seedDecember() {
  const [m1, m2, m3, m4, m5, m6, m7, m8, m9] = await Promise.all(
    ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'].map((n) => newMember(`Kpi${n}`)),
  );
  const id = (m: { _id: unknown }) => String(m._id);
  const sale = { source: 'sale', kind: 'new', pricePaise: 400000 };
  const A = await insertMembership(id(m1!), '2027-03-02', {
    ...sale,
    startDate: '2026-12-03',
    soldOn: '2026-12-03',
  });
  const B = await insertMembership(id(m2!), '2027-03-09', {
    ...sale,
    startDate: '2026-12-10',
    soldOn: '2026-12-10',
  });
  const D1 = await insertMembership(id(m3!), '2026-12-05'); // ended, renewed by C
  const C = await insertMembership(id(m3!), '2027-03-05', {
    kind: 'renewal',
    previousMembershipId: D1._id,
    pricePaise: 100000,
    startDate: '2026-12-06',
    soldOn: '2026-12-12',
  });
  const D2 = await insertMembership(id(m4!), '2026-12-08'); // ended, not renewed
  await insertMembership(id(m5!), '2026-12-16'); // ended yesterday: counts
  await insertMembership(id(m6!), '2026-12-17'); // ends today: not ended, still active
  await insertMembership(id(m7!), '2026-12-02', { voidedAt: new Date('2026-12-03T00:00:00Z') });
  // Sold on the 15th, starts on the 20th: a new member, not yet active.
  await insertMembership(id(m8!), '2027-03-19', {
    ...sale,
    startDate: '2026-12-20',
    soldOn: '2026-12-15',
  });
  // Recorded from before the app: active and billed-free, never a new member or a sale.
  await insertMembership(id(m9!), '2027-01-03', {
    source: 'migrated',
    kind: 'new',
    soldOn: '2026-12-04',
    startDate: '2026-10-05',
  });

  await insertPayment(String(A._id), id(m1!), { amountPaise: 300000, receivedOn: '2026-12-03' });
  await insertPayment(String(B._id), id(m2!), {
    amountPaise: 400000,
    receivedOn: '2026-12-11',
    voidedAt: new Date('2026-12-12T00:00:00Z'),
  });
  await insertPayment(String(C._id), id(m3!), { amountPaise: 100000, receivedOn: '2026-12-12' });
  // An old membership paid this month counts as revenue but not as a collection on December's sales.
  await insertPayment(String(D2._id), id(m4!), { amountPaise: 50000, receivedOn: '2026-12-01' });
  await insertPayment(String(D2._id), id(m4!), { amountPaise: 70000, receivedOn: '2026-11-30' });

  const days = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => `2026-12-${String(from + i).padStart(2, '0')}`);
  await seedCheckIns(m1!._id, [...days(1, 10), '2026-11-30', '2026-12-18']); // 10 + Nov + tomorrow
  await seedCheckIns(m2!._id, days(8, 17));
  await CheckIn.create({
    memberId: m3!._id,
    date: '2026-12-05',
    at: new Date('2026-12-05T03:30:00Z'),
    voidedAt: new Date('2026-12-06T00:00:00Z'),
  });

  await LeadMonthStat.insertMany([
    { month: '2026-12', source: 'walk_in', campaignKey: '', created: 5, enrolled: 1 },
    {
      month: '2026-12',
      source: 'meta_ads',
      campaignKey: 'ny',
      campaign: 'NY',
      created: 3,
      enrolled: 1,
    },
    { month: '2026-11', source: 'walk_in', campaignKey: '', created: 10, enrolled: 5 },
  ]);
}

describe('GET /admin/analytics/kpis (ANA-12)', () => {
  it('is owner only', async () => {
    for (const agent of [admin, trainer, member]) {
      expect((await agent.get('/api/admin/analytics/kpis')).status).toBe(403);
    }
  });

  it('computes every KPI from the fixture month, in order, against no targets', async () => {
    await seedDecember();
    const k = await kpis();
    expect(k.month).toBe('2026-12');
    expect(k.tiles.map((t) => t.kpi)).toEqual([...KPI_KEYS]);
    const actual = Object.fromEntries(k.tiles.map((t) => [t.kpi, t.actual]));
    expect(actual).toEqual({
      revenue: 450000, // the voided payment and the November one are out
      new_members: 3, // A, B and the one sold on the 15th; not the renewal, not the migrated one
      renewal_rate: 33.3, // ended D1, D2, E (not the one ending today, not the voided one); D1 renewed
      active_members: 5, // A, B, the renewal C, the one ending today, the migrated one
      avg_daily_checkins: 1.2, // 20 live check-ins on 17 days (not Nov, not tomorrow, not the void)
      lead_conversion: 25, // 2 of 8 in December, all sources; November is out
      collection_rate: 30.8, // 400,000 of 1,300,000 billed on December's sales
    });
    for (const t of k.tiles) {
      expect(t.status).toBe('no_target');
      expect(t.target).toBeNull();
      expect(t.elapsedFraction).toBeCloseTo(17 / 31, 10);
    }
    expect(tile(k, 'revenue').unit).toBe('paise');
    expect(tile(k, 'avg_daily_checkins').unit).toBe('per_day');
    expect(tile(k, 'renewal_rate').unit).toBe('percent');
  });

  it('judges revenue and new members by pace and the rest against the target', async () => {
    await seedDecember();
    expect(
      (
        await putTargets({
          revenue: 900000, // pace 493,548: 450,000 is behind
          new_members: 5, // pace 2.74: 3 is on track
          renewal_rate: 30, // 33.3 meets it
          active_members: 6, // 5 is behind, however far into the month
          avg_daily_checkins: 1.2, // 1.2 meets 1.2
          collection_rate: 31, // 30.8 misses 31
        })
      ).status,
    ).toBe(200);
    const k = await kpis();
    const status = Object.fromEntries(k.tiles.map((t) => [t.kpi, t.status]));
    expect(status).toEqual({
      revenue: 'behind',
      new_members: 'on_track',
      renewal_rate: 'on_track',
      active_members: 'behind',
      avg_daily_checkins: 'on_track',
      lead_conversion: 'no_target',
      collection_rate: 'behind',
    });
    expect(tile(k, 'revenue').target).toBe(900000);
    // Halfway through the month a lower target flips revenue to on track.
    await putTargets({ revenue: 800000 });
    expect(tile(await kpis(), 'revenue').status).toBe('on_track'); // 450,000 >= 800,000 x 17/31
  });

  it('shows a rate with nothing behind it as null and no data, never 0', async () => {
    await putTargets({
      renewal_rate: 80,
      lead_conversion: 20,
      collection_rate: 90,
      revenue: 100000,
    });
    const k = await kpis();
    for (const key of ['renewal_rate', 'lead_conversion', 'collection_rate'] as const) {
      expect(tile(k, key)).toMatchObject({ actual: null, status: 'no_data' });
    }
    expect(tile(k, 'revenue')).toMatchObject({ actual: 0, status: 'behind' });
    expect(tile(k, 'active_members')).toMatchObject({ actual: 0, status: 'no_target' });
  });

  it('reads a past month in full: pace is the whole target, and today is not counted twice', async () => {
    await seedDecember();
    await putTargets({ revenue: 70000 }, '2026-11');
    const k = await kpis('?month=2026-11');
    expect(k.month).toBe('2026-11');
    expect(tile(k, 'revenue')).toMatchObject({
      actual: 70000,
      status: 'on_track',
      elapsedFraction: 1,
    });
    expect(tile(k, 'lead_conversion').actual).toBe(50);
    expect(tile(k, 'avg_daily_checkins').actual).toBe(0); // one check-in over 30 days
    await putTargets({ revenue: 70001 }, '2026-11');
    expect(tile(await kpis('?month=2026-11'), 'revenue').status).toBe('behind');
  });

  it('refuses a future month and a bad month', async () => {
    const future = await owner.get('/api/admin/analytics/kpis?month=2027-01');
    expect([future.status, future.body.error.code]).toEqual([400, 'range_invalid']);
    expect((await owner.get('/api/admin/analytics/kpis?month=2026-13')).status).toBe(400);
  });

  it('follows the IST month: 23:59 on 31 December is still December, 00:01 is January', async () => {
    await seedDecember();
    now = new Date('2026-12-31T18:29:00Z');
    const dec = await kpis();
    expect(dec.month).toBe('2026-12');
    expect(tile(dec, 'revenue').elapsedFraction).toBe(1);
    expect(tile(dec, 'avg_daily_checkins').actual).toBe(0.7); // 21 (the one dated the 18th counts by then) on 31 days
    now = new Date('2026-12-31T18:31:00Z');
    const jan = await kpis();
    expect(jan.month).toBe('2027-01');
    expect(tile(jan, 'revenue').actual).toBe(0);
    expect(tile(jan, 'avg_daily_checkins').actual).toBe(0);
    expect(tile(jan, 'revenue').elapsedFraction).toBeCloseTo(1 / 31, 10);
  });

  it('counts a payment received at 23:59 IST on the last day in that month', async () => {
    now = new Date('2026-12-31T18:29:00Z');
    const m = await newMember('Late');
    const ms = await insertMembership(String(m._id), '2027-03-30');
    await insertPayment(String(ms._id), String(m._id), {
      amountPaise: 123400,
      receivedOn: '2026-12-31',
    });
    expect(tile(await kpis(), 'revenue').actual).toBe(123400);
    expect(tile(await kpis('?month=2026-11'), 'revenue').actual).toBe(0);
  });
});

describe('GET and PUT /admin/kpi-targets (ANA-11)', () => {
  it('is owner only, for reading and writing', async () => {
    for (const agent of [admin, trainer, member]) {
      expect((await agent.get('/api/admin/kpi-targets')).status).toBe(403);
      expect(
        (
          await send(agent, 'put', '/api/admin/kpi-targets', {
            month: '2026-12',
            targets: { revenue: 1 },
          })
        ).status,
      ).toBe(403);
    }
    expect((await send(owner, 'put', '/api/admin/kpi-targets', {})).status).toBe(400);
  });

  it('lists every KPI with null for the ones with no target, for the current month by default', async () => {
    const res = await owner.get('/api/admin/kpi-targets');
    expect(res.status).toBe(200);
    expect(kpiTargetsSchema.safeParse(res.body).success).toBe(true);
    expect(res.body.month).toBe('2026-12');
    expect(Object.keys(res.body.targets)).toEqual([...KPI_KEYS]);
    expect(Object.values(res.body.targets).every((v) => v === null)).toBe(true);
  });

  it('sets, changes, clears and leaves alone, per month', async () => {
    const first = await putTargets({
      revenue: 20000000,
      avg_daily_checkins: 12.5,
      renewal_rate: 0,
    });
    expect(first.status).toBe(200);
    expect(first.body.targets).toMatchObject({
      revenue: 20000000,
      avg_daily_checkins: 12.5,
      renewal_rate: 0,
      new_members: null,
    });
    const second = await putTargets({ revenue: 25000000, avg_daily_checkins: null });
    expect(second.body.targets).toMatchObject({
      revenue: 25000000,
      avg_daily_checkins: null,
      renewal_rate: 0, // not sent: unchanged
    });
    expect(await KpiTarget.countDocuments({ month: '2026-12' })).toBe(2);
    // Another month is separate.
    await putTargets({ revenue: 1 }, '2027-01');
    expect((await owner.get('/api/admin/kpi-targets?month=2027-01')).body.targets.revenue).toBe(1);
    expect((await owner.get('/api/admin/kpi-targets')).body.targets.revenue).toBe(25000000);
    // Putting the same thing twice changes nothing.
    await putTargets({ revenue: 25000000 });
    expect(await KpiTarget.countDocuments({ month: '2026-12' })).toBe(2);
  });

  it('holds each KPI to its bounds with 400 target_invalid, and writes nothing when one is bad', async () => {
    const bad: Record<string, number>[] = [
      { revenue: 0 },
      { revenue: 1000000001 },
      { revenue: 1.5 },
      { new_members: 10001 },
      { renewal_rate: 101 },
      { renewal_rate: 70.5 },
      { lead_conversion: -1 },
      { avg_daily_checkins: 12.55 },
      { avg_daily_checkins: 0.05 },
    ];
    for (const targets of bad) {
      const res = await putTargets({ active_members: 40, ...targets });
      expect([res.status, res.body.error.code], JSON.stringify(targets)).toEqual([
        400,
        'target_invalid',
      ]);
    }
    expect(await KpiTarget.countDocuments()).toBe(0);
    expect(await AuditLog.countDocuments({ action: 'kpi_target.update' })).toBe(0);
    // Bounds are inclusive at the edges.
    expect(
      (await putTargets({ renewal_rate: 100, collection_rate: 0, avg_daily_checkins: 0.1 })).status,
    ).toBe(200);
  });

  it('rejects an unknown KPI, a string, an empty set and a bad month', async () => {
    expect((await putTargets({ profit: 5 })).status).toBe(400);
    expect((await putTargets({ revenue: '5' as unknown as number })).status).toBe(400);
    expect((await putTargets({})).status).toBe(400);
    expect((await putTargets({ revenue: 5 }, '2026-1')).status).toBe(400);
  });

  it('allows planning three months ahead, not four (IST month)', async () => {
    expect((await putTargets({ revenue: 5 }, '2027-03')).status).toBe(200);
    const res = await putTargets({ revenue: 5 }, '2027-04');
    expect([res.status, res.body.error.code]).toEqual([400, 'target_invalid']);
    now = new Date('2026-12-31T18:31:00Z'); // 1 January in IST
    expect((await putTargets({ revenue: 5 }, '2027-04')).status).toBe(200);
  });

  it('audits the month and the KPI names only, never the values', async () => {
    await putTargets({ revenue: 98765432, new_members: 7 });
    await putTargets({ revenue: null });
    const rows = await AuditLog.find({ action: 'kpi_target.update' }).sort({ _id: 1 }).lean();
    expect(rows).toHaveLength(2);
    expect(rows[0]!.after).toEqual({ month: '2026-12', kpis: ['revenue', 'new_members'] });
    expect(rows[1]!.after).toEqual({ month: '2026-12', kpis: ['revenue'] });
    expect(JSON.stringify(rows)).not.toContain('98765432');
  });
});
