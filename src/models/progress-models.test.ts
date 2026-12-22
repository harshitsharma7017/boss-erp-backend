import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeTestDb, connectTestDb } from '../test/helpers';
import { BadgeAward } from './badge-award';
import { BodyMeasurement } from './body-measurement';
import { ProgressInsight } from './progress-insight';

beforeAll(async () => {
  await connectTestDb();
  await Promise.all([
    BodyMeasurement.syncIndexes(),
    ProgressInsight.syncIndexes(),
    BadgeAward.syncIndexes(),
  ]);
});
afterAll(closeTestDb);
beforeEach(async () => {
  await Promise.all([
    BodyMeasurement.deleteMany({}),
    ProgressInsight.deleteMany({}),
    BadgeAward.deleteMany({}),
  ]);
});

const oid = () => new Types.ObjectId();
// Rows are built loosely so the tests can pass values the types forbid.
const measure = (o: Record<string, unknown>) => new BodyMeasurement(o).save();
const award = (o: Record<string, unknown>) => new BadgeAward(o).save();
const insight = (o: Record<string, unknown>) => new ProgressInsight(o).save();

describe('phase F models', () => {
  it('keeps one measurement per member per day', async () => {
    const memberId = oid();
    const base = { memberId, recordedBy: memberId, recordedByRole: 'member', weightKg: 80 };
    await measure({ ...base, date: '2026-12-18' });
    await expect(measure({ ...base, date: '2026-12-18' })).rejects.toThrow(/E11000/);
    await measure({ ...base, date: '2026-12-17' });
    await measure({ ...base, memberId: oid(), date: '2026-12-18' });
    await expect(measure({ ...base, date: '2026-12-16', weightKg: 19 })).rejects.toThrow();
  });

  it('awards a badge once per member', async () => {
    const memberId = oid();
    const row = { memberId, badgeId: 'first_visit', awardedAt: new Date(), rulesVersion: 1 };
    await award(row);
    await expect(award(row)).rejects.toThrow(/E11000/);
    await award({ ...row, badgeId: 'visits_10' });
    await expect(award({ ...row, badgeId: 'hydration' })).rejects.toThrow();
  });

  it('keeps one insight set per member, day and language, expiring after 30 days', async () => {
    const memberId = oid();
    const row = {
      memberId,
      date: '2026-12-18',
      lang: 'en',
      items: [{ area: 'body', text: 'Steady.' }],
      nextStep: 'Weigh in on Mondays.',
      model: 'stub',
    };
    await insight(row);
    await expect(insight(row)).rejects.toThrow(/E11000/);
    await insight({ ...row, lang: 'hi' });
    const ttl = (await ProgressInsight.collection.indexes()).find((i) => i.expireAfterSeconds);
    expect(ttl?.expireAfterSeconds).toBe(30 * 86_400);
  });
});
