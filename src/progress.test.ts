import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { progressSchema } from './contract';
import type { InsightInput } from './domain/progress/insights';
import { AuditLog } from './models/audit-log';
import { BodyMeasurement } from './models/body-measurement';
import { CheckIn } from './models/check-in';
import { MealLog } from './models/meal-log';
import { ProgressInsight } from './models/progress-insight';
import { User } from './models/user';
import { InsightsAiError, type InsightsAi } from './services/progress/ai/types';
import { createUser, loginAs } from './test/auth-helpers';
import { hasPhoneLike } from './test/assert-no-phone';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
// 10:00 IST on Friday 2026-12-18. Injected, so the tests pass on any date and at any hour.
const now = new Date('2026-12-18T04:30:00Z');
const captured: InsightInput[] = [];
let mode: InsightsAi['mode'] = 'stub';
let fail: Error | null = null;
const fakeAi: InsightsAi = {
  get mode() {
    return mode;
  },
  model: 'fake-model',
  generate: vi.fn(async (input: InsightInput) => {
    captured.push(input);
    if (fail) throw fail;
    return {
      raw: {
        items: [
          { area: 'attendance', text: `You came in ${input.attendance.visits30} times.` },
          { area: 'diet', text: 'See https://example.com' },
        ],
        nextStep: 'Log meals on 6 of the next 7 days.',
      },
      usage: { in: 120, out: 40 },
    };
  }),
};
const app = createApp({ env: testEnv(), clock: () => now, insightsAi: fakeAi });
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let member: Agent;
let memberId: string;

