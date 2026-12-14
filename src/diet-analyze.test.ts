import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import type { Types } from 'mongoose';
import { pino } from 'pino';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIET_AI_DAILY_LIMIT } from './contract';
import { REDACT_PATHS } from './lib/logger';
import { AuditLog } from './models/audit-log';
import { DietAiUsage } from './models/diet-ai-usage';
import { MealLog } from './models/meal-log';
import { Media } from './models/media';
import { User } from './models/user';
import { createGeminiClient } from './services/diet/ai/gemini';
import { DietAiError } from './services/diet/ai/types';
import { createMember } from './test/buddy-helpers';
import { createUser, loginAs } from './test/auth-helpers';
import {
  FOOD,
  NOT_FOOD,
  NOW,
  TODAY,
  analyzeAs,
  analyzeRequest,
  consent,
  dietApp,
  offAi,
} from './test/diet-helpers';
import { eligibleMember, feedApp, makeJpeg } from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';
import { fakePdf } from './test/media-fixtures';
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
  for (const m of [MealLog, Media, User, AuditLog, DietAiUsage])
    await (m as typeof MealLog).deleteMany({});
  ctx.ai.script(FOOD);
});

const used = async (memberId: string | Types.ObjectId) =>
  (await DietAiUsage.findOne({ memberId }).lean())?.count ?? 0;
const photo = () => makeJpeg({ w: 1600, h: 1200, exifGps: true });

async function consented(name = 'Aarav') {
  const m = await eligibleMember(ctx.app, name);
  await consent(m.user._id);
  return m;
}

describe('photo analyze (Diet-02, 16)', () => {
  it('returns an editable draft, keeps it out of the totals and counts one use', async () => {
    const { user, agent } = await consented();
    const res = await analyzeAs(agent, await photo(), { slot: 'lunch' });
    expect(res.status).toBe(201);
    const meal = res.body.meal;
    expect(meal).toMatchObject({
      status: 'draft',
      source: 'ai',
      slot: 'lunch',
      note: 'Oil is hard to judge.',
    });
    expect(meal.items.map((i: { name: string }) => i.name)).toEqual(['Roti', 'Dal tadka']);
    expect(meal.totals).toEqual({ kcal: 420, proteinG: 17, carbsG: 72, fatG: 8 });
    expect(meal.photo.variants.thumb.url).toMatch(/^\/media\/u\/meal\//);
    expect(JSON.stringify(res.body)).not.toContain('fake-model');

    const day = (await agent.get('/api/diet/day')).body;
    expect(day.totals.kcal).toBe(0);
    expect(day.meals).toHaveLength(1);
    expect(day.ai.usedToday).toBe(1);

    const row = (await MealLog.findById(meal.id))!;
    expect(row.aiModel).toBe('fake-model');
    expect(row.draftExpiresAt!.getTime()).toBe(NOW.getTime() + 24 * 3_600_000);
    expect(await Media.countDocuments({ kind: 'meal', status: 'pending' })).toBe(1);
    const usage = (await DietAiUsage.findOne({ memberId: user._id }).lean())!;
    expect(usage).toMatchObject({
      count: 1,
      inputTokens: 1800,
      outputTokens: 400,
      thoughtTokens: 10,
    });

    // Save as is: still `ai`, counted, photo attached.
    const saved = await send(agent, 'put', `/api/diet/meals/${meal.id}`, {
      date: TODAY,
      slot: 'lunch',
      items: meal.items,
    });
    expect(saved.body.meal).toMatchObject({ status: 'logged', source: 'ai' });
    expect((await agent.get('/api/diet/day')).body.totals.kcal).toBe(420);
    expect((await Media.findOne({ kind: 'meal' }))!.status).toBe('attached');
  });

  it('sends the model only a WebP of at most 1080 px with no EXIF or GPS, and no personal data', async () => {
    const { user, agent } = await consented('Aarav');
    const res = await analyzeAs(agent, await photo(), {
      slot: 'custom',
      customLabel: 'Secret shake',
    });
    expect(res.status).toBe(201);
    expect(res.body.meal.customLabel).toBe('Secret shake');
    const req = ctx.ai.calls[0]!.req;
    expect(Object.keys(req).sort()).toEqual(['image', 'mimeType', 'slot']);
    const meta = await sharp(req.image).metadata();
    expect(meta.format).toBe('webp');
    expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(1080);
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(req.image.includes(Buffer.from('Exif'))).toBe(false);
    expect(req.image.includes(Buffer.from('TestCam'))).toBe(false);
    const rest = JSON.stringify({ ...req, image: undefined });
    for (const secret of ['Aarav', user.email, user.id, 'Secret shake', 'shake']) {
      expect(rest).not.toContain(secret);
    }
    expect(req.slot).toBe('custom');
  });

  it('replays the same clientId: one model call, one quota unit, the same meal (Diet-19)', async () => {
    const { user, agent } = await consented();
    const clientId = randomUUID();
    const a = await analyzeAs(agent, await photo(), { clientId });
    const b = await analyzeAs(agent, await photo(), { clientId });
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.body.meal.id).toBe(a.body.meal.id);
    expect(ctx.ai.calls).toHaveLength(1);
    expect(await used(user._id)).toBe(1);
    expect(await Media.countDocuments()).toBe(1);
  });
});

