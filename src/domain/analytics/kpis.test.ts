import { describe, expect, it } from 'vitest';
import { KPI_KEYS } from '../../contract';
import {
  KPI_KIND,
  buildKpis,
  daysElapsed,
  kpiAsOf,
  kpiStatus,
  percentOf,
  perDay,
  targetAllowed,
  type KpiFacts,
} from './kpis';

const facts: KpiFacts = {
  revenuePaise: 5000000,
  newMembers: 4,
  endedMemberships: 3,
  renewedMemberships: 2,
  activeMembers: 40,
  checkIns: 170,
  leadsCreated: 8,
  leadsEnrolled: 2,
  collectedPaise: 900000,
  billedPaise: 1200000,
};

describe('kpiStatus (ANA-12)', () => {
  it('judges a cumulative KPI by pace: at f = 0.5 half the target is on track', () => {
    expect(kpiStatus('cumulative', 50, 100, 0.5)).toBe('on_track');
    expect(kpiStatus('cumulative', 49, 100, 0.5)).toBe('behind');
    expect(kpiStatus('cumulative', 0, 100, 0)).toBe('on_track');
    expect(kpiStatus('cumulative', 100, 100, 1)).toBe('on_track');
    expect(kpiStatus('cumulative', 99, 100, 1)).toBe('behind');
  });
  it('is not thrown by float error at an exact pace boundary', () => {
    expect(kpiStatus('cumulative', 15, 31, 15 / 31)).toBe('on_track');
    expect(kpiStatus('cumulative', 1500, 3100, 15 / 31)).toBe('on_track');
  });
  it('judges levels and rates against the target itself, whatever the pace', () => {
    for (const kind of ['level', 'rate'] as const) {
      expect(kpiStatus(kind, 70, 70, 0.1)).toBe('on_track');
      expect(kpiStatus(kind, 69.9, 70, 1)).toBe('behind');
    }
  });
  it('says no_target without a target and no_data without an actual, no_target first', () => {
    expect(kpiStatus('rate', 50, null, 1)).toBe('no_target');
    expect(kpiStatus('rate', null, 70, 1)).toBe('no_data');
    expect(kpiStatus('rate', null, null, 1)).toBe('no_target');
    expect(kpiStatus('cumulative', 0, 0, 0.5)).toBe('on_track');
  });
  it('treats revenue and new members as cumulative, the rest as level or rate', () => {
    expect(KPI_KIND.revenue).toBe('cumulative');
    expect(KPI_KIND.new_members).toBe('cumulative');
    expect(KPI_KIND.active_members).toBe('level');
    expect(KPI_KIND.avg_daily_checkins).toBe('level');
    expect(KPI_KIND.renewal_rate).toBe('rate');
    expect(KPI_KIND.lead_conversion).toBe('rate');
    expect(KPI_KIND.collection_rate).toBe('rate');
  });
});

describe('rates and averages', () => {
  it('rounds a percent to one decimal, half up, and is null with nothing to divide', () => {
    expect(percentOf(2, 3)).toBe(66.7);
    expect(percentOf(1, 16)).toBe(6.3);
    expect(percentOf(0, 5)).toBe(0);
    expect(percentOf(5, 5)).toBe(100);
    expect(percentOf(0, 0)).toBeNull();
  });
  it('averages per elapsed day to one decimal, null before the month', () => {
    expect(perDay(170, 17)).toBe(10);
    expect(perDay(100, 3)).toBe(33.3);
    expect(perDay(0, 5)).toBe(0);
    expect(perDay(5, 0)).toBeNull();
  });
  it('counts elapsed days with today included, a whole month once past, none in the future', () => {
    expect(daysElapsed('2026-12', '2026-12-17')).toBe(17);
    expect(daysElapsed('2026-12', '2026-12-01')).toBe(1);
    expect(daysElapsed('2026-11', '2026-12-17')).toBe(30);
    expect(daysElapsed('2028-02', '2028-03-01')).toBe(29);
    expect(daysElapsed('2027-01', '2026-12-17')).toBe(0);
    expect(kpiAsOf('2026-12', '2026-12-17')).toBe('2026-12-17');
    expect(kpiAsOf('2026-11', '2026-12-17')).toBe('2026-11-30');
  });
});

