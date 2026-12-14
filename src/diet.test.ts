import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dietDaySchema, mealResponseSchema } from './contract';
import { AuditLog } from './models/audit-log';
import { DietAiUsage } from './models/diet-ai-usage';
import { MealLog } from './models/meal-log';
import { Media } from './models/media';
import { User } from './models/user';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import { runMediaSweep } from './jobs/handlers/media-sweep';
import { createMember } from './test/buddy-helpers';
import {
  NOW,
  TODAY,
  dietApp,
  item,
  mealBody,
  postMeal,
  seedMealPhoto,
  seedMeals,
} from './test/diet-helpers';
import { eligibleMember } from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';
import { send } from './test/roster-helpers';

let ctx: Awaited<ReturnType<typeof dietApp>>;
beforeAll(async () => {
  await connectTestDb();
  ctx = await dietApp();
});
afterAll(async () => {
  await ctx.cleanup();
  await closeTestDb();
});
beforeEach(async () => {
  await Promise.all(
    [MealLog, Media, User, AuditLog, DietAiUsage].map((m) => (m as typeof MealLog).deleteMany({})),
  );
});

const exists = (key: string) =>
  readFile(path.join(ctx.dir, key)).then(
    () => true,
    () => false,
  );
const day = (agent: Awaited<ReturnType<typeof eligibleMember>>['agent'], date?: string) =>
  agent.get(`/api/diet/day${date ? `?date=${date}` : ''}`);

describe('manual meals (Diet-01)', () => {
  it('logs a meal, groups the day by slot and counts it against the goals', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const lunch = await postMeal(agent, mealBody({ slot: 'lunch', items: [item({ kcal: 500 })] }));
    expect(lunch.status).toBe(201);
    expect(lunch.body.meal).toMatchObject({ status: 'logged', source: 'manual', slot: 'lunch' });
    expect(lunch.body.meal.totals).toEqual({ kcal: 500, proteinG: 8, carbsG: 48, fatG: 3 });
    mealResponseSchema.parse(lunch.body);
    const shake = await postMeal(
      agent,
      mealBody({
        slot: 'custom',
        customLabel: ' Pre-workout shake ',
        items: [item({ kcal: 200 })],
      }),
    );
    expect(shake.body.meal.customLabel).toBe('Pre-workout shake');
    await postMeal(agent, mealBody({ slot: 'breakfast', items: [item({ kcal: 300 })] }));

    const res = await day(agent);
    expect(res.status).toBe(200);
    const body = dietDaySchema.parse(res.body);
    expect(body.meals.map((m) => m.slot)).toEqual(['breakfast', 'lunch', 'custom']);
    expect(body.totals.kcal).toBe(1000);
    expect(body.goals).toMatchObject({ kcal: 2000, isDefault: true });
    expect(body.remaining.kcal).toBe(1000);
    expect(body).toMatchObject({ date: TODAY, today: TODAY, editable: true });
  });

  it('shows "over" as a negative remaining', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    await postMeal(agent, mealBody({ items: [item({ kcal: 2300 })] }));
    expect((await day(agent)).body.remaining.kcal).toBe(-300);
  });

  it('requires a label for a custom meal and rejects bad items', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    expect((await postMeal(agent, mealBody({ slot: 'custom' }))).status).toBe(400);
    expect((await postMeal(agent, mealBody({ items: [] }))).status).toBe(400);
    expect((await postMeal(agent, mealBody({ items: [item({ kcal: 99999 })] }))).status).toBe(400);
    expect((await postMeal(agent, mealBody({ items: [item({ name: ' ' })] }))).status).toBe(400);
    expect((await postMeal(agent, mealBody({ items: Array(21).fill(item()) }))).status).toBe(400);
  });

  it('ignores client-sent totals, source and status', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const res = await postMeal(
      agent,
      mealBody({
        totals: { kcal: 1, proteinG: 1, carbsG: 1, fatG: 1 },
        source: 'ai',
        status: 'draft',
        items: [item({ kcal: 240 })],
      }),
    );
    expect(res.body.meal).toMatchObject({ status: 'logged', source: 'manual' });
    expect(res.body.meal.totals.kcal).toBe(240);
  });

  it('replays a create with the same clientId (Diet-19)', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const body = mealBody();
    const a = await postMeal(agent, body);
    const b = await postMeal(agent, body);
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.body.meal.id).toBe(a.body.meal.id);
    expect(await MealLog.countDocuments()).toBe(1);
  });
});

