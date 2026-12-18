import { describe, expect, it } from 'vitest';
import { costPerLead } from './leads';
import { conversionByMonth, conversionRate } from './sales';

const TODAY = '2026-12-17';
const ended = (id: string, endDate: string) => ({ id, endDate });
const none = new Map<string, number>();

describe('conversionByMonth (the 3 to 12 month rule)', () => {
  const months = ['2026-09', '2026-10', '2026-11', '2026-12'];

  it('counts toYear, toOther and notRenewed per end month, with the rate', () => {
    const rows = conversionByMonth(
      months,
      [
        ended('a', '2026-10-05'),
        ended('b', '2026-10-20'),
        ended('c', '2026-10-31'),
        ended('d', '2026-10-31'),
      ],
      new Map([
        ['a', 12],
        ['b', 24], // 24 months is still "1 year or more"
        ['c', 1],
      ]),
      TODAY,
    );
    const oct = rows.find((r) => r.month === '2026-10')!;
    expect(oct).toMatchObject({
      ended: 4,
      toYear: 2,
      toOther: 1,
      notRenewed: 1,
      pending: 0,
      rate: 0.5,
      partial: false,
    });
    expect(rows.map((r) => r.month)).toEqual(months);
  });

  it('gives a null rate, never NaN, for a month where nothing ended', () => {
    const rows = conversionByMonth(months, [], none, TODAY);
    expect(rows.every((r) => r.rate === null && r.ended === 0)).toBe(true);
    expect(conversionRate(0, 0)).toBeNull();
    expect(conversionRate(1, 4)).toBe(0.25);
  });

  it('leaves out a membership that ends today or later: it has not ended', () => {
    const rows = conversionByMonth(
      months,
      [ended('a', TODAY), ended('b', '2026-12-31'), ended('c', '2026-12-16')],
      none,
      TODAY,
    );
    const dec = rows.at(-1)!;
    expect(dec.ended).toBe(1); // only the one that ended on the 16th
    expect(dec.partial).toBe(true);
  });

  it('flags as pending the not-renewed ones that ended within the 30-day renewal window', () => {
    const rows = conversionByMonth(
      months,
      [
        ended('recent', '2026-12-10'), // 7 days ago: can still renew
        ended('edge', '2026-11-17'), // exactly 30 days ago: still in the window
        ended('lapsed', '2026-11-16'), // 31 days ago: lapsed
        ended('renewed', '2026-12-01'),
      ],
      new Map([['renewed', 12]]),
      TODAY,
    );
    const nov = rows.find((r) => r.month === '2026-11')!;
    const dec = rows.find((r) => r.month === '2026-12')!;
    expect([nov.notRenewed, nov.pending]).toEqual([2, 1]);
    expect([dec.notRenewed, dec.pending, dec.toYear]).toEqual([1, 1, 1]);
  });

  it('ignores memberships outside the requested months', () => {
    const rows = conversionByMonth(
      ['2026-11'],
      [ended('a', '2026-10-31'), ended('b', '2026-11-01')],
      none,
      TODAY,
    );
    expect(rows[0]!.ended).toBe(1);
  });

  it('is not partial for a past month and is for the current one, on any real date', () => {
    expect(conversionByMonth(['2026-11'], [], none, '2026-12-01')[0]!.partial).toBe(false);
    expect(conversionByMonth(['2026-12'], [], none, '2026-12-01')[0]!.partial).toBe(true);
    // The IST day has already rolled into the next month.
    expect(conversionByMonth(['2027-01'], [], none, '2027-01-01')[0]!.partial).toBe(true);
  });
});

describe('costPerLead', () => {
  it('divides spend by leads in whole paise, rounding half up', () => {
    expect(costPerLead(1500000, 30)).toEqual({ cplPaise: 50000, cplReason: null });
    expect(costPerLead(100, 3)).toEqual({ cplPaise: 33, cplReason: null });
    expect(costPerLead(5, 2)).toEqual({ cplPaise: 3, cplReason: null });
  });

  it('is null with a reason for no leads (no divide by zero) and for no spend entered', () => {
    expect(costPerLead(1500000, 0)).toEqual({ cplPaise: null, cplReason: 'no_leads' });
    expect(costPerLead(0, 0)).toEqual({ cplPaise: null, cplReason: 'no_leads' });
    expect(costPerLead(0, 10)).toEqual({ cplPaise: null, cplReason: 'no_spend' });
  });
});
