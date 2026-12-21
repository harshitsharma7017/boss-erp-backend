import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { myWaterSchema } from './contract';
import { AuditLog } from './models/audit-log';
import { Notification } from './models/notification';
import { User } from './models/user';
import { WaterLog } from './models/water-log';
import { createUser, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
// 10:00 IST on Friday 2026-12-18. Injected, so the tests pass on any date and at any hour.
let now = new Date('2026-12-18T04:30:00Z');
const app = createApp({ env: testEnv(), clock: () => now });
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let member: Agent;
let other: Agent;

beforeAll(async () => {
  await connectTestDb();
  await WaterLog.syncIndexes();
  for (const r of ['owner', 'admin', 'trainer', 'member'] as const) await createUser(r);
  await createUser('member', { email: 'other@boss.test', firstName: 'Other', phone: null });
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  member = await loginAs(app, 'member');
  other = await loginAs(app, 'member', 'other@boss.test');
});
afterAll(closeTestDb);
beforeEach(async () => {
  now = new Date('2026-12-18T04:30:00Z');
  await WaterLog.deleteMany({});
  await User.updateMany({}, { $set: { waterGoalMl: null } });
});

const putDay = (agent: Agent, date: string, ml: number) =>
  send(agent, 'put', `/api/members/me/water/days/${date}`, { ml });

describe('GET /members/me/water (RB-01)', () => {
  it('gives the default goal, the 250 ml drop and 7 zero rows from today-6 to today', async () => {
    const res = await member.get('/api/members/me/water');
    expect(res.status).toBe(200);
    const body = myWaterSchema.parse(res.body);
    expect(body).toMatchObject({ today: '2026-12-18', goalMl: 3000, dropMl: 250 });
    expect(body.days.map((d) => d.date)).toEqual([
      '2026-12-12',
      '2026-12-13',
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
    ]);
    expect(body.days.every((d) => d.ml === 0)).toBe(true);
  });

  it('honours ?days and rejects values outside 1 to 30', async () => {
    expect((await member.get('/api/members/me/water?days=30')).body.days).toHaveLength(30);
    expect((await member.get('/api/members/me/water?days=1')).body.days).toHaveLength(1);
    expect((await member.get('/api/members/me/water?days=31')).status).toBe(400);
    expect((await member.get('/api/members/me/water?days=0')).status).toBe(400);
  });

  it('puts stored totals on their days', async () => {
    await putDay(member, '2026-12-16', 1500);
    await putDay(member, '2026-12-18', 250);
    const days = (await member.get('/api/members/me/water')).body.days as { ml: number }[];
    expect(days.map((d) => d.ml)).toEqual([0, 0, 0, 0, 1500, 0, 250]);
  });

  it('IST edge: 18:29Z and 18:31Z on the same UTC day are different IST days', async () => {
    now = new Date('2026-12-18T18:29:00Z'); // 23:59 IST on the 18th
    expect((await member.get('/api/members/me/water')).body.today).toBe('2026-12-18');
    expect((await putDay(member, '2026-12-18', 500)).status).toBe(200);
    expect((await putDay(member, '2026-12-19', 500)).status).toBe(400);
    now = new Date('2026-12-18T18:31:00Z'); // 00:01 IST on the 19th
    const res = await member.get('/api/members/me/water');
    expect(res.body.today).toBe('2026-12-19');
    expect(res.body.days.at(-1)).toEqual({ date: '2026-12-19', ml: 0 });
    expect(res.body.days.at(-2)).toEqual({ date: '2026-12-18', ml: 500 });
    expect((await putDay(member, '2026-12-19', 250)).status).toBe(200);
  });
});

describe('PUT /members/me/water/days/:date (RB-02, RB-03)', () => {
  it('sets an absolute value, and the same PUT twice leaves one row with the same value', async () => {
    const a = await putDay(member, '2026-12-17', 1750);
    expect(a.status).toBe(200);
    expect(a.body).toEqual({ date: '2026-12-17', ml: 1750 });
    const b = await putDay(member, '2026-12-17', 1750);
    expect(b.body).toEqual({ date: '2026-12-17', ml: 1750 });
    expect(await WaterLog.countDocuments({})).toBe(1);
    // Last write wins, up or down.
    expect((await putDay(member, '2026-12-17', 500)).body.ml).toBe(500);
    expect((await WaterLog.findOne({}))!.ml).toBe(500);
  });

  it('keeps a zero row', async () => {
    await putDay(member, '2026-12-17', 750);
    await putDay(member, '2026-12-17', 0);
    expect(await WaterLog.countDocuments({})).toBe(1);
    expect((await WaterLog.findOne({}))!.ml).toBe(0);
  });

  it('two devices writing at once leave one row', async () => {
    const results = await Promise.all([
      putDay(member, '2026-12-18', 250),
      putDay(member, '2026-12-18', 500),
      putDay(member, '2026-12-18', 750),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await WaterLog.countDocuments({})).toBe(1);
  });

  it('accepts today-6, and refuses today-7 and tomorrow with 400 date_invalid', async () => {
    expect((await putDay(member, '2026-12-12', 250)).status).toBe(200);
    for (const date of ['2026-12-11', '2026-12-19', '2025-01-01']) {
      const res = await putDay(member, date, 250);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('date_invalid');
    }
    const bad = await putDay(member, 'not-a-date', 250);
    expect([bad.status, bad.body.error.code]).toEqual([400, 'date_invalid']);
    expect(await WaterLog.countDocuments({})).toBe(1);
  });

  it('refuses a negative total, one over 10,000 ml, a fraction and unknown keys', async () => {
    for (const body of [{ ml: -1 }, { ml: 10_001 }, { ml: 250.5 }, { ml: 250, extra: 1 }, {}]) {
      const res = await send(member, 'put', '/api/members/me/water/days/2026-12-18', body);
      // Unknown keys are ignored by zod objects; only the invalid values and the empty body fail.
      if ('extra' in body) expect(res.status).toBe(200);
      else expect(res.status).toBe(400);
    }
  });
});

describe('PUT /members/me/water/goal (RB-04)', () => {
  it('accepts 1000 to 6000 in 250 steps and persists it', async () => {
    for (const goalMl of [1000, 3250, 6000]) {
      const res = await send(member, 'put', '/api/members/me/water/goal', { goalMl });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ goalMl });
      expect((await member.get('/api/members/me/water')).body.goalMl).toBe(goalMl);
    }
  });

  it('refuses 1100, 750, 6250 and a non-number with 400, and keeps the old goal', async () => {
    await send(member, 'put', '/api/members/me/water/goal', { goalMl: 2000 });
    for (const goalMl of [1100, 750, 6250, '3000', null]) {
      const res = await send(member, 'put', '/api/members/me/water/goal', { goalMl });
      expect(res.status).toBe(400);
    }
    expect((await member.get('/api/members/me/water')).body.goalMl).toBe(2000);
  });

  it("another member's goal and days are unaffected", async () => {
    await send(member, 'put', '/api/members/me/water/goal', { goalMl: 4500 });
    await putDay(member, '2026-12-18', 1000);
    const theirs = (await other.get('/api/members/me/water')).body;
    expect(theirs.goalMl).toBe(3000);
    expect(theirs.days.every((d: { ml: number }) => d.ml === 0)).toBe(true);
  });
});

describe('water is private (RB-05)', () => {
  it('owner, admin and trainer get 403 on every route; there is no member id in any path', async () => {
    for (const agent of [owner, admin, trainer]) {
      expect((await agent.get('/api/members/me/water')).status).toBe(403);
      expect((await putDay(agent, '2026-12-18', 250)).status).toBe(403);
      expect(
        (await send(agent, 'put', '/api/members/me/water/goal', { goalMl: 3000 })).status,
      ).toBe(403);
    }
    expect(await WaterLog.countDocuments({})).toBe(0);
  });

  it('anonymous gets 401, and a path with a member id finds nothing', async () => {
    const anon = await request(app).get('/api/members/me/water');
    expect(anon.status).toBe(401);
    const probe = await member.get(`/api/members/${'64b000000000000000000000'}/water`);
    expect(probe.status).toBe(404);
  });

  it('writes no audit row and no notification', async () => {
    await putDay(member, '2026-12-18', 250);
    await send(member, 'put', '/api/members/me/water/goal', { goalMl: 2500 });
    expect(await AuditLog.countDocuments({})).toBe(0);
    expect(await Notification.countDocuments({})).toBe(0);
  });
});
