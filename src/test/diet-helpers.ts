import { randomUUID } from 'node:crypto';
import type { Types } from 'mongoose';
import type request from 'supertest';
import { DIET_CONSENT_VERSION } from '../contract';
import {
  DietAiError,
  type EstimateOutcome,
  type EstimateRequest,
  type NutritionAi,
} from '../services/diet/ai/types';
import { MealLog } from '../models/meal-log';
import { Media } from '../models/media';
import { User } from '../models/user';
import { sumItems } from '../domain/diet/totals';
import { csrfToken } from './auth-helpers';
import { feedApp } from './feed-helpers';
import { send } from './roster-helpers';

type Agent = ReturnType<typeof request.agent>;

/** 17:30Z on 14 Dec 2026 is 23:00 IST on the 14th. */
export const NOW = new Date('2026-12-14T06:00:00Z');
export const TODAY = '2026-12-14';

export const FOOD: EstimateOutcome = {
  kind: 'food',
  attempts: 1,
  usage: { inputTokens: 1800, outputTokens: 400, thoughtTokens: 10 },
  note: 'Oil is hard to judge.',
  items: [
    {
      name: 'Roti',
      portion: '2 medium (~80 g)',
      grams: 80,
      kcal: 240,
      proteinG: 8,
      carbsG: 48,
      fatG: 3,
      confidence: 'high',
      fromLabel: false,
    },
    {
      name: 'Dal tadka',
      portion: '1 katori',
      grams: 150,
      kcal: 180,
      proteinG: 9,
      carbsG: 24,
      fatG: 5,
      confidence: 'low',
      fromLabel: false,
    },
  ],
};
export const NOT_FOOD: EstimateOutcome = {
  kind: 'not_food',
  attempts: 1,
  usage: { inputTokens: 900, outputTokens: 20, thoughtTokens: 0 },
};

type Step = EstimateOutcome | DietAiError | 'hang';

/** A scripted client: plays its steps in order (the last one repeats) and records every call. */
export class FakeNutritionAi implements NutritionAi {
  mode: NutritionAi['mode'] = 'gemini';
  model: string | null = 'fake-model';
  calls: { req: EstimateRequest; aborted: () => boolean }[] = [];
  private steps: Step[];

  constructor(...steps: Step[]) {
    this.steps = steps.length ? steps : [FOOD];
  }

  script(...steps: Step[]) {
    this.steps = steps;
    this.calls = [];
  }

  async estimate(req: EstimateRequest, signal?: AbortSignal): Promise<EstimateOutcome> {
    this.calls.push({ req, aborted: () => !!signal?.aborted });
    const step = this.steps[Math.min(this.calls.length - 1, this.steps.length - 1)]!;
    if (step === 'hang') {
      return new Promise((_res, rej) =>
        signal?.addEventListener('abort', () => rej(new DietAiError('failed', 'aborted'))),
      );
    }
    if (step instanceof DietAiError) throw step;
    return step;
  }
}

export function offAi(): FakeNutritionAi {
  const ai = new FakeNutritionAi(new DietAiError('unavailable', 'off'));
  ai.mode = 'off';
  ai.model = null;
  return ai;
}

/** An app with a fake AI and a fixed clock. Call cleanup() in afterAll. */
export async function dietApp(opts: { ai?: NutritionAi; clock?: () => Date } = {}) {
  const ai = opts.ai ?? new FakeNutritionAi();
  const clock = opts.clock ?? (() => NOW);
  const ctx = await feedApp({ nutritionAi: ai, clock });
  return { ...ctx, ai: ai as FakeNutritionAi };
}

export const item = (o: Record<string, unknown> = {}) => ({
  name: 'Roti',
  portion: '2 medium',
  grams: 80,
  kcal: 240,
  proteinG: 8,
  carbsG: 48,
  fatG: 3,
  ...o,
});