describe('not food, unreadable and blocked (Diet-10)', () => {
  it.each([
    ['not_food', NOT_FOOD, 'not_food'],
    ['unreadable', { ...NOT_FOOD, kind: 'unreadable' as const }, 'unreadable'],
    ['blocked', new DietAiError('blocked', 'finish SAFETY'), 'not_food'],
  ])(
    '%s gives a friendly 422, no meal, no photo, and the quota stays used',
    async (_n, step, code) => {
      const { user, agent } = await consented();
      ctx.ai.script(step);
      const res = await analyzeAs(agent, await photo());
      expect([res.status, res.body.error.code]).toEqual([422, code]);
      expect(await MealLog.countDocuments()).toBe(0);
      expect(await Media.countDocuments()).toBe(0);
      expect(await used(user._id)).toBe(1);
    },
  );
});

describe('model failures (Diet-11)', () => {
  it.each([
    ['timeout', 504, 'ai_timeout'],
    ['failed', 502, 'ai_failed'],
    ['unavailable', 503, 'diet_ai_unavailable'],
  ] as const)(
    '%s maps to %i, refunds the quota and deletes the photo',
    async (code, status, err) => {
      const { user, agent } = await consented();
      ctx.ai.script(new DietAiError(code, 'x'));
      const res = await analyzeAs(agent, await photo());
      expect([res.status, res.body.error.code]).toEqual([status, err]);
      expect(await used(user._id)).toBe(0);
      expect(await Media.countDocuments()).toBe(0);
      expect(await MealLog.countDocuments()).toBe(0);
    },
  );

  it('a retry after a failure works with the same clientId', async () => {
    const { agent } = await consented();
    const clientId = randomUUID();
    ctx.ai.script(new DietAiError('timeout', 'x'), FOOD);
    expect((await analyzeAs(agent, await photo(), { clientId })).status).toBe(504);
    expect((await analyzeAs(agent, await photo(), { clientId })).status).toBe(201);
  });

  it('aborts the model call and refunds when the client goes away', async () => {
    const { user, agent } = await consented();
    ctx.ai.script('hang');
    const { req } = await analyzeRequest(agent, await photo());
    const done = req.then(
      () => undefined,
      () => undefined,
    );
    await vi.waitFor(() => expect(ctx.ai.calls).toHaveLength(1));
    req.abort();
    await done;
    await vi.waitFor(async () => {
      expect(ctx.ai.calls[0]!.aborted()).toBe(true);
      expect(await used(user._id)).toBe(0);
      expect(await Media.countDocuments()).toBe(0);
    });
  });

  it('refunds when the photo itself is rejected, and never calls the model', async () => {
    const { user, agent } = await consented();
    const pdf = await analyzeAs(agent, fakePdf());
    expect([pdf.status, pdf.body.error.code]).toEqual([415, 'unsupported_image']);
    const tiny = await analyzeAs(agent, await makeJpeg({ w: 100, h: 100 }));
    expect([tiny.status, tiny.body.error.code]).toEqual([422, 'image_too_small']);
    expect(ctx.ai.calls).toHaveLength(0);
    expect(await used(user._id)).toBe(0);
  });
});