describe('buildKpis', () => {
  it('returns the seven tiles in order with units, pace and statuses (mid month)', () => {
    const k = buildKpis('2026-12', '2026-12-17', facts, {
      revenue: 10000000,
      new_members: 10,
      renewal_rate: 70,
      active_members: 50,
    });
    expect(k.month).toBe('2026-12');
    expect(k.tiles.map((t) => t.kpi)).toEqual([...KPI_KEYS]);
    const by = Object.fromEntries(k.tiles.map((t) => [t.kpi, t]));
    expect(by.revenue).toMatchObject({ actual: 5000000, target: 10000000, unit: 'paise' });
    // 17 of 31 days gone: pace is 54.8 % of the target, and half is below that.
    expect(by.revenue!.elapsedFraction).toBeCloseTo(17 / 31, 10);
    expect(by.revenue!.status).toBe('behind');
    expect(by.new_members!.status).toBe('behind'); // 4 < 10 x 17/31
    expect(by.renewal_rate).toMatchObject({ actual: 66.7, unit: 'percent', status: 'behind' });
    expect(by.active_members!.status).toBe('behind');
    expect(by.avg_daily_checkins).toMatchObject({ actual: 10, unit: 'per_day', target: null });
    expect(by.avg_daily_checkins!.status).toBe('no_target');
    expect(by.lead_conversion).toMatchObject({ actual: 25, status: 'no_target' });
    expect(by.collection_rate!.actual).toBe(75);
  });
  it('is on track when pace is met even if the month target is not', () => {
    const k = buildKpis('2026-12', '2026-12-17', facts, { revenue: 9000000, new_members: 7 });
    expect(k.tiles[0]!.status).toBe('on_track'); // 5,000,000 >= 9,000,000 x 17/31
    expect(k.tiles[1]!.status).toBe('on_track'); // 4 >= 7 x 17/31 = 3.84
  });
  it('shows a rate with nothing behind it as null and no_data', () => {
    const empty: KpiFacts = {
      ...facts,
      endedMemberships: 0,
      renewedMemberships: 0,
      leadsCreated: 0,
      leadsEnrolled: 0,
      billedPaise: 0,
      collectedPaise: 0,
    };
    const k = buildKpis('2026-12', '2026-12-17', empty, {
      renewal_rate: 80,
      lead_conversion: 20,
      collection_rate: 90,
    });
    for (const key of ['renewal_rate', 'lead_conversion', 'collection_rate']) {
      const t = k.tiles.find((x) => x.kpi === key)!;
      expect(t.actual).toBeNull();
      expect(t.status).toBe('no_data');
    }
  });
  it('compares the rounded actual, so 66.7 against 67 is behind and 67.0 against 67 is not', () => {
    const base = { ...facts, endedMemberships: 3, renewedMemberships: 2 };
    expect(buildKpis('2026-12', '2026-12-17', base, { renewal_rate: 67 }).tiles[2]!.status).toBe(
      'behind',
    );
    expect(buildKpis('2026-12', '2026-12-17', base, { renewal_rate: 66 }).tiles[2]!.status).toBe(
      'on_track',
    );
  });
  it('treats a past month as fully elapsed and the first day as 1/31', () => {
    const past = buildKpis('2026-11', '2026-12-17', facts, { revenue: 5000000 });
    expect(past.tiles[0]).toMatchObject({ elapsedFraction: 1, status: 'on_track' });
    expect(past.tiles[4]!.actual).toBe(5.7); // 170 / 30 days
    const first = buildKpis('2026-12', '2026-12-01', facts, {});
    expect(first.tiles[0]!.elapsedFraction).toBeCloseTo(1 / 31, 10);
  });
});

describe('targetAllowed', () => {
  it('holds each KPI to its bounds and decimals', () => {
    expect(targetAllowed('revenue', 20000000)).toBe(true);
    expect(targetAllowed('revenue', 0)).toBe(false);
    expect(targetAllowed('revenue', 1000000001)).toBe(false);
    expect(targetAllowed('revenue', 1.5)).toBe(false);
    expect(targetAllowed('renewal_rate', 0)).toBe(true);
    expect(targetAllowed('renewal_rate', 100)).toBe(true);
    expect(targetAllowed('renewal_rate', 101)).toBe(false);
    expect(targetAllowed('renewal_rate', 70.5)).toBe(false);
    expect(targetAllowed('avg_daily_checkins', 12.5)).toBe(true);
    expect(targetAllowed('avg_daily_checkins', 12.55)).toBe(false);
    expect(targetAllowed('avg_daily_checkins', 0.1)).toBe(true);
    expect(targetAllowed('avg_daily_checkins', 0.05)).toBe(false);
    expect(targetAllowed('new_members', 10001)).toBe(false);
    expect(targetAllowed('new_members', Number.NaN)).toBe(false);
  });
});