describe('day view and dates (Diet-06)', () => {
  it('shows another day, flags it editable only inside the window, and rejects the future', async () => {
    const { user, agent } = await eligibleMember(ctx.app, 'Aarav');
    await seedMeals(user._id, [
      { date: '2026-12-13', slot: 'dinner', kcal: 620 },
      { date: '2026-12-01', slot: 'dinner', kcal: 100 },
    ]);
    const yesterday = await day(agent, '2026-12-13');
    expect(yesterday.body).toMatchObject({ date: '2026-12-13', editable: true });
    expect(yesterday.body.totals.kcal).toBe(620);
    const old = await day(agent, '2026-12-01');
    expect(old.body).toMatchObject({ editable: false });
    expect(old.body.meals).toHaveLength(1);
    const future = await day(agent, '2026-12-15');
    expect(future.status).toBe(400);
    expect(future.body.error.code).toBe('date_in_future');
    expect((await day(agent, 'nope')).status).toBe(400);
  });

  it('keeps drafts out of the totals but lists them', async () => {
    const { user, agent } = await eligibleMember(ctx.app, 'Aarav');
    await seedMeals(user._id, [
      { status: 'logged', kcal: 300 },
      {
        status: 'draft',
        source: 'ai',
        kcal: 900,
        draftExpiresAt: new Date(NOW.getTime() + 3600_000),
      },
    ]);
    const body = (await day(agent)).body;
    expect(body.meals.map((m: { status: string }) => m.status).sort()).toEqual(['draft', 'logged']);
    expect(body.totals.kcal).toBe(300);
  });

  it('uses the server IST date: 18:29Z is the 14th, 18:31Z the 15th', async () => {
    let now = new Date('2026-12-14T18:29:00Z');
    const local = await dietApp({ clock: () => now });
    try {
      const { agent } = await eligibleMember(local.app, 'Kabir');
      expect((await agent.get('/api/diet/day')).body.date).toBe('2026-12-14');
      now = new Date('2026-12-14T18:31:00Z');
      expect((await agent.get('/api/diet/day')).body.date).toBe('2026-12-15');
    } finally {
      await local.cleanup();
    }
  });
});

describe('edit window (Diet-07)', () => {
  it('creates only for today and the 6 days before', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    expect((await postMeal(agent, mealBody({ date: '2026-12-08' }))).status).toBe(201);
    const old = await postMeal(agent, mealBody({ date: '2026-12-07' }));
    expect(old.status).toBe(400);
    expect(old.body.error.code).toBe('date_not_allowed');
    expect((await postMeal(agent, mealBody({ date: '2026-12-15' }))).body.error.code).toBe(
      'date_not_allowed',
    );
  });

  it('locks an old meal for edits, allows delete, and checks the new date', async () => {
    const { user, agent } = await eligibleMember(ctx.app, 'Aarav');
    const [old, recent] = await seedMeals(user._id, [{ date: '2026-12-01' }, { date: TODAY }]);
    const put = (id: string, body: object) => send(agent, 'put', `/api/diet/meals/${id}`, body);
    const edit = { date: TODAY, slot: 'lunch', items: [item()] };
    const locked = await put(old!.id, { ...edit, date: '2026-12-01' });
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe('meal_locked');
    const moved = await put(recent!.id, { ...edit, date: '2026-12-01' });
    expect(moved.status).toBe(400);
    expect(moved.body.error.code).toBe('date_not_allowed');
    expect((await send(agent, 'delete', `/api/diet/meals/${old!.id}`)).status).toBe(204);
  });
});

