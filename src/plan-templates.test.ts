import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { MemberPlanModel } from './models/member-plan';
import { createUser, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

// The tables as they will be after an edit: version 2, and a different first session.
vi.mock('./domain/plans/templates', async (original) => {
  const real = await original<typeof import('./domain/plans/templates')>();
  return {
    ...real,
    PLAN_TEMPLATES_VERSION: 2,
    buildPlan: (...args: Parameters<typeof real.buildPlan>) => {
      const plan = real.buildPlan(...args);
      return { ...plan, workout: plan.workout.map((d) => ({ ...d, session: 'cardio' as const })) };
    },
  };
});

describe('plans are derived on read (RB-15)', () => {
  let member: ReturnType<typeof request.agent>;
  const app = createApp({ env: testEnv() });

  beforeAll(async () => {
    await connectTestDb();
    await MemberPlanModel.syncIndexes();
    const u = await createUser('member');
    member = await loginAs(app, 'member');
    // A plan saved long ago, under version 1 and the old tables.
    await MemberPlanModel.create({
      memberId: u._id,
      input: { goal: 'build_muscle', days: 3, level: 'beginner', mode: 'gym', food: 'veg' },
      templatesVersion: 1,
    });
  });
  afterAll(closeTestDb);

  it('a stored plan reads the new table and version without a resubmit', async () => {
    const res = await member.get('/api/members/me/plan');
    expect(res.body.plan.templatesVersion).toBe(2);
    expect(res.body.plan.workout.map((d: { session: string }) => d.session)).toEqual([
      'cardio',
      'cardio',
      'cardio',
    ]);
    // The row itself still holds only the answers it was saved with.
    expect((await MemberPlanModel.findOne({}).lean())!.templatesVersion).toBe(1);
  });

  it('a new save records the current version', async () => {
    const res = await send(member, 'put', '/api/members/me/plan', {
      goal: 'lose_fat',
      days: 5,
      level: 'intermediate',
      mode: 'pilates',
      food: 'nonveg',
    });
    expect(res.body.plan.templatesVersion).toBe(2);
    expect((await MemberPlanModel.findOne({}).lean())!.templatesVersion).toBe(2);
  });
});
