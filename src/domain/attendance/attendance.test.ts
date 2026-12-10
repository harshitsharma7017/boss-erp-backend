import { describe, expect, it } from 'vitest';
import { classifyScan, decideMissed, istInstant } from './index';

const DATE = '2027-01-05';
const MORNING = [{ start: '06:00', end: '12:00' }];
const SPLIT = [
  { start: '06:00', end: '10:00' },
  { start: '17:00', end: '21:00' },
];
const at = (time: string, extraMin = 0) =>
  new Date(istInstant(DATE, time).getTime() + extraMin * 60_000);
const scan = (segments: typeof MORNING, scannedAt: Date, graceMinutes = 0) =>
  classifyScan({ date: DATE, segments, scannedAt, graceMinutes });

describe('istInstant', () => {
  it('is UTC+05:30', () => {
    expect(istInstant(DATE, '06:00').toISOString()).toBe('2027-01-05T00:30:00.000Z');
  });
});

describe('classifyScan', () => {
  it('R-12: 5 minutes early and exactly at start are on time', () => {
    expect(scan(MORNING, at('06:00', -5))).toMatchObject({ status: 'on_time', lateMinutes: 0 });
    expect(scan(MORNING, at('06:00'))).toMatchObject({ status: 'on_time' });
  });

  it('R-11: 10 minutes after start is late by 10; part minutes round up', () => {
    expect(scan(MORNING, at('06:00', 10))).toMatchObject({ status: 'late', lateMinutes: 10 });
    expect(scan(MORNING, new Date(at('06:00').getTime() + 10 * 60_000 + 1))).toMatchObject({
      lateMinutes: 11,
    });
  });

  it('grace edges: within grace is on time, one minute after is late', () => {
    expect(scan(MORNING, at('06:00', 5), 5)).toMatchObject({ status: 'on_time' });
    expect(scan(MORNING, at('06:00', 6), 5)).toMatchObject({ status: 'late', lateMinutes: 6 });
  });

  it('window opens 60 minutes before start and closes at end', () => {
    expect(scan(MORNING, at('06:00', -61)).kind).toBe('outside_window');
    expect(scan(MORNING, at('06:00', -60)).kind).toBe('match');
    expect(scan(MORNING, at('12:00', -1)).kind).toBe('match');
    expect(scan(MORNING, at('12:00')).kind).toBe('outside_window');
  });

  it('split: the earliest segment whose window contains the scan wins', () => {
    expect(scan(SPLIT, at('09:00'))).toMatchObject({ segment: 0, status: 'late' });
    expect(scan(SPLIT, at('16:30'))).toMatchObject({ segment: 1, status: 'on_time' });
    expect(scan(SPLIT, at('13:00')).kind).toBe('outside_window');
  });

  it('no segments', () => {
    expect(scan([], at('06:00')).kind).toBe('no_segments');
  });
});

describe('decideMissed (R-13)', () => {
  const entries = [{ id: 'e1', trainerId: 't1', date: DATE, segments: SPLIT }];

  it('marks a segment at its end, not one millisecond before', () => {
    const end = istInstant(DATE, '10:00');
    expect(decideMissed({ entries, attendance: [], now: new Date(end.getTime() - 1) })).toEqual([]);
    const atEnd = decideMissed({ entries, attendance: [], now: end });
    expect(atEnd).toHaveLength(1);
    expect(atEnd[0]).toMatchObject({ entryId: 'e1', segment: 0 });
  });

  it('works per segment and skips recorded ones', () => {
    const now = istInstant(DATE, '23:00');
    const both = decideMissed({ entries, attendance: [], now });
    expect(both.map((m) => m.segment)).toEqual([0, 1]);
    const one = decideMissed({ entries, attendance: [{ rosterEntryId: 'e1', segment: 0 }], now });
    expect(one.map((m) => m.segment)).toEqual([1]);
  });
});
