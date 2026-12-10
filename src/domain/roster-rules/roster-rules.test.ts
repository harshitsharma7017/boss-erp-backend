import { describe, expect, it } from 'vitest';
import { DEFAULT_SHIFT_SEGMENTS, type Segment } from '../../contract';
import { DEFAULT_SETTINGS } from '../settings';
import {
  computeWeek,
  coverByDayBlock,
  currentWeekStart,
  dayTypeOf,
  isMonday,
  overlaps,
  segmentMinutes,
  todayIst,
  toMinutes,
  trainerFlags,
  weekDates,
  weeklyMinutes,
  type CoverRuleInput,
  type WeekEntry,
} from './index';

const seg = (start: string, end: string): Segment => ({ start, end });
const blocks = DEFAULT_SETTINGS.blocks;
const rules: CoverRuleInput[] = (['MORNING', 'EVENING'] as const).flatMap((block) =>
  (['WEEKDAY', 'SUNDAY'] as const).map((dayType) => ({
    block,
    dayType,
    requiredCount: DEFAULT_SETTINGS.coverRequired[dayType],
  })),
);
const dates = weekDates('2026-12-07'); // Mon..Sun
const entry = (trainerId: string, date: string, code: string, segments: Segment[]): WeekEntry => ({
  trainerId,
  date,
  shiftCode: code,
  segments,
});
const morning = DEFAULT_SHIFT_SEGMENTS.MORNING;

describe('time and week helpers', () => {
  it('computes minutes and strict overlap', () => {
    expect(toMinutes('06:30')).toBe(390);
    expect(segmentMinutes(seg('06:00', '10:00'))).toBe(240);
    expect(overlaps(seg('06:00', '10:00'), blocks.MORNING)).toBe(true);
    expect(overlaps(seg('12:00', '16:00'), blocks.MORNING)).toBe(false);
    expect(overlaps(seg('12:00', '16:00'), blocks.EVENING)).toBe(false);
    expect(overlaps(seg('11:30', '15:00'), blocks.MORNING)).toBe(true);
  });

  it('week helpers use IST (Sunday 20:00 UTC is already Monday)', () => {
    expect(currentWeekStart(new Date('2026-12-10T08:00:00Z'))).toBe('2026-12-07');
    expect(currentWeekStart(new Date('2026-12-13T20:00:00Z'))).toBe('2026-12-14');
    expect(todayIst(new Date('2026-12-13T20:00:00Z'))).toBe('2026-12-14');
    expect(weekDates('2026-12-07')[6]).toBe('2026-12-13');
    expect(isMonday('2026-12-07')).toBe(true);
    expect(isMonday('2026-12-08')).toBe(false);
    expect(dayTypeOf('2026-12-12')).toBe('WEEKDAY');
    expect(dayTypeOf('2026-12-13')).toBe('SUNDAY');
  });
});

describe('cover (R-03, R-04, R-05)', () => {
  const cover = (entries: WeekEntry[], r = rules) =>
    coverByDayBlock({ dates, entries, blocks, coverRules: r });
  const cell = (c: ReturnType<typeof cover>, date: string, block: 'MORNING' | 'EVENING') =>
    c.find((x) => x.date === date && x.block === block)!;

  it('returns 14 cells', () => expect(cover([])).toHaveLength(14));

  it('R-03: 2 of 3 on a Tuesday is short', () => {
    const e = ['a', 'b'].map((t) => entry(t, '2026-12-08', 'MORNING', morning));
    expect(cell(cover(e), '2026-12-08', 'MORNING')).toEqual({
      date: '2026-12-08',
      block: 'MORNING',
      required: 3,
      onFloor: 2,
      short: true,
    });
  });

  it('R-04: 2 of 2 on Sunday is not short; a rule of 3 makes it short', () => {
    const e = ['a', 'b'].map((t) => entry(t, '2026-12-13', 'MORNING', morning));
    expect(cell(cover(e), '2026-12-13', 'MORNING')).toMatchObject({ required: 2, short: false });
    const three = rules.map((r) => (r.dayType === 'SUNDAY' ? { ...r, requiredCount: 3 } : r));
    expect(cell(cover(e, three), '2026-12-13', 'MORNING')).toMatchObject({ short: true });
  });

  it('R-05: split counts in both blocks for 480 min; boundary touch counts for neither', () => {
    const split = DEFAULT_SHIFT_SEGMENTS.SPLIT;
    const c = cover([entry('a', '2026-12-08', 'SPLIT', split)]);
    expect(cell(c, '2026-12-08', 'MORNING').onFloor).toBe(1);
    expect(cell(c, '2026-12-08', 'EVENING').onFloor).toBe(1);
    expect(weeklyMinutes([{ segments: split }])).toBe(480);
    const touch = cover([entry('a', '2026-12-08', 'CUSTOM', [seg('12:00', '16:00')])]);
    expect(cell(touch, '2026-12-08', 'MORNING').onFloor).toBe(0);
    expect(cell(touch, '2026-12-08', 'EVENING').onFloor).toBe(0);
  });

  it('counts a trainer once per block even with two overlapping segments', () => {
    const c = cover([
      entry('a', '2026-12-08', 'CUSTOM', [seg('06:00', '08:00'), seg('09:00', '11:00')]),
    ]);
    expect(cell(c, '2026-12-08', 'MORNING').onFloor).toBe(1);
  });
});

