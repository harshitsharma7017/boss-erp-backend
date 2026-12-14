import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { addDays } from './domain/roster-rules';
import { AuditLog } from './models/audit-log';
import { CheckIn } from './models/check-in';
import { CheckInStats } from './models/check-in-stats';
import { User } from './models/user';
import { createMember, memberAgent } from './test/buddy-helpers';
import { seedCheckIns, syncCheckInIndexes } from './test/checkin-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';
import { myRank } from './services/checkins/rank';

const TODAY = '2026-12-14';
const app = createApp({ env: testEnv(), clock: () => new Date('2026-12-14T06:00:00Z') });
const ids: Record<string, string> = {};
const daysBack = (n: number, offset = 0) =>
  Array.from({ length: n }, (_, i) => addDays(TODAY, -(i + offset)));

beforeAll(async () => {
  await connectTestDb();
  await syncCheckInIndexes();
  for (const name of ['Aarav', 'Kabir', 'Rohan', 'Meera', 'Ishaan', 'Diya']) {
    ids[name] = (await createMember(name)).id;
  }
});
afterAll(closeTestDb);
beforeEach(async () => {
  await CheckIn.deleteMany({});
  await CheckInStats.deleteMany({});
  await User.updateMany({}, { rankingOptOut: false, status: 'active' });
  await seedCheckIns(ids.Aarav!, daysBack(10));
  await seedCheckIns(ids.Kabir!, daysBack(10, 2));
  await seedCheckIns(ids.Rohan!, daysBack(7));
  // Outside the 30-day window: does not count.
  await seedCheckIns(ids.Meera!, daysBack(20, 30));
});

describe('myRank (C-06)', () => {
  it('ranks 10, 10, 7 as 1, 1, 3 among the members with visits', async () => {
    expect(await myRank(ids.Aarav!, TODAY)).toEqual({
      status: 'ranked',
      rank: 1,
      rankedCount: 3,
      visits: 10,
      windowDays: 30,
    });
    expect((await myRank(ids.Kabir!, TODAY)).rank).toBe(1);
    expect((await myRank(ids.Rohan!, TODAY)).rank).toBe(3);
    expect(await myRank(ids.Meera!, TODAY)).toMatchObject({
      status: 'unranked',
      rank: null,
      visits: 0,
    });
  });

  it('voided days do not count', async () => {
    await CheckIn.updateOne(
      { memberId: ids.Kabir, date: addDays(TODAY, -2) },
      { voidedAt: new Date() },
    );
    expect((await myRank(ids.Kabir!, TODAY)).rank).toBe(2);
  });

  it('opted-out and suspended members are not counted for others', async () => {
    await User.updateOne({ _id: ids.Aarav }, { rankingOptOut: true });
    await User.updateOne({ _id: ids.Kabir }, { status: 'suspended' });
    expect(await myRank(ids.Rohan!, TODAY)).toMatchObject({ rank: 1, rankedCount: 1 });
    expect(await myRank(ids.Aarav!, TODAY)).toEqual({
      status: 'opted_out',
      rank: null,
      rankedCount: null,
      visits: 10,
      windowDays: 30,
    });
  });
});

describe('/api/members/me/preferences', () => {
  it('reads and toggles the ranking opt-out with an audit row', async () => {
    const diya = await memberAgent(app, 'Diya');
    expect((await diya.get('/api/members/me/preferences')).body).toEqual({ rankingOptOut: false });
    const res = await send(diya, 'patch', '/api/members/me/preferences', { rankingOptOut: true });
    expect([res.status, res.body]).toEqual([200, { rankingOptOut: true }]);
    expect((await User.findById(ids.Diya).lean())!.rankingOptOut).toBe(true);
    const row = await AuditLog.findOne({ action: 'member.ranking_preference' }).lean();
    expect(row).toMatchObject({ before: { rankingOptOut: false }, after: { rankingOptOut: true } });
    await send(diya, 'patch', '/api/members/me/preferences', { rankingOptOut: true });
    expect(await AuditLog.countDocuments({ action: 'member.ranking_preference' })).toBe(1);
    expect((await send(diya, 'patch', '/api/members/me/preferences', {})).status).toBe(400);
  });
});
