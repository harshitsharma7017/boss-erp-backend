import { describe, expect, it } from 'vitest';
import { XP_MAX_LEVEL } from '../../contract';
import { desiredEvents, isoWeekKey, type XpFacts } from './events';
import { levelFor, levelProgress, levelStart } from './levels';
import { xpRules } from './rules';

const facts = (over: Partial<XpFacts> = {}): XpFacts => ({
  checkInDates: [],
  meals: [],
  measurementDates: [],
  badges: [],
  ...over,
});
const meal = (id: string, date: string, minute: number, slot = 'lunch' as const) => ({
  id,
  date,
  slot,
  createdAt: new Date(Date.UTC(2026, 11, 1, 6, minute)),
});
const total = (e: { xp: number }[]) => e.reduce((s, x) => s + x.xp, 0);
const of = (events: ReturnType<typeof desiredEvents>, source: string) =>
  events.filter((e) => e.source === source);

describe('XP rules (RB-20)', () => {
  it('lists the preview values, with challenges not yet available', () => {
    expect(xpRules()).toEqual([
      { id: 'check_in', xp: 20, perDay: null, perWeek: null, available: true },
      { id: 'streak_day', xp: 5, perDay: null, perWeek: null, available: true },
      { id: 'meal', xp: 5, perDay: 3, perWeek: null, available: true },
      { id: 'measurement', xp: 10, perDay: null, perWeek: 1, available: true },
      { id: 'badge', xp: 50, perDay: null, perWeek: null, available: true },
      { id: 'challenge', xp: 100, perDay: null, perWeek: null, available: false },
    ]);
  });

  it('check-in: 20 XP for each live date, none for a challenge', () => {
    const e = desiredEvents(
      facts({ checkInDates: ['2026-12-10', '2026-12-10', '2026-12-11'] }),
      '2026-01-01',
    );
    expect(of(e, 'check_in').map((x) => [x.ref, x.xp])).toEqual([
      ['2026-12-10', 20],
      ['2026-12-11', 20],
    ]);
    expect(of(e, 'challenge')).toHaveLength(0);
  });

  it('streak day: a check-in 3 days after the last one has one, 4 days after has none', () => {
    const three = desiredEvents(
      facts({ checkInDates: ['2026-12-01', '2026-12-04'] }),
      '2026-01-01',
    );
    expect(of(three, 'streak_day').map((x) => x.ref)).toEqual(['2026-12-04']);
    expect(total(three)).toBe(20 + 20 + 5);
    const four = desiredEvents(facts({ checkInDates: ['2026-12-01', '2026-12-05'] }), '2026-01-01');
    expect(of(four, 'streak_day')).toHaveLength(0);
    expect(total(four)).toBe(40);
  });

  it('streak day: the first check-in never has one; a window cut keeps the run before it', () => {
    const e = desiredEvents(
      facts({ checkInDates: ['2026-12-01', '2026-12-02', '2026-12-03'] }),
      '2026-12-02',
    );
    expect(of(e, 'check_in').map((x) => x.ref)).toEqual(['2026-12-02', '2026-12-03']);
    expect(of(e, 'streak_day').map((x) => x.ref)).toEqual(['2026-12-02', '2026-12-03']);
    expect(
      of(desiredEvents(facts({ checkInDates: ['2026-12-01'] }), '2026-01-01'), 'streak_day'),
    ).toHaveLength(0);
  });

  it('meal: 5 XP each, the 3rd earns and the 4th of a day earns 0, by creation time', () => {
    const meals = [
      meal('m4', '2026-12-10', 40),
      meal('m1', '2026-12-10', 10),
      meal('m3', '2026-12-10', 30),
      meal('m2', '2026-12-10', 20),
      meal('n1', '2026-12-11', 5),
    ];
    const e = of(desiredEvents(facts({ meals }), '2026-01-01'), 'meal');
    expect(e.map((x) => x.ref).sort()).toEqual(['m1', 'm2', 'm3', 'n1']);
    expect(e.every((x) => x.xp === 5 && x.mealSlot === 'lunch')).toBe(true);
  });

  it('a draft earns 0: drafts are never passed in, and the engine counts only what it is given', () => {
    // The service loads status "logged" meals only; here an empty list gives nothing.
    expect(of(desiredEvents(facts({ meals: [] }), '2026-01-01'), 'meal')).toHaveLength(0);
  });

  it('measurement: the first in an ISO week earns 10, a second in the same week earns 0', () => {
    // 2026-12-14 is a Monday, 2026-12-20 a Sunday: one week. 2026-12-21 starts the next.
    const e = of(
      desiredEvents(
        facts({ measurementDates: ['2026-12-16', '2026-12-14', '2026-12-20', '2026-12-21'] }),
        '2026-01-01',
      ),
      'measurement',
    );
    expect(e.map((x) => [x.ref, x.date, x.xp])).toEqual([
      ['2026-W51', '2026-12-14', 10],
      ['2026-W52', '2026-12-21', 10],
    ]);
  });

  it('badge: 50 XP once per badge, on the IST day it was awarded', () => {
    const e = of(
      desiredEvents(
        facts({
          badges: [
            { badgeId: 'first_visit', awardedAt: new Date('2026-12-10T18:31:00Z') }, // 00:01 IST on the 11th
            { badgeId: 'first_visit', awardedAt: new Date('2026-12-12T05:00:00Z') },
            { badgeId: 'week_streak', awardedAt: new Date('2026-12-10T18:29:00Z') }, // 23:59 IST on the 10th
          ],
        }),
        '2026-01-01',
      ),
      'badge',
    );
    expect(e.map((x) => [x.badgeId, x.date, x.xp])).toEqual([
      ['week_streak', '2026-12-10', 50],
      ['first_visit', '2026-12-11', 50],
    ]);
  });

  it('keeps only events on or after the window start', () => {
    const e = desiredEvents(
      facts({ checkInDates: ['2026-11-01', '2026-12-10'], measurementDates: ['2026-11-02'] }),
      '2026-12-01',
    );
    expect(e.map((x) => x.ref)).toEqual(['2026-12-10']);
  });
});

