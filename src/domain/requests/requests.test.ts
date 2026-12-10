import { describe, expect, it } from 'vitest';
import { DEFAULT_SHIFT_SEGMENTS, type EntrySnap } from '../../contract';
import { applyRequest, type DayEntry } from './apply';
import { computeImpact } from './impact';
import { weekDates } from '../roster-rules';
import { DEFAULT_SETTINGS } from '../settings';

const snap = (
  code: 'MORNING' | 'EVENING' | 'SPLIT' | 'OFF',
  note: string | null = null,
): EntrySnap => ({
  shiftCode: code,
  shiftTypeId: `type-${code}`,
  segments: DEFAULT_SHIFT_SEGMENTS[code],
  note,
});
const DATE = '2027-01-05'; // Tuesday
const entry = (trainerId: string, s: EntrySnap): DayEntry => ({ trainerId, date: DATE, ...s });
const OFF = snap('OFF');

describe('applyRequest', () => {
  it('swap exchanges the two days (R-08)', () => {
    const changes = applyRequest({
      type: 'swap',
      requesterId: 'a',
      partnerId: 'b',
      date: DATE,
      entries: [entry('a', snap('MORNING')), entry('b', snap('EVENING'))],
      offShift: OFF,
    });
    expect(changes).toHaveLength(2);
    expect(changes[0]).toMatchObject({
      trainerId: 'a',
      before: snap('MORNING'),
      after: snap('EVENING'),
    });
    expect(changes[1]).toMatchObject({
      trainerId: 'b',
      before: snap('EVENING'),
      after: snap('MORNING'),
    });
  });

  it('a gap swaps as a gap', () => {
    const changes = applyRequest({
      type: 'swap',
      requesterId: 'a',
      partnerId: 'b',
      date: DATE,
      entries: [entry('a', snap('MORNING'))],
      offShift: OFF,
    });
    expect(changes).toEqual([
      { trainerId: 'a', date: DATE, before: snap('MORNING'), after: null },
      { trainerId: 'b', date: DATE, before: null, after: snap('MORNING') },
    ]);
  });

  it('identical days and two gaps change nothing', () => {
    const same = applyRequest({
      type: 'swap',
      requesterId: 'a',
      partnerId: 'b',
      date: DATE,
      entries: [entry('a', snap('MORNING')), entry('b', snap('MORNING'))],
      offShift: OFF,
    });
    expect(same).toEqual([]);
    expect(
      applyRequest({
        type: 'swap',
        requesterId: 'a',
        partnerId: 'b',
        date: DATE,
        entries: [],
        offShift: OFF,
      }),
    ).toEqual([]);
  });

  it('a swap without a partner is an error', () => {
    expect(() =>
      applyRequest({
        type: 'swap',
        requesterId: 'a',
        partnerId: null,
        date: DATE,
        entries: [],
        offShift: OFF,
      }),
    ).toThrow();
  });

  it('day_off makes the requester Off (R-09), also from a gap', () => {
    const [change] = applyRequest({
      type: 'day_off',
      requesterId: 'a',
      partnerId: null,
      date: DATE,
      entries: [entry('a', snap('SPLIT'))],
      offShift: OFF,
    });
    expect(change).toEqual({ trainerId: 'a', date: DATE, before: snap('SPLIT'), after: OFF });
    const [fromGap] = applyRequest({
      type: 'day_off',
      requesterId: 'a',
      partnerId: null,
      date: DATE,
      entries: [],
      offShift: OFF,
    });
    expect(fromGap).toMatchObject({ before: null, after: OFF });
  });
});

describe('computeImpact', () => {
  const dates = weekDates('2027-01-04');
  const base = {
    dates,
    trainerIds: ['a', 'b'],
    blocks: DEFAULT_SETTINGS.blocks,
    coverRules: [
      { block: 'MORNING' as const, dayType: 'WEEKDAY' as const, requiredCount: 1 },
      { block: 'EVENING' as const, dayType: 'WEEKDAY' as const, requiredCount: 1 },
      { block: 'MORNING' as const, dayType: 'SUNDAY' as const, requiredCount: 1 },
      { block: 'EVENING' as const, dayType: 'SUNDAY' as const, requiredCount: 1 },
    ],
    trainers: [
      { id: 'a', firstName: 'Ann' },
      { id: 'b', firstName: 'Bo' },
    ],
  };

  it('reports cover, hours and flags before and after', () => {
    const entries = [
      { trainerId: 'a', date: DATE, ...snap('MORNING') },
      { trainerId: 'b', date: DATE, ...snap('OFF') },
    ];
    const changes = applyRequest({
      type: 'day_off',
      requesterId: 'a',
      partnerId: null,
      date: DATE,
      entries,
      offShift: OFF,
    });
    const impact = computeImpact({ ...base, entries }, changes, DATE);
    const morning = impact.cover.find((c) => c.block === 'MORNING')!;
    expect(morning).toMatchObject({
      onFloorBefore: 1,
      onFloorAfter: 0,
      shortBefore: false,
      shortAfter: true,
    });
    expect(impact.hours).toEqual([{ trainerId: 'a', firstName: 'Ann', before: 360, after: 0 }]);
    expect(impact.flagsAdded).toContainEqual(
      expect.objectContaining({ type: 'SHORT_COVER', date: DATE, block: 'MORNING' }),
    );
    expect(impact.changes[0]!.firstName).toBe('Ann');
  });
});
