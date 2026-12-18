import { describe, expect, it } from 'vitest';
import { EXPENSE_CATEGORIES, financeReportSchema } from '../../contract';
import { buildFinanceReport, duesAsOf } from './finance-report';

describe('duesAsOf', () => {
  it('is the last day of a past month and today for the current one', () => {
    expect(duesAsOf('2026-11', '2026-12-17')).toBe('2026-11-30');
    expect(duesAsOf('2026-02', '2026-12-17')).toBe('2026-02-28');
    expect(duesAsOf('2028-02', '2028-12-17')).toBe('2028-02-29');
    expect(duesAsOf('2026-12', '2026-12-17')).toBe('2026-12-17');
    expect(duesAsOf('2026-12', '2026-12-31')).toBe('2026-12-31');
    expect(duesAsOf('2026-12', '2027-01-01')).toBe('2026-12-31');
  });
});

describe('buildFinanceReport', () => {
  const base = {
    months: ['2026-10', '2026-11', '2026-12'],
    today: '2026-12-17',
    income: {},
    expenses: [],
    billed: {},
    memberships: [],
    payments: [],
  };

  it('gives zero rows, every category and a valid shape when there is no data', () => {
    const r = buildFinanceReport(base);
    expect(financeReportSchema.safeParse(r).success).toBe(true);
    expect(
      r.months.every((m) => m.incomePaise + m.expensesPaise + m.duesOutstandingPaise === 0),
    ).toBe(true);
    expect(r.byCategory.map((c) => c.category)).toEqual([...EXPENSE_CATEGORIES]);
    expect(r.months.map((m) => m.partial)).toEqual([false, false, true]);
    expect(r.currentMonth).toBe('2026-12');
    expect(r.totals).toEqual({
      incomePaise: 0,
      expensesPaise: 0,
      profitPaise: 0,
      billedPaise: 0,
      closingDuesPaise: 0,
    });
  });

  it('profit goes negative in a loss-making month and the totals are exact sums', () => {
    const r = buildFinanceReport({
      ...base,
      income: { '2026-10': 500, '2026-11': 100 },
      expenses: [
        { month: '2026-10', category: 'rent', total: 200 },
        { month: '2026-11', category: 'rent', total: 200 },
        { month: '2026-11', category: 'marketing', total: 50 },
      ],
      billed: { '2026-10': 700 },
    });
    expect(r.months.map((m) => m.profitPaise)).toEqual([300, -150, 0]);
    expect(r.totals).toMatchObject({
      incomePaise: 600,
      expensesPaise: 450,
      profitPaise: 150,
      billedPaise: 700,
    });
    const rent = r.byCategory.find((c) => c.category === 'rent')!;
    expect(rent).toMatchObject({ months: [200, 200, 0], totalPaise: 400 });
    expect(r.byCategory.reduce((n, c) => n + c.totalPaise, 0)).toBe(r.totals.expensesPaise);
  });

  it('measures dues at each month end from the same rows, and closes on the last month', () => {
    const r = buildFinanceReport({
      ...base,
      memberships: [
        { id: 'a', soldOn: '2026-10-31', pricePaise: 1000, priorPaidPaise: 0 },
        { id: 'b', soldOn: '2026-12-17', pricePaise: 500, priorPaidPaise: 100 },
        { id: 'c', soldOn: '2026-12-18', pricePaise: 9999, priorPaidPaise: 0 },
      ],
      payments: [
        { membershipId: 'a', receivedOn: '2026-11-30', amountPaise: 300 },
        { membershipId: 'a', receivedOn: '2026-12-01', amountPaise: 200 },
        { membershipId: 'zz', receivedOn: '2026-10-01', amountPaise: 9999 },
      ],
    });
    expect(r.months.map((m) => m.duesOutstandingPaise)).toEqual([1000, 700, 500 + 400]);
    expect(r.totals.closingDuesPaise).toBe(900);
  });
});