describe('isoWeekKey', () => {
  it('follows ISO 8601, across year ends', () => {
    expect(isoWeekKey('2026-12-14')).toBe('2026-W51');
    expect(isoWeekKey('2026-12-27')).toBe('2026-W52');
    expect(isoWeekKey('2026-12-28')).toBe('2026-W53');
    expect(isoWeekKey('2027-01-03')).toBe('2026-W53');
    expect(isoWeekKey('2027-01-04')).toBe('2027-W01');
    expect(isoWeekKey('2024-12-30')).toBe('2025-W01');
  });
});

describe('levels (RB-21)', () => {
  it('starts level n at 50 x n x (n - 1)', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(levelStart)).toEqual([
      0, 100, 300, 600, 1000, 1500, 2100, 2800, 3600, 4500,
    ]);
  });

  it('levelFor at 99 / 100 / 2099 / 2100 / 2800', () => {
    expect([0, 99, 100, 2099, 2100, 2800].map(levelFor)).toEqual([1, 1, 2, 6, 7, 8]);
  });

  it('gives the progress to the next level, and null at level 50', () => {
    expect(levelProgress(2340)).toEqual({ level: 7, levelStartXp: 2100, nextLevelXp: 2800 });
    expect(levelProgress(0)).toEqual({ level: 1, levelStartXp: 0, nextLevelXp: 100 });
    const top = levelStart(XP_MAX_LEVEL);
    expect(levelProgress(top - 1).level).toBe(49);
    expect(levelProgress(top)).toEqual({ level: 50, levelStartXp: top, nextLevelXp: null });
    expect(levelProgress(top * 10)).toEqual({ level: 50, levelStartXp: top, nextLevelXp: null });
  });

  it('is monotonic and exact around every boundary', () => {
    for (let n = 2; n <= XP_MAX_LEVEL; n++) {
      expect(levelFor(levelStart(n) - 1)).toBe(n - 1);
      expect(levelFor(levelStart(n))).toBe(n);
    }
  });
});