describe('kill switch (Diet-12)', () => {
  it('starts with AI off: analyze is 503, the day says off, meals and goals still work', async () => {
    const off = await dietApp({ ai: offAi() });
    try {
      const { user, agent } = await eligibleMember(off.app, 'Aarav');
      await consent(user._id);
      const res = await analyzeAs(agent, await photo());
      expect([res.status, res.body.error.code]).toEqual([503, 'diet_ai_unavailable']);
      expect((await agent.get('/api/diet/day')).body.ai.mode).toBe('off');
      expect(
        (
          await send(agent, 'post', '/api/diet/meals', {
            clientId: randomUUID(),
            date: TODAY,
            slot: 'lunch',
            items: [{ name: 'Roti', kcal: 100, proteinG: 3, carbsG: 20, fatG: 1 }],
          })
        ).status,
      ).toBe(201);
      expect((await agent.get('/api/diet/goals')).status).toBe(200);
      expect(await used(user._id)).toBe(0);
    } finally {
      await off.cleanup();
    }
  });
});

describe('daily and burst limits (Diet-13)', () => {
  it('allows 10 a day, then 429 with the reset time, and not the model', async () => {
    const { user, agent } = await consented();
    await DietAiUsage.create({ memberId: user._id, date: TODAY, count: DIET_AI_DAILY_LIMIT });
    const res = await analyzeAs(agent, await photo());
    expect(res.status).toBe(429);
    expect(res.body.error).toMatchObject({
      code: 'diet_ai_daily_limit',
      limit: 10,
      resetsAt: '2026-12-14T18:30:00.000Z',
    });
    expect(ctx.ai.calls).toHaveLength(0);
    expect((await agent.get('/api/diet/day')).body.ai).toMatchObject({
      usedToday: 10,
      dailyLimit: 10,
    });
    expect(await used(user._id)).toBe(10);
  });

  it('makes the 11th use fail after ten real ones, and resets on the next IST day', async () => {
    let now = new Date('2026-12-14T10:00:00Z');
    const local = await dietApp({ clock: () => now });
    try {
      const { user, agent } = await eligibleMember(local.app, 'Kabir');
      await consent(user._id);
      // Every 6 per minute is the burst limit, so seed 9 and use the 10th and 11th for real.
      await DietAiUsage.create({ memberId: user._id, date: '2026-12-14', count: 9 });
      expect((await analyzeAs(agent, await photo())).status).toBe(201);
      const eleventh = await analyzeAs(agent, await photo());
      expect([eleventh.status, eleventh.body.error.code]).toEqual([429, 'diet_ai_daily_limit']);
      now = new Date('2026-12-14T18:31:00Z');
      expect((await analyzeAs(agent, await photo(), { date: '2026-12-15' })).status).toBe(201);
    } finally {
      await local.cleanup();
    }
  });

  it('counts concurrent first uses correctly', async () => {
    const { user, agent } = await consented();
    const rs = await Promise.all([1, 2, 3].map(async () => analyzeAs(agent, await photo())));
    expect(rs.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(await used(user._id)).toBe(3);
  });

  it('gives 429 rate_limited on the 7th request in a minute', async () => {
    const { agent } = await consented();
    ctx.ai.script(new DietAiError('failed', 'x'));
    const jpeg = await photo();
    for (let i = 0; i < 6; i++) expect((await analyzeAs(agent, jpeg)).status).toBe(502);
    const seventh = await analyzeAs(agent, jpeg);
    expect([seventh.status, seventh.body.error.code]).toEqual([429, 'rate_limited']);
  });
});

describe('consent and age gates (Diet-14, 15)', () => {
  it('needs consent first (409), and the model is not called', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const res = await analyzeAs(agent, await photo());
    expect([res.status, res.body.error.code]).toEqual([409, 'diet_consent_required']);
    expect(ctx.ai.calls).toHaveLength(0);
  });

  it('refuses a member without a date of birth and one under 18', async () => {
    for (const [name, dob, reason] of [
      ['Nodob', null, 'age_unknown'],
      ['Kid', '2012-01-01', 'under_18'],
    ] as const) {
      const m = await createMember(name, { dob });
      await consent(m._id);
      const agent = await loginAs(ctx.app, 'member', m.email);
      const res = await analyzeAs(agent, await photo());
      expect(res.status).toBe(403);
      expect(res.body.error).toMatchObject({ code: 'diet_ai_not_eligible', reason });
    }
    expect(ctx.ai.calls).toHaveLength(0);
  });

  it('withdrawal stops the camera at once', async () => {
    const { agent } = await consented();
    await send(agent, 'delete', '/api/diet/consent');
    expect((await analyzeAs(agent, await photo())).status).toBe(409);
  });
});

