import { describe, expect, it } from 'vitest';
import { WATER_LOG_RETENTION_DAYS, waterEditAllowed, zeroFill } from './rules';

describe('waterEditAllowed', () => {
  it('allows today and the 6 days before, nothing older and nothing in the future', () => {
    expect(waterEditAllowed('2026-12-18', '2026-12-18')).toBe(true);
    expect(waterEditAllowed('2026-12-12', '2026-12-18')).toBe(true);
    expect(waterEditAllowed('2026-12-11', '2026-12-18')).toBe(false);
    expect(waterEditAllowed('2026-12-19', '2026-12-18')).toBe(false);
  });

  it('crosses a month and a year boundary', () => {
    expect(waterEditAllowed('2026-12-26', '2027-01-01')).toBe(true);
    expect(waterEditAllowed('2026-12-25', '2027-01-01')).toBe(false);
  });
});

describe('zeroFill', () => {
  it('fills the gaps, oldest first, today last', () => {
    const rows = [
      { date: '2026-12-18', ml: 1250 },
      { date: '2026-12-16', ml: 3000 },
      { date: '2026-11-01', ml: 500 },
    ];
    expect(zeroFill(rows, '2026-12-18', 4)).toEqual([
      { date: '2026-12-15', ml: 0 },
      { date: '2026-12-16', ml: 3000 },
      { date: '2026-12-17', ml: 0 },
      { date: '2026-12-18', ml: 1250 },
    ]);
  });

  it('gives 7 zero rows for no data', () => {
    const out = zeroFill([], '2026-12-18', 7);
    expect(out).toHaveLength(7);
    expect(out[0]!.date).toBe('2026-12-12');
    expect(out.every((d) => d.ml === 0)).toBe(true);
  });
});

it('keeps water totals for about 13 months', () => {
  expect(WATER_LOG_RETENTION_DAYS).toBe(400);
});