describe('edit, delete and drafts (Diet-03, 04, 05)', () => {
  it('recomputes totals on edit and keeps a manual meal manual', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const made = await postMeal(agent);
    const res = await send(agent, 'put', `/api/diet/meals/${made.body.meal.id}`, {
      date: TODAY,
      slot: 'dinner',
      items: [item({ kcal: 100 }), item({ name: 'Dal', kcal: 151 })],
      totals: { kcal: 1 },
    });
    expect(res.status).toBe(200);
    expect(res.body.meal).toMatchObject({ slot: 'dinner', source: 'manual', status: 'logged' });
    expect(res.body.meal.totals.kcal).toBe(251);
  });

  it('saves a draft as logged: ai when unchanged, edited when changed, photo attached for 30 days', async () => {
    const { user, agent } = await eligibleMember(ctx.app, 'Aarav');
    const expires = new Date(NOW.getTime() + 3600_000);
    for (const [kcal, expected] of [
      [300, 'ai'],
      [310, 'edited'],
    ] as const) {
      const photo = await seedMealPhoto(user._id, ctx.store);
      const [draft] = await seedMeals(user._id, [
        {
          status: 'draft',
          source: 'ai',
          kcal: 300,
          photoMediaId: photo._id,
          draftExpiresAt: expires,
        },
      ]);
      const res = await send(agent, 'put', `/api/diet/meals/${draft!.id}`, {
        date: TODAY,
        slot: 'lunch',
        items: [
          {
            name: 'Item',
            portion: '',
            grams: null,
            kcal,
            proteinG: 10,
            carbsG: 30,
            fatG: 5,
            confidence: null,
            fromLabel: false,
          },
        ],
      });
      expect(res.status).toBe(200);
      expect(res.body.meal).toMatchObject({ status: 'logged', source: expected });
      expect(res.body.meal.photo.id).toBe(photo.id);
      const row = (await MealLog.findById(draft!.id))!;
      expect(row.draftExpiresAt).toBeNull();
      const media = (await Media.findById(photo._id))!;
      expect(media.status).toBe('attached');
      expect(media.attachedTo).toMatchObject({ type: 'meal' });
      expect(media.expiresAt!.getTime()).toBe(media.createdAt.getTime() + 30 * 86_400_000);
    }
  });

  it('saves a draft whose photo is already gone with photo null, not an error', async () => {
    const { user, agent } = await eligibleMember(ctx.app, 'Aarav');
    const [draft] = await seedMeals(user._id, [
      {
        status: 'draft',
        source: 'ai',
        photoMediaId: new (await import('mongoose')).Types.ObjectId(),
        draftExpiresAt: new Date(NOW.getTime() + 3600_000),
      },
    ]);
    const res = await send(agent, 'put', `/api/diet/meals/${draft!.id}`, {
      date: TODAY,
      slot: 'lunch',
      items: [item()],
    });
    expect(res.status).toBe(200);
    expect(res.body.meal.photo).toBeNull();
  });

  it('treats an expired draft as not found', async () => {
    const { user, agent } = await eligibleMember(ctx.app, 'Aarav');
    const [draft] = await seedMeals(user._id, [
      { status: 'draft', source: 'ai', draftExpiresAt: new Date(NOW.getTime() - 1000) },
    ]);
    const res = await send(agent, 'put', `/api/diet/meals/${draft!.id}`, {
      date: TODAY,
      slot: 'lunch',
      items: [item()],
    });
    expect(res.status).toBe(404);
  });

  it('delete removes the row and the photo files at once; discard of a draft too', async () => {
    const { user, agent } = await eligibleMember(ctx.app, 'Aarav');
    const photo = await seedMealPhoto(user._id, ctx.store, { status: 'attached' });
    const [logged] = await seedMeals(user._id, [{ photoMediaId: photo._id }]);
    const key = photo.variants!.full!.key;
    expect(await exists(key)).toBe(true);
    expect((await send(agent, 'delete', `/api/diet/meals/${logged!.id}`)).status).toBe(204);
    expect(await exists(key)).toBe(false);
    expect(await Media.countDocuments()).toBe(0);
    expect(await MealLog.countDocuments()).toBe(0);

    const dphoto = await seedMealPhoto(user._id, ctx.store);
    const [draft] = await seedMeals(user._id, [
      {
        status: 'draft',
        source: 'ai',
        photoMediaId: dphoto._id,
        draftExpiresAt: new Date(NOW.getTime() + 1e6),
      },
    ]);
    expect((await send(agent, 'delete', `/api/diet/meals/${draft!.id}`)).status).toBe(204);
    expect(await exists(dphoto.variants!.full!.key)).toBe(false);
  });
});