describe('hours and flags (R-06, R-07)', () => {
  const week = (segmentsPerDay: Segment[]) =>
    dates.map((d, i) =>
      entry('t', d, 'CUSTOM', i < segmentsPerDay.length ? [segmentsPerDay[i]!] : []),
    );

  it('R-06: 2880 is not flagged, 2910 is; half-hours add up', () => {
    const base = Array.from({ length: 6 }, () => seg('06:00', '14:00')); // 48 h
    const e48 = [...base.slice(0, 5), seg('06:00', '14:00')];
    const flags = (m: number) =>
      trainerFlags({ trainerId: 't', dates, entries: week(e48), minutes: m }).filter(
        (f) => f.type === 'OVER_48',
      );
    expect(weeklyMinutes(week(e48))).toBe(2880);
    expect(flags(2880)).toHaveLength(0);
    expect(flags(2910)).toEqual([{ type: 'OVER_48', trainerId: 't', minutes: 2910 }]);
    const half = [...e48.slice(0, 5), seg('06:00', '14:30')];
    expect(weeklyMinutes(week(half))).toBe(2910);
  });

  it('R-07: no OFF gives the flag, adding OFF clears it, a gap is not Off', () => {
    const noOff = dates.map((d) => entry('t', d, 'MORNING', morning));
    const f = (entries: WeekEntry[]) =>
      trainerFlags({ trainerId: 't', dates, entries, minutes: weeklyMinutes(entries) });
    expect(f(noOff).map((x) => x.type)).toEqual(['NO_WEEKLY_OFF']);
    const withOff = [...noOff.slice(0, 6), entry('t', dates[6]!, 'OFF', [])];
    expect(f(withOff)).toEqual([]);
    const gap = noOff.slice(0, 6); // Sunday unassigned
    expect(
      f(gap)
        .map((x) => x.type)
        .sort(),
    ).toEqual(['GAP', 'NO_WEEKLY_OFF']);
  });

  it('all three flags can apply together', () => {
    const e = dates.map((d) => entry('t', d, 'SPLIT', DEFAULT_SHIFT_SEGMENTS.SPLIT));
    const types = trainerFlags({ trainerId: 't', dates, entries: e, minutes: 3360 }).map(
      (x) => x.type,
    );
    expect(types).toEqual(['OVER_48', 'NO_WEEKLY_OFF']);
    expect(
      trainerFlags({ trainerId: 't', dates, entries: [], minutes: 3000 }).map((x) => x.type),
    ).toContain('OVER_48');
  });
});

describe('computeWeek', () => {
  it('adds SHORT_COVER flags and the near-limit band (44 h < m <= 48 h)', () => {
    const six = (m: string) => seg('06:00', m);
    const entries = [
      ...dates.slice(0, 5).map((d) => entry('a', d, 'CUSTOM', [six('14:00')])), // 40 h
      entry('a', dates[5]!, 'CUSTOM', [six('10:30')]), // +4.5 h = 44.5 h
      entry('a', dates[6]!, 'OFF', []),
    ];
    const r = computeWeek({ dates, trainerIds: ['a'], entries, blocks, coverRules: rules });
    expect(r.trainers[0]).toEqual({ trainerId: 'a', minutes: 2670, nearLimit: true });
    expect(r.cover).toHaveLength(14);
    expect(r.flags.filter((f) => f.type === 'SHORT_COVER')).toHaveLength(
      r.cover.filter((c) => c.short).length,
    );
    const idle = computeWeek({ dates, trainerIds: ['b'], entries: [], blocks, coverRules: rules });
    expect(idle.trainers[0]!.nearLimit).toBe(false);
  });
});
