import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { istInstant } from '../../domain/attendance';
import { addDays, todayIst } from '../../domain/roster-rules';
import { Attendance } from '../../models/attendance';
import { RosterEntry } from '../../models/roster-entry';
import { closeTestDb, connectTestDb } from '../../test/helpers';
import { runMissedSweep } from './missed-sweep';

const TODAY = todayIst();
const YESTERDAY = addDays(TODAY, -1);
const trainerId = new Types.ObjectId();

beforeAll(async () => {
  await connectTestDb();
  await Promise.all([Attendance.syncIndexes(), RosterEntry.syncIndexes()]);
});
afterAll(closeTestDb);
beforeEach(async () => {
  await Promise.all([Attendance.deleteMany({}), RosterEntry.deleteMany({})]);
});

const entry = (date: string, segments: { start: string; end: string }[], id = trainerId) =>
  RosterEntry.create({ trainerId: id, date, shiftCode: 'CUSTOM', segments });

describe('runMissedSweep (R-13)', () => {
  it('marks ended segments with no scan, and a rerun marks 0', async () => {
    await entry(TODAY, [{ start: '06:00', end: '10:00' }]);
    expect(await runMissedSweep(istInstant(TODAY, '09:59'))).toBe(0);
    expect(await runMissedSweep(istInstant(TODAY, '10:00'))).toBe(1);
    expect(await runMissedSweep(istInstant(TODAY, '10:05'))).toBe(0);
    const [rec] = await Attendance.find({});
    expect(rec).toMatchObject({
      status: 'missed',
      source: 'system',
      scannedAt: null,
      lateMinutes: 0,
      date: TODAY,
      segment: 0,
    });
  });

  it('does not touch a scanned segment and handles split shifts per segment', async () => {
    const e = await entry(TODAY, [
      { start: '06:00', end: '10:00' },
      { start: '17:00', end: '21:00' },
    ]);
    await Attendance.create({
      rosterEntryId: e._id,
      trainerId,
      date: TODAY,
      segment: 0,
      segmentTimes: { start: '06:00', end: '10:00' },
      status: 'late',
      scannedAt: istInstant(TODAY, '06:20'),
      lateMinutes: 20,
      source: 'qr',
    });
    expect(await runMissedSweep(istInstant(TODAY, '12:00'))).toBe(0);
    expect(await runMissedSweep(istInstant(TODAY, '21:30'))).toBe(1);
    const recs = await Attendance.find({}).sort({ segment: 1 });
    expect(recs.map((r) => [r.segment, r.status])).toEqual([
      [0, 'late'],
      [1, 'missed'],
    ]);
  });

  it('covers yesterday and today, but not older days or Off days', async () => {
    await entry(YESTERDAY, [{ start: '06:00', end: '10:00' }]);
    await entry(addDays(TODAY, -2), [{ start: '06:00', end: '10:00' }]);
    await entry(addDays(TODAY, -3), []);
    await entry(TODAY, [{ start: '06:00', end: '10:00' }], new Types.ObjectId());
    expect(await runMissedSweep(istInstant(TODAY, '23:00'))).toBe(2);
    expect(await Attendance.countDocuments({ date: addDays(TODAY, -2) })).toBe(0);
  });
});
