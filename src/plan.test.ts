import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { memberPlanSchema, myPlanSchema, type PlanInput } from './contract';
import { AuditLog } from './models/audit-log';
import { MemberPlanModel } from './models/member-plan';
import { Notification } from './models/notification';
import { User } from './models/user';
import { createUser, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
// 10:00 IST on 2026-12-18, injected so the age checks pass on any real date.
const NOW = new Date('2026-12-18T04:30:00Z');
const app = createApp({ env: testEnv(), clock: () => NOW });
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let member: Agent;
let memberId: string;

const ANSWERS: PlanInput = {
  goal: 'build_muscle',
  days: 4,
  level: 'beginner',
  mode: 'gym',
  food: 'veg',
};
const put = (agent: Agent, body: object = ANSWERS) =>
  send(agent, 'put', '/api/members/me/plan', body);

beforeAll(async () => {
  await connectTestDb();
  await MemberPlanModel.syncIndexes();
  for (const r of ['owner', 'admin', 'trainer'] as const) await createUser(r);
  memberId = String((await createUser('member'))._id);
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  member = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  await MemberPlanModel.deleteMany({});
  await User.updateOne({ role: 'member' }, { $set: { dateOfBirth: new Date('1995-05-05') } });
});
afterEach(() => vi.restoreAllMocks());

describe('/members/me/plan (RB-11)', () => {
  it('GET before a plan exists gives { plan: null }', async () => {
    const res = await member.get('/api/members/me/plan');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ plan: null });
  });

  it('PUT then GET returns the plan; DELETE then GET gives null; PUT twice leaves one row', async () => {
    const saved = await put(member);
    expect(saved.status).toBe(200);
    const plan = memberPlanSchema.parse(saved.body.plan);
    expect(plan.input).toEqual(ANSWERS);
    expect(plan.workout.map((d) => d.session)).toEqual(['push', 'pull', 'legs', 'full']);
    expect(plan.workout.map((d) => d.weekday)).toEqual([0, 1, 3, 5]);
    expect(plan.diet.meals).toHaveLength(5);
    expect(plan.templatesVersion).toBe(1);

    const got = await member.get('/api/members/me/plan');
    expect(myPlanSchema.parse(got.body).plan).toEqual(plan);

    const second = await put(member, { ...ANSWERS, goal: 'lose_fat', days: 3, mode: 'pilates' });
    expect(second.body.plan.workout.map((d: { session: string }) => d.session)).toEqual([
      'pilatesFlow',
      'pilatesCore',
      'pilatesLegs',
    ]);
    expect(await MemberPlanModel.countDocuments({})).toBe(1);

    const del = await send(member, 'delete', '/api/members/me/plan');
    expect(del.status).toBe(204);
    expect((await member.get('/api/members/me/plan')).body).toEqual({ plan: null });
    expect(await MemberPlanModel.countDocuments({})).toBe(0);
    // Deleting again is not an error.
    expect((await send(member, 'delete', '/api/members/me/plan')).status).toBe(204);
  });

  it('stores only the five answers, not the plan', async () => {
    await put(member);
    const row = (await MemberPlanModel.findOne({}).lean())!;
    expect(Object.keys(row).sort()).toEqual(
      ['_id', 'createdAt', 'input', 'memberId', 'templatesVersion', 'updatedAt'].sort(),
    );
    expect(row.input).toEqual(ANSWERS);
    expect(String(row.memberId)).toBe(memberId);
  });

  it('two devices saving at once leave one row', async () => {
    const out = await Promise.all([put(member), put(member, { ...ANSWERS, days: 5 }), put(member)]);
    expect(out.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await MemberPlanModel.countDocuments({})).toBe(1);
  });

  it("another member's plan is never reachable", async () => {
    await put(member);
    await createUser('member', { email: 'b@boss.test', firstName: 'B', phone: null });
    const b = await loginAs(app, 'member', 'b@boss.test');
    expect((await b.get('/api/members/me/plan')).body).toEqual({ plan: null });
    await send(b, 'delete', '/api/members/me/plan');
    expect(await MemberPlanModel.countDocuments({})).toBe(1);
  });
});

describe('calorie target (RB-12)', () => {
  it('an adult gets the goal calories', async () => {
    for (const [goal, kcal] of [
      ['lose_fat', 1700],
      ['build_muscle', 2400],
      ['get_fitter', 2000],
      ['stay_active', 2000],
    ] as const) {
      const res = await put(member, { ...ANSWERS, goal });
      expect(res.body.plan.diet.goalKcal).toBe(kcal);
    }
  });

  it('under 18 or no date of birth gives goalKcal null; the day itself is still given', async () => {
    // 17 years and 364 days old on the injected day, then exactly 18.
    await User.updateOne({ role: 'member' }, { $set: { dateOfBirth: new Date('2009-12-19') } });
    let res = await put(member);
    expect(res.body.plan.diet.goalKcal).toBeNull();
    expect(res.body.plan.diet.meals).toHaveLength(5);
    await User.updateOne({ role: 'member' }, { $set: { dateOfBirth: new Date('2008-12-18') } });
    res = await member.get('/api/members/me/plan');
    expect(res.body.plan.diet.goalKcal).toBe(2400);
    await User.updateOne({ role: 'member' }, { $unset: { dateOfBirth: 1 } });
    res = await member.get('/api/members/me/plan');
    expect(res.body.plan.diet.goalKcal).toBeNull();
  });
});

describe('no AI (RB-13)', () => {
  it('makes no outgoing fetch, with or without the diet AI consent', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    for (const consent of [null, { version: 'diet-ai-v1', at: NOW }]) {
      await User.updateOne({ role: 'member' }, { $set: { dietAiConsent: consent } });
      const saved = await put(member);
      expect(saved.status).toBe(200);
      expect((await member.get('/api/members/me/plan')).status).toBe(200);
      // A member under 18 with no consent gets the same plan as an adult with it (bar the calories).
      expect(saved.body.plan.workout).toHaveLength(4);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('writes no audit row and no notification', async () => {
    await put(member);
    await send(member, 'delete', '/api/members/me/plan');
    expect(await AuditLog.countDocuments({})).toBe(0);
    expect(await Notification.countDocuments({})).toBe(0);
  });
});

describe('access and validation (RB-14)', () => {
  it('owner, admin and trainer get 403 on every route; anonymous gets 401', async () => {
    for (const agent of [owner, admin, trainer]) {
      expect((await agent.get('/api/members/me/plan')).status).toBe(403);
      expect((await put(agent)).status).toBe(403);
      expect((await send(agent, 'delete', '/api/members/me/plan')).status).toBe(403);
    }
    expect((await request(app).get('/api/members/me/plan')).status).toBe(401);
    expect(await MemberPlanModel.countDocuments({})).toBe(0);
  });

  it('refuses unknown keys, days: 6, a string day count, a missing key and an unknown value', async () => {
    const bad: object[] = [
      { ...ANSWERS, extra: true },
      { ...ANSWERS, days: 6 },
      { ...ANSWERS, days: '4' },
      { ...ANSWERS, goal: 'bulk' },
      { ...ANSWERS, food: 'vegan' },
      { goal: 'lose_fat', days: 3, level: 'beginner', mode: 'gym' },
      {},
    ];
    for (const body of bad) expect((await put(member, body)).status).toBe(400);
    expect(await MemberPlanModel.countDocuments({})).toBe(0);
  });
});