describe('own data only (Diet-17)', () => {
  it('gives 404 for another member and for a bad id, on read paths too', async () => {
    const a = await eligibleMember(ctx.app, 'Aarav');
    const b = await eligibleMember(ctx.app, 'Diya');
    const [theirs] = await seedMeals(a.user._id, [{}]);
    const edit = { date: TODAY, slot: 'lunch', items: [item()] };
    expect((await send(b.agent, 'put', `/api/diet/meals/${theirs!.id}`, edit)).status).toBe(404);
    expect((await send(b.agent, 'delete', `/api/diet/meals/${theirs!.id}`)).status).toBe(404);
    expect((await send(b.agent, 'delete', '/api/diet/meals/not-an-id')).status).toBe(404);
    expect((await send(b.agent, 'delete', `/api/diet/meals/${randomUUID()}`)).status).toBe(404);
    expect((await day(b.agent)).body.meals).toEqual([]);
    expect(await MealLog.countDocuments()).toBe(1);
  });

  it('is member only', async () => {
    for (const role of ['owner', 'admin', 'trainer'] as const) {
      await createUser(role);
      const agent = await loginAs(ctx.app, role);
      expect((await agent.get('/api/diet/day')).status).toBe(403);
    }
  });

  it('returns no phone, email or other personal data (Diet-24)', async () => {
    const { user, agent } = await eligibleMember(ctx.app, 'Aarav');
    const photo = await seedMealPhoto(user._id, ctx.store, { status: 'attached' });
    await seedMeals(user._id, [{ photoMediaId: photo._id }]);
    const made = await postMeal(agent);
    const outputs = [
      await day(agent),
      made,
      await agent.get('/api/diet/goals'),
      await send(agent, 'put', '/api/diet/goals', {
        kcal: 2400,
        proteinG: 150,
        carbsG: 250,
        fatG: 70,
      }),
      await send(agent, 'post', '/api/diet/consent', { version: 'diet-ai-v1' }),
      await send(agent, 'delete', '/api/diet/consent'),
    ];
    for (const o of outputs) {
      expect(o.status).toBeLessThan(300);
      assertNoPersonalData(o.body, { extraKeys: ['aiModel', 'memberId', 'key'] });
    }
    expect(JSON.stringify(outputs[0]!.body)).not.toContain('fake-model');
    expect(JSON.stringify(outputs[0]!.body)).not.toContain(user.email);
  });
});

describe('goals (Diet-08)', () => {
  it('returns the defaults, saves custom goals within bounds and rejects the rest', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const g = await agent.get('/api/diet/goals');
    expect(g.body).toEqual({
      kcal: 2000,
      proteinG: 120,
      carbsG: 225,
      fatG: 67,
      isDefault: true,
      macroKcal: 1983,
    });
    const put = await send(agent, 'put', '/api/diet/goals', {
      kcal: 2600,
      proteinG: 160,
      carbsG: 300,
      fatG: 80,
    });
    expect(put.body).toMatchObject({ kcal: 2600, isDefault: false, macroKcal: 2560 });
    expect((await agent.get('/api/diet/goals')).body.kcal).toBe(2600);
    expect((await day(agent)).body.goals.kcal).toBe(2600);
    for (const bad of [
      { kcal: 999, proteinG: 120, carbsG: 225, fatG: 67 },
      { kcal: 2000, proteinG: 401, carbsG: 225, fatG: 67 },
      { kcal: 2000, proteinG: 120, carbsG: 225 },
      { kcal: 2000.5, proteinG: 120, carbsG: 225, fatG: 67 },
    ]) {
      expect((await send(agent, 'put', '/api/diet/goals', bad)).status).toBe(400);
    }
    expect(await AuditLog.countDocuments({ action: /diet/ })).toBe(0);
  });
});

