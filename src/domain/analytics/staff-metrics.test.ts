import { describe, expect, it } from 'vitest';
import { istMonthRange, metricAllowedForRole, targetMonthAllowed } from './staff-metrics';

describe('metricAllowedForRole', () => {
  it('keeps active clients for trainers and the sales metrics for admins', () => {
    expect(metricAllowedForRole('trainer', 'active_clients')).toBe(true);
    expect(metricAllowedForRole('admin', 'active_clients')).toBe(false);
    expect(metricAllowedForRole('admin', 'memberships_sold')).toBe(true);
    expect(metricAllowedForRole('admin', 'collections')).toBe(true);
    expect(metricAllowedForRole('trainer', 'collections')).toBe(false);
    expect(metricAllowedForRole('trainer', 'custom')).toBe(true);
    expect(metricAllowedForRole('admin', 'custom')).toBe(true);
    expect(metricAllowedForRole('owner', 'custom')).toBe(false);
    expect(metricAllowedForRole('member', 'custom')).toBe(false);
  });
});

describe('istMonthRange', () => {
  it('starts and ends at IST midnight, so 18:29Z on the last day is still in the month', () => {
    const r = istMonthRange('2026-12');
    expect(r.from.toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(r.to.toISOString()).toBe('2026-12-31T18:30:00.000Z');
    const edge = (iso: string) => {
      const t = new Date(iso).getTime();
      return t >= r.from.getTime() && t < r.to.getTime();
    };
    expect(edge('2026-12-31T18:29:59Z')).toBe(true);
    expect(edge('2026-12-31T18:30:00Z')).toBe(false);
    expect(edge('2026-11-30T18:29:59Z')).toBe(false);
    expect(edge('2026-11-30T18:30:00Z')).toBe(true);
  });
  it('rolls over the year', () => {
    expect(istMonthRange('2026-12').to).toEqual(istMonthRange('2027-01').from);
    expect(istMonthRange('2028-02').to.toISOString()).toBe('2028-02-29T18:30:00.000Z');
  });
});

describe('targetMonthAllowed', () => {
  it('allows the past, this month and three months ahead, not four', () => {
    expect(targetMonthAllowed('2026-12', '2026-12-17')).toBe(true);
    expect(targetMonthAllowed('2026-01', '2026-12-17')).toBe(true);
    expect(targetMonthAllowed('2027-03', '2026-12-17')).toBe(true);
    expect(targetMonthAllowed('2027-04', '2026-12-17')).toBe(false);
    // The IST month, not the UTC one, decides: 00:30 IST on 1 January.
    expect(targetMonthAllowed('2027-04', '2027-01-01')).toBe(true);
  });
});
