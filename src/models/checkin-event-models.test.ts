import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeTestDb, connectTestDb } from '../test/helpers';
import { CheckIn } from './check-in';
import { CheckInStats } from './check-in-stats';
import { GymEventModel } from './event';
import { User } from './user';

beforeAll(async () => {
  await connectTestDb();
  await Promise.all([CheckIn, CheckInStats, GymEventModel].map((m) => m.syncIndexes()));
});
afterAll(closeTestDb);

describe('check-ins', () => {
  it('allows one live check-in per member and day, and a new one after a void', async () => {
    const memberId = new Types.ObjectId();
    const row = { memberId, date: '2026-12-14', at: new Date() };
    const first = await CheckIn.create(row);
    await expect(CheckIn.create(row)).rejects.toMatchObject({ code: 11000 });
    await CheckIn.updateOne({ _id: first._id }, { voidedAt: new Date() });
    await expect(CheckIn.create(row)).resolves.toBeTruthy();
    await expect(CheckIn.create({ ...row, date: '2026-12-15' })).resolves.toBeTruthy();
  });

  it('keeps one stats row per member', async () => {
    const memberId = new Types.ObjectId();
    await CheckInStats.create({ memberId, total: 1, runDays: 1, bestDays: 1 });
    await expect(
      CheckInStats.create({ memberId, total: 2, runDays: 2, bestDays: 2 }),
    ).rejects.toMatchObject({ code: 11000 });
  });
});

describe('events', () => {
  it('defaults to scheduled with no photo and is unique per creator and clientId', async () => {
    const createdBy = new Types.ObjectId();
    const base = {
      title: 'HYROX Bootcamp',
      date: '2026-12-15',
      startTime: '06:00',
      endTime: '07:00',
      startsAt: new Date('2026-12-15T00:30:00Z'),
      endsAt: new Date('2026-12-15T01:30:00Z'),
      location: 'Boss Gandhipark',
      createdBy,
      updatedBy: createdBy,
      clientId: 'c-1',
    };
    const e = await GymEventModel.create(base);
    expect(e).toMatchObject({
      status: 'scheduled',
      photo: null,
      description: '',
      cancelledAt: null,
    });
    await expect(GymEventModel.create(base)).rejects.toMatchObject({ code: 11000 });
  });

  it('members are in the ranking by default', () => {
    expect(new User({ role: 'member', firstName: 'A', email: 'a@b.c' }).rankingOptOut).toBe(false);
  });
});
