import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WATER_LOG_RETENTION_DAYS } from '../domain/water/rules';
import { closeTestDb, connectTestDb } from '../test/helpers';
import { User } from './user';
import { WaterLog } from './water-log';

beforeAll(async () => {
  await connectTestDb();
  await WaterLog.syncIndexes();
});
afterAll(closeTestDb);

describe('water_logs model (RB-06)', () => {
  it('has a unique (memberId, date) index and a TTL on createdAt of 400 days', async () => {
    const indexes = await WaterLog.collection.indexes();
    const unique = indexes.find((i) => i.unique && i.key.memberId === 1 && i.key.date === 1);
    expect(unique).toBeDefined();
    const ttl = indexes.find((i) => i.key.createdAt === 1);
    expect(ttl?.expireAfterSeconds).toBe(WATER_LOG_RETENTION_DAYS * 86_400);
  });

  it('refuses a second row for the same member and day', async () => {
    const memberId = new Types.ObjectId();
    await WaterLog.create({ memberId, date: '2026-12-18', ml: 500 });
    await expect(WaterLog.create({ memberId, date: '2026-12-18', ml: 750 })).rejects.toMatchObject({
      code: 11000,
    });
    await WaterLog.create({ memberId, date: '2026-12-17', ml: 750 });
    await WaterLog.create({ memberId: new Types.ObjectId(), date: '2026-12-18', ml: 750 });
  });

  it('refuses a negative total and one over 10,000 ml', async () => {
    const memberId = new Types.ObjectId();
    await expect(WaterLog.create({ memberId, date: '2026-12-01', ml: -1 })).rejects.toThrow();
    await expect(WaterLog.create({ memberId, date: '2026-12-02', ml: 10_001 })).rejects.toThrow();
  });

  it('adds an optional member goal to users, null by default', () => {
    const u = new User({ role: 'member', firstName: 'A', email: 'a@x.test' });
    expect(u.waterGoalMl).toBeNull();
  });
});