describe('validation and access', () => {
  it('validates the fields and the date window', async () => {
    const { agent } = await consented();
    const jpeg = await photo();
    expect((await analyzeAs(agent, jpeg, { slot: 'snack' })).status).toBe(400);
    expect((await analyzeAs(agent, jpeg, { slot: 'custom' })).status).toBe(400);
    expect((await analyzeAs(agent, jpeg, { clientId: 'nope' })).status).toBe(400);
    const old = await analyzeAs(agent, jpeg, { date: '2026-12-07' });
    expect([old.status, old.body.error.code]).toEqual([400, 'date_not_allowed']);
    expect((await analyzeAs(agent, jpeg, { date: '2026-12-15' })).body.error.code).toBe(
      'date_not_allowed',
    );
    expect(ctx.ai.calls).toHaveLength(0);
  });

  it('needs a file', async () => {
    const { agent } = await consented();
    const res = await send(agent, 'post', '/api/diet/analyze', {});
    expect(res.status).toBe(400);
  });

  it('is member only', async () => {
    for (const role of ['owner', 'admin', 'trainer'] as const) {
      await createUser(role);
      const agent = await loginAs(ctx.app, role);
      expect((await analyzeAs(agent, await photo())).status).toBe(403);
    }
    expect(ctx.ai.calls).toHaveLength(0);
  });
});

describe('the key never reaches the logs (Diet-16)', () => {
  it('keeps the key and the image out of log output on failure paths', async () => {
    const KEY = 'AIzaSy-super-secret-test-key-0123456789';
    const lines: string[] = [];
    const logger = pino(
      { level: 'info', redact: { paths: REDACT_PATHS, censor: '[redacted]' } },
      new Writable({
        write(chunk, _enc, cb) {
          lines.push(String(chunk));
          cb();
        },
      }),
    );
    const statuses = [403, 404, 503];
    const fetchFn = vi.fn(async () => new Response('{}', { status: statuses.shift() ?? 503 }));
    const ai = createGeminiClient({
      apiKey: KEY,
      model: 'gemini-3.5-flash-lite',
      fetchFn: fetchFn as unknown as typeof fetch,
      sleep: async () => {},
      logger,
    });
    const f = await feedApp({ nutritionAi: ai, clock: () => NOW, logger });
    try {
      const { user, agent } = await eligibleMember(f.app, 'Logs');
      await consent(user._id);
      const jpeg = await photo();
      expect((await analyzeAs(agent, jpeg)).status).toBe(503); // 403: key rejected
      expect((await analyzeAs(agent, jpeg)).status).toBe(503); // 404: model
      expect((await analyzeAs(agent, jpeg)).status).toBe(502); // 503 twice
      const out = lines.join('');
      expect(out).toContain('Gemini key rejected');
      expect(out).not.toContain(KEY);
      expect(out).not.toContain('x-goog-api-key');
      expect(out).not.toContain('inlineData');
    } finally {
      await f.cleanup();
    }
  });
});
