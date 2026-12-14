import { describe, expect, it } from 'vitest';
import { addDays, todayIst } from '../roster-rules';
import { competitionRank, rankWindow } from './rank';
import { computeStreakStats, streakView } from './streak';

const D0 = '2026-12-01';
const days = (...offsets: number[]) => offsets.map((n) => addDays(D0, n));
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => addDays(D0, from + i));

describe('computeStreakStats (C-04)', () => {
  it('daily for 18 days gives 18', () => {
    expect(computeStreakStats(range(0, 17))).toMatchObject({
      total: 18,
      runDays: 18,
      runStartDate: D0,
      runLastDate: addDays(D0, 17),
      bestDays: 18,
    });
  });

  it('two rest days keep the run, three break it', () => {
    expect(computeStreakStats(days(0, 3, 6)).runDays).toBe(3);
    const broken = computeStreakStats(days(0, 1, 5));
    expect([broken.runDays, broken.runStartDate, broken.bestDays]).toEqual([1, addDays(D0, 5), 2]);
  });

  it('counts gym days, ignores duplicates and order', () => {
    expect(computeStreakStats(days(4, 0, 2, 2)).runDays).toBe(3);
  });

  it('best survives a break; ties keep the later run', () => {
    const s = computeStreakStats([...range(0, 4), ...range(10, 14), ...range(20, 21)]);
    expect([s.runDays, s.bestDays, s.bestEndDate]).toEqual([2, 5, addDays(D0, 14)]);
  });

  it('a voided middle day splits a run only when the gap gets too long', () => {
    const all = range(0, 4);
    expect(computeStreakStats(all.filter((d) => d !== addDays(D0, 2))).runDays).toBe(4);
    const sparse = days(0, 3, 6);
    expect(computeStreakStats(sparse.filter((d) => d !== addDays(D0, 3))).runDays).toBe(1);
  });

  it('no dates gives zeros', () => {
    expect(computeStreakStats([])).toMatchObject({ total: 0, runDays: 0, bestDays: 0 });
  });
});

describe('streakView (C-04)', () => {
  const stats = computeStreakStats(range(0, 9)); // last check-in D0+9, 10 days
  const on = (n: number) => streakView(stats, addDays(D0, n));

  it('none without check-ins', () => {
    expect(streakView(null, D0)).toEqual({
      state: 'none',
      current: 0,
      best: 0,
      checkedInToday: false,
      lastCheckInDate: null,
      restDaysLeft: null,
    });
  });

  it('active and checked in today', () => {
    expect(on(9)).toMatchObject({
      state: 'active',
      current: 10,
      checkedInToday: true,
      restDaysLeft: 2,
    });
  });

  it('counts down rest days, at risk on the third day, ended on the fourth', () => {
    expect(on(10)).toMatchObject({ state: 'active', current: 10, restDaysLeft: 2 });
    expect(on(11)).toMatchObject({ state: 'active', restDaysLeft: 1 });
    expect(on(12)).toMatchObject({ state: 'at_risk', current: 10, restDaysLeft: 0 });
    expect(on(13)).toMatchObject({ state: 'ended', current: 0, best: 10, restDaysLeft: null });
    expect(on(13).lastCheckInDate).toBe(addDays(D0, 9));
  });
});

describe('IST day boundary (C-03)', () => {
  it('18:29 and 18:31 UTC fall on different IST days', () => {
    const before = todayIst(new Date('2026-12-14T18:29:00Z'));
    const after = todayIst(new Date('2026-12-14T18:31:00Z'));
    expect([before, after]).toEqual(['2026-12-14', '2026-12-15']);
  });
});

describe('rank (C-06)', () => {
  it('uses 30 days including today', () => {
    expect(rankWindow('2026-12-30')).toEqual({ from: '2026-12-01', to: '2026-12-30' });
  });

  it('competition ranking: 10, 10, 7 give 1, 1, 3; no visits is unranked', () => {
    expect([competitionRank(10, 0), competitionRank(10, 0), competitionRank(7, 2)]).toEqual([
      1, 1, 3,
    ]);
    expect(competitionRank(0, 5)).toBeNull();
  });
});
