import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeTestDb, connectTestDb } from '../test/helpers';
import { Attendance } from './attendance';
import { PushSubscription } from './push-subscription';
import { Request } from './request';

beforeAll(async () => {
  await connectTestDb();
  await Promise.all([
    Request.syncIndexes(),
    Attendance.syncIndexes(),
    PushSubscription.syncIndexes(),
  ]);
});
afterAll(closeTestDb);

const id = () => new Types.ObjectId();

describe('sprint 2 indexes', () => {
  it('allows one pending request per trainer and date, but not after it is decided', async () => {
    const trainerId = id();
    const base = { trainerId, type: 'day_off' as const, date: '2027-01-05', reason: 'x' };
    const first = await Request.create(base);
    await expect(Request.create(base)).rejects.toMatchObject({ code: 11000 });
    await Request.updateOne({ _id: first._id }, { status: 'cancelled' });
    await expect(Request.create(base)).resolves.toBeTruthy();
  });

  it('keeps one attendance record per entry and segment', async () => {
    const base = {
      rosterEntryId: id(),
      trainerId: id(),
      date: '2027-01-05',
      segment: 0,
      segmentTimes: { start: '06:00', end: '12:00' },
      status: 'on_time' as const,
      source: 'qr' as const,
    };
    await Attendance.create(base);
    await expect(Attendance.create(base)).rejects.toMatchObject({ code: 11000 });
    await expect(Attendance.create({ ...base, segment: 1 })).resolves.toBeTruthy();
  });

  it('keeps one push subscription per endpoint', async () => {
    const sub = {
      userId: id(),
      endpoint: 'https://push.example/1',
      keys: { p256dh: 'a', auth: 'b' },
    };
    await PushSubscription.create(sub);
    await expect(PushSubscription.create({ ...sub, userId: id() })).rejects.toMatchObject({
      code: 11000,
    });
  });
});