beforeAll(async () => {
  await connectTestDb();
  await Promise.all([BodyMeasurement.syncIndexes(), ProgressInsight.syncIndexes()]);
  for (const r of ['owner', 'admin', 'trainer'] as const) await createUser(r);
  const m = await createUser('member', { firstName: 'Aarav' });
  memberId = String(m._id);
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  member = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  captured.length = 0;
  mode = 'stub';
  fail = null;
  vi.mocked(fakeAi.generate).mockClear();
  await Promise.all([
    BodyMeasurement.deleteMany({}),
    ProgressInsight.deleteMany({}),
    CheckIn.deleteMany({}),
    MealLog.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
  await User.updateOne(
    { _id: memberId },
    {
      $set: { dateOfBirth: new Date('1995-06-01'), progressAiConsent: null, nutritionGoals: null },
    },
  );
});

const addMine = (body: object) => send(member, 'post', '/api/members/me/measurements', body);

describe('measurements (ANA-17)', () => {
  it('adds one per day, replacing the day on a second entry, with the bounds checked', async () => {
    const a = await addMine({ date: '2026-12-18', weightKg: 80.2, waistCm: 88.5 });
    expect(a.status).toBe(201);
    expect(a.body.measurement).toMatchObject({
      date: '2026-12-18',
      weightKg: 80.2,
      bodyFatPct: null,
      waistCm: 88.5,
      recordedByRole: 'member',
    });
    const b = await addMine({ date: '2026-12-18', weightKg: 79.9 });
    expect(b.status).toBe(201);
    expect(await BodyMeasurement.countDocuments({ memberId })).toBe(1);
    expect((await BodyMeasurement.findOne({ memberId }).lean())!.weightKg).toBe(79.9);

    expect((await addMine({ date: '2026-12-18', weightKg: 19.9 })).body.error.code).toBe(
      'out_of_range',
    );
    expect((await addMine({ date: '2026-12-18', weightKg: 80.05 })).body.error.code).toBe(
      'out_of_range',
    );
    expect((await addMine({ date: '2026-12-19', weightKg: 80 })).body.error.code).toBe(
      'date_invalid',
    );
    expect((await addMine({ date: '2026-11-17', weightKg: 80 })).body.error.code).toBe(
      'date_invalid',
    );
    expect((await addMine({ date: '2026-11-18', weightKg: 80 })).status).toBe(201);
    expect((await addMine({ weightKg: 80 })).status).toBe(400);
  });

  it('lets owner and admin enter one at the desk, audited by member id only; trainers get 403', async () => {
    const res = await send(owner, 'post', `/api/admin/members/${memberId}/measurements`, {
      date: '2026-12-17',
      weightKg: 81,
    });
    expect(res.status).toBe(201);
    expect(res.body.measurement.recordedByRole).toBe('staff');
    const row = await AuditLog.findOne({ action: 'measurement.staff_create' }).lean();
    expect(row?.after).toEqual({ memberId });
    expect(row?.before).toBeUndefined();
    expect(JSON.stringify(row)).not.toMatch(/weightKg|bodyFat|waist/);

    const list = await admin.get(`/api/admin/members/${memberId}/measurements`);
    expect(list.status).toBe(200);
    expect(list.body.measurements).toHaveLength(1);
    expect((await trainer.get(`/api/admin/members/${memberId}/measurements`)).status).toBe(403);
    expect(
      (
        await send(trainer, 'post', `/api/admin/members/${memberId}/measurements`, {
          date: '2026-12-17',
          weightKg: 81,
        })
      ).status,
    ).toBe(403);
    const staffId = String((await User.findOne({ role: 'trainer' }))!._id);
    expect((await owner.get(`/api/admin/members/${staffId}/measurements`)).status).toBe(404);
    expect((await owner.get('/api/admin/members/nope/measurements')).status).toBe(404);
  });

  it('stops a member deleting or overwriting a desk entry, and deletes their own', async () => {
    await send(owner, 'post', `/api/admin/members/${memberId}/measurements`, {
      date: '2026-12-17',
      weightKg: 81,
    });
    const staffRow = (await BodyMeasurement.findOne({ date: '2026-12-17' }).lean())!;
    const del = await send(member, 'delete', `/api/members/me/measurements/${staffRow._id}`);
    expect(del.status).toBe(403);
    expect(del.body.error.code).toBe('staff_entry');
    expect((await addMine({ date: '2026-12-17', weightKg: 70 })).body.error.code).toBe(
      'staff_entry',
    );

    const mine = await addMine({ date: '2026-12-18', weightKg: 80 });
    expect(
      (await send(member, 'delete', `/api/members/me/measurements/${mine.body.measurement.id}`))
        .status,
    ).toBe(204);
    expect(
      (await send(member, 'delete', `/api/members/me/measurements/${mine.body.measurement.id}`))
        .status,
    ).toBe(404);
  });
});

describe('the progress view (ANA-18)', () => {
  it('shows the weight trend, attendance and diet adherence', async () => {
    const at = (d: string, hhmm = '10:00') => new Date(`${d}T${hhmm}:00+05:30`);
    const visits = ['2026-12-18', '2026-12-17', '2026-12-16', '2026-11-25', '2026-11-10'];
    await CheckIn.insertMany(
      visits
        .map((date) => ({ memberId, date, at: at(date) }))
        .concat([{ memberId, date: '2026-12-15', at: at('2026-12-15'), voidedAt: now } as never]),
    );
    const meal = (date: string, kcal: number, proteinG: number) => ({
      memberId,
      clientId: `${date}-${kcal}`,
      date,
      slot: 'lunch',
      status: 'logged',
      source: 'manual',
      totals: { kcal, proteinG, carbsG: 0, fatG: 0 },
    });
    await User.updateOne(
      { _id: memberId },
      { $set: { nutritionGoals: { kcal: 2000, proteinG: 100, carbsG: 250, fatG: 60 } } },
    );
    await MealLog.insertMany([
      meal('2026-12-18', 1200, 60),
      meal('2026-12-18', 800, 50), // the day sums to 2000 kcal and 110 g
      meal('2026-12-16', 2500, 90),
      { ...meal('2026-12-17', 2000, 120), status: 'draft' },
    ]);
    for (const [date, weightKg] of [
      ['2026-12-04', 82.4],
      ['2026-12-11', 80.6],
      ['2026-12-18', 79.1],
    ] as const) {
      await addMine({ date, weightKg });
    }
    const res = await member.get('/api/members/me/progress');
    expect(res.status).toBe(200);
    const p = progressSchema.parse(res.body);
    expect(p.today).toBe('2026-12-18');
    expect(p.measurements.map((m) => m.weightKg)).toEqual([82.4, 80.6, 79.1]);
    expect(p.weightChangeKg).toBe(-3.3);
    expect(p.attendance).toEqual({ visits30: 4, visitsPrev30: 1, streak: 3 });
    expect(p.diet).toEqual({ logged7: 2, logged30: 2, onGoal7: 1, proteinDays30: 1 });
    expect(p.badges.total).toBe(10);
    expect(p.insights).toEqual({
      available: true,
      eligibility: 'ok',
      consented: false,
      today: null,
    });
  });

  it('gives the 18+ eligibility in words and says when the AI is off', async () => {
    await User.updateOne({ _id: memberId }, { $set: { dateOfBirth: new Date('2010-01-01') } });
    expect((await member.get('/api/members/me/progress')).body.insights.eligibility).toBe(
      'under_18',
    );
    await User.updateOne({ _id: memberId }, { $unset: { dateOfBirth: 1 } });
    mode = 'off';
    const body = (await member.get('/api/members/me/progress')).body;
    expect(body.insights).toMatchObject({ available: false, eligibility: 'age_unknown' });
  });

  it('is the member’s own: staff get 403', async () => {
    for (const a of [owner, admin, trainer]) {
      expect((await a.get('/api/members/me/progress')).status).toBe(403);
      expect((await a.get('/api/members/me/badges')).status).toBe(403);
    }
  });
});

describe('AI insights (ANA-19)', () => {
  const consent = () =>
    send(member, 'post', '/api/members/me/progress/consent', { version: 'progress-ai-v1' });
  const ask = (lang = 'en') => send(member, 'post', '/api/members/me/progress/insights', { lang });

  it('needs 18+ (403) and consent (409), and 503 when the AI is off', async () => {
    await User.updateOne({ _id: memberId }, { $set: { dateOfBirth: new Date('2010-01-01') } });
    expect((await consent()).status).toBe(403);
    expect((await ask()).body.error.code).toBe('progress_ai_not_eligible');
    await User.updateOne({ _id: memberId }, { $set: { dateOfBirth: new Date('1995-06-01') } });
    expect((await ask()).status).toBe(409);
    expect((await consent()).body).toEqual({ consented: true });
    mode = 'off';
    expect((await ask()).status).toBe(503);
    expect(fakeAi.generate).not.toHaveBeenCalled();
  });

  it('makes one sanitized set per day per language and returns the cache after that', async () => {
    await consent();
    const first = await ask();
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      date: '2026-12-18',
      lang: 'en',
      items: [{ area: 'attendance', text: 'You came in 0 times.' }],
      nextStep: 'Log meals on 6 of the next 7 days.',
    });
    expect((await ask()).body).toEqual(first.body);
    expect(fakeAi.generate).toHaveBeenCalledTimes(1);
    expect((await ask('hi')).status).toBe(200);
    expect(fakeAi.generate).toHaveBeenCalledTimes(2);
    expect((await member.get('/api/members/me/progress/insights?lang=en')).body.insights).toEqual(
      first.body,
    );
    expect((await member.get('/api/members/me/progress')).body.insights.today).not.toBeNull();
    const row = (await ProgressInsight.findOne({ lang: 'en' }).lean())!;
    expect(row.usage).toEqual({ in: 120, out: 40 });
  });

  it('sends aggregates only: no name, id, email, phone or date of birth', async () => {
    await consent();
    await ask();
    const sent = JSON.stringify(captured);
    expect(sent).not.toMatch(/Aarav|@|1995|memberId/);
    expect(sent).not.toContain(memberId);
    expect(hasPhoneLike(sent)).toBe(false);
  });

  it('answers 502 when the model fails or gives nothing usable, and 503 when it is unavailable', async () => {
    await consent();
    fail = new InsightsAiError('failed', 'http 500');
    expect((await ask()).body.error.code).toBe('progress_ai_failed');
    fail = new InsightsAiError('unavailable', 'http 403');
    expect((await ask()).body.error.code).toBe('progress_ai_unavailable');
    expect(await ProgressInsight.countDocuments()).toBe(0);
  });

  it('deletes every stored set when consent is withdrawn, and audits both without content', async () => {
    await consent();
    await ask();
    await ask('hi');
    const res = await send(member, 'delete', '/api/members/me/progress/consent');
    expect(res.body).toEqual({ consented: false });
    expect(await ProgressInsight.countDocuments()).toBe(0);
    expect((await ask()).status).toBe(409);
    const rows = await AuditLog.find({ action: /progress\.ai_consent/ }).lean();
    expect(rows.map((r) => r.action).sort()).toEqual([
      'progress.ai_consent',
      'progress.ai_consent_withdraw',
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/You came in|Log meals/);
  });
});
