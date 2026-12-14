import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MEAL_LOG_RETENTION_DAYS } from '../domain/diet/constants';
import { closeTestDb, connectTestDb } from '../test/helpers';
import { DietAiUsage } from './diet-ai-usage';
import { MealLog } from './meal-log';
import { Media } from './media';
import { User } from './user';

beforeAll(async () => {
  await connectTestDb();
  await Promise.all([MealLog, DietAiUsage, Media, User].map((m) => m.syncIndexes()));
});
afterAll(closeTestDb);

const id = () => new Types.ObjectId();
const meal = (o: Record<string, unknown> = {}): never =>
  ({
    memberId: id(),
    clientId: 'c-1',
    date: '2026-12-14',
    slot: 'lunch',
    status: 'logged',
    source: 'manual',
    items: [{ name: 'Roti', kcal: 240, proteinG: 8, carbsG: 48, fatG: 3 }],
    totals: { kcal: 240, proteinG: 8, carbsG: 48, fatG: 3 },
    ...o,
  }) as never;

describe('meal logs', () => {
  it('defaults and validates', async () => {
    const m = await MealLog.create(meal());
    expect(m).toMatchObject({ photoMediaId: null, draftExpiresAt: null, aiModel: null });
    expect(m.items[0]).toMatchObject({
      portion: '',
      grams: null,
      confidence: null,
      fromLabel: false,
    });
    await expect(MealLog.create(meal({ clientId: 'c-2', slot: 'snack' }))).rejects.toThrow();
    await expect(MealLog.create(meal({ clientId: 'c-3', status: 'gone' }))).rejects.toThrow();
  });

  it('keeps one meal per member and clientId', async () => {
    const memberId = id();
    await MealLog.create(meal({ memberId, clientId: 'dup' }));
    await expect(MealLog.create(meal({ memberId, clientId: 'dup' }))).rejects.toMatchObject({
      code: 11000,
    });
    await expect(MealLog.create(meal({ clientId: 'dup' }))).resolves.toBeTruthy();
  });

  it('has the day index and both TTL indexes', async () => {
    const idx = await MealLog.collection.indexes();
    expect(idx.map((i) => Object.keys(i.key).join(','))).toContain('memberId,date,status');
    const unique = idx.find((i) => i.key.memberId === 1 && i.key.clientId === 1);
    expect(unique?.unique).toBe(true);
    const draft = idx.find((i) => i.key.draftExpiresAt === 1);
    expect(draft?.expireAfterSeconds).toBe(0);
    const log = idx.find((i) => i.key.createdAt === 1);
    expect(log?.expireAfterSeconds).toBe(MEAL_LOG_RETENTION_DAYS * 86_400);
  });
});

describe('diet ai usage', () => {
  it('is unique per member and day, has a 90 day TTL, and the upsert at the limit is a duplicate key', async () => {
    const idx = await DietAiUsage.collection.indexes();
    expect(idx.find((i) => i.key.memberId === 1 && i.key.date === 1)?.unique).toBe(true);
    expect(idx.find((i) => i.key.createdAt === 1)?.expireAfterSeconds).toBe(90 * 86_400);

    const memberId = id();
    const reserve = () =>
      DietAiUsage.findOneAndUpdate(
        { memberId, date: '2026-12-14', count: { $lt: 2 } },
        { $inc: { count: 1 }, $setOnInsert: { createdAt: new Date() } },
        { upsert: true, returnDocument: 'after' },
      );
    expect((await reserve())?.count).toBe(1);
    expect((await reserve())?.count).toBe(2);
    await expect(reserve()).rejects.toMatchObject({ code: 11000 });
  });
});

describe('user diet fields', () => {
  it('default to null, so goals fall back to the defaults and AI is not consented', async () => {
    const u = await User.create({ role: 'member', firstName: 'Aarav', email: 'a@diet.test' });
    expect(u.nutritionGoals).toBeNull();
    expect(u.dietAiConsent).toBeNull();
  });
});