export const mealBody = (o: Record<string, unknown> = {}) => ({
  clientId: randomUUID(),
  date: TODAY,
  slot: 'lunch',
  items: [item()],
  ...o,
});

export async function postMeal(agent: Agent, body: Record<string, unknown> = mealBody()) {
  return send(agent, 'post', '/api/diet/meals', body);
}

export async function consent(memberId: Types.ObjectId | string) {
  await User.updateOne(
    { _id: memberId },
    { dietAiConsent: { version: DIET_CONSENT_VERSION, at: NOW } },
  );
}

/** Builds the multipart POST /diet/analyze without sending it (so a test can abort it). */
export async function analyzeRequest(
  agent: Agent,
  jpeg: Buffer,
  fields: Record<string, string> = {},
) {
  const token = await csrfToken(agent);
  const f = { clientId: randomUUID(), date: TODAY, slot: 'lunch', ...fields };
  let req = agent.post('/api/diet/analyze').set('X-CSRF-Token', token);
  for (const [k, v] of Object.entries(f)) req = req.field(k, v);
  return { req: req.attach('file', jpeg, { filename: 'meal.jpg', contentType: 'image/jpeg' }) };
}

/** Sends it and waits for the response. */
export async function analyzeAs(agent: Agent, jpeg: Buffer, fields: Record<string, string> = {}) {
  return (await analyzeRequest(agent, jpeg, fields)).req;
}

/** Meals straight into the database. */
export async function seedMeals(
  memberId: Types.ObjectId | string,
  meals: {
    date?: string;
    slot?: 'breakfast' | 'lunch' | 'dinner' | 'custom';
    customLabel?: string;
    status?: 'draft' | 'logged';
    source?: 'ai' | 'edited' | 'manual';
    kcal?: number;
    photoMediaId?: Types.ObjectId | null;
    createdAt?: Date;
    draftExpiresAt?: Date | null;
  }[],
) {
  const rows = [];
  for (const m of meals) {
    const items = [
      {
        name: 'Item',
        portion: '',
        grams: null,
        kcal: m.kcal ?? 300,
        proteinG: 10,
        carbsG: 30,
        fatG: 5,
        confidence: null,
        fromLabel: false,
      },
    ];
    rows.push(
      await MealLog.create({
        memberId,
        clientId: randomUUID(),
        date: m.date ?? TODAY,
        slot: m.slot ?? 'lunch',
        customLabel: m.slot === 'custom' ? (m.customLabel ?? 'Shake') : null,
        status: m.status ?? 'logged',
        source: m.source ?? 'manual',
        items,
        totals: sumItems(items),
        photoMediaId: m.photoMediaId ?? null,
        draftExpiresAt: m.draftExpiresAt ?? null,
        ...(m.createdAt ? { createdAt: m.createdAt } : {}),
      }),
    );
  }
  return rows;
}

/** A pending meal photo row whose files exist in the store. */
export async function seedMealPhoto(
  ownerId: Types.ObjectId | string,
  store: { put: (k: string, b: Buffer, t: string) => Promise<void> },
  opts: { status?: 'pending' | 'attached'; createdAt?: Date; expiresAt?: Date | null } = {},
) {
  const id = randomUUID();
  const v = (n: string) => ({
    key: `meal/test/${id}/${n}.webp`,
    width: 100,
    height: 100,
    bytes: 4,
  });
  const variants = { full: v('full'), medium: v('medium'), thumb: v('thumb') };
  for (const x of Object.values(variants))
    await store.put(x.key, Buffer.from('webp'), 'image/webp');
  return Media.create({
    ownerId,
    kind: 'meal',
    status: opts.status ?? 'pending',
    clientId: id,
    width: 100,
    height: 100,
    blurhash: 'L00000fQfQfQfQfQfQfQfQfQfQfQ',
    variants,
    expiresAt: opts.expiresAt ?? null,
    createdAt: opts.createdAt ?? NOW,
  });
}