describe('consent endpoints (Diet-14)', () => {
  it('records consent once with an audit row, and withdrawal deletes photos but keeps entries', async () => {
    const { user, agent } = await eligibleMember(ctx.app, 'Aarav');
    expect((await day(agent)).body.ai).toMatchObject({ consented: false, eligible: true });
    expect((await send(agent, 'post', '/api/diet/consent', { version: 'old' })).status).toBe(400);
    const a = await send(agent, 'post', '/api/diet/consent', { version: 'diet-ai-v1' });
    expect(a.body).toMatchObject({ consented: true, consentVersion: 'diet-ai-v1', mode: 'on' });
    await send(agent, 'post', '/api/diet/consent', { version: 'diet-ai-v1' });
    const rows = await AuditLog.find({ action: 'diet.ai_consent' }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toEqual({ consentVersion: 'diet-ai-v1' });

    const p1 = await seedMealPhoto(user._id, ctx.store, { status: 'attached' });
    const p2 = await seedMealPhoto(user._id, ctx.store);
    await seedMeals(user._id, [
      { photoMediaId: p1._id },
      {
        status: 'draft',
        source: 'ai',
        photoMediaId: p2._id,
        draftExpiresAt: new Date(NOW.getTime() + 1e6),
      },
    ]);
    const w = await send(agent, 'delete', '/api/diet/consent');
    expect(w.body.consented).toBe(false);
    expect(await Media.countDocuments({ kind: 'meal' })).toBe(0);
    expect(await exists(p1.variants!.full!.key)).toBe(false);
    const left = await MealLog.find().lean();
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ status: 'logged', photoMediaId: null });
    const w1 = (await AuditLog.findOne({ action: 'diet.ai_consent_withdraw' }).lean())!;
    expect(w1.before).toEqual({ consentVersion: 'diet-ai-v1' });
    expect(w1.after).toEqual({ photosDeleted: 2 });
    expect(JSON.stringify(w1)).not.toContain('photoMediaId');
  });

  it('refuses consent to a member without a date of birth or under 18', async () => {
    const noDob = await createMember('Nodob', { dob: null });
    const kid = await createMember('Kid', { dob: '2012-01-01' });
    for (const [m, reason] of [
      [noDob, 'age_unknown'],
      [kid, 'under_18'],
    ] as const) {
      const agent = await loginAs(ctx.app, 'member', m.email);
      const res = await send(agent, 'post', '/api/diet/consent', { version: 'diet-ai-v1' });
      expect(res.status).toBe(403);
      expect(res.body.error).toMatchObject({ code: 'diet_ai_not_eligible', reason });
      // Manual logging is open to them.
      expect((await postMeal(agent)).status).toBe(201);
      expect((await day(agent)).body.ai).toMatchObject({ eligible: false, reason });
    }
  });
});

describe('retention (Diet-18)', () => {
  it('the sweep removes the photo at expiresAt and the meal then shows no photo', async () => {
    const { user, agent } = await eligibleMember(ctx.app, 'Aarav');
    const expiresAt = new Date(NOW.getTime() + 30 * 86_400_000);
    const photo = await seedMealPhoto(user._id, ctx.store, { status: 'attached', expiresAt });
    await seedMeals(user._id, [{ photoMediaId: photo._id }]);
    expect((await day(agent)).body.meals[0].photo).not.toBeNull();
    await runMediaSweep(new Date(expiresAt.getTime() - 1000), { store: ctx.store });
    expect(await exists(photo.variants!.full!.key)).toBe(true);
    await runMediaSweep(expiresAt, { store: ctx.store });
    expect(await exists(photo.variants!.full!.key)).toBe(false);
    const meals = (await day(agent)).body.meals;
    expect(meals).toHaveLength(1);
    expect(meals[0].photo).toBeNull();
  });
});
