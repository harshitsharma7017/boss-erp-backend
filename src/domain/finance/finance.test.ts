import { describe, expect, it } from 'vitest';
import { OVERDUE_WINDOW_DAYS } from '../../contract';
import { trainerLoad } from '../trainers/load';
import { balancePaise, outstandingAt } from './dues';
import {
  elapsedFraction,
  financialYear,
  istMonth,
  membershipEndDate,
  monthBounds,
  monthsBetween,
} from './dates';
import {
  daysBetween,
  defaultRenewalStart,
  membershipKind,
  membershipState,
  overlaps,
  renewalState,
  saleDateAllowed,
} from './membership';
import { discountPaise, offerApplies } from './pricing';
import { formatReceiptNo, referenceAllowed } from './receipt';

describe('membershipEndDate (FIN-04)', () => {
  it('is the day before the same day-of-month later', () => {
    expect(membershipEndDate('2026-01-15', 3)).toBe('2026-04-14');
    expect(membershipEndDate('2026-01-28', 1)).toBe('2026-02-27');
    expect(membershipEndDate('2026-01-01', 1)).toBe('2026-01-31');
    expect(membershipEndDate('2026-12-17', 12)).toBe('2027-12-16');
  });
  it('clamps to the last day when the day does not exist', () => {
    expect(membershipEndDate('2026-01-31', 1)).toBe('2026-02-28');
    expect(membershipEndDate('2026-03-31', 1)).toBe('2026-04-30');
    expect(membershipEndDate('2026-08-31', 6)).toBe('2027-02-28');
  });
  it('handles leap years', () => {
    expect(membershipEndDate('2028-01-31', 1)).toBe('2028-02-29');
    expect(membershipEndDate('2028-02-29', 12)).toBe('2029-02-28');
    expect(membershipEndDate('2027-02-28', 12)).toBe('2028-02-27');
    expect(membershipEndDate('2028-01-30', 1)).toBe('2028-02-29');
  });
  it('rolls over the year and the 24-month maximum', () => {
    expect(membershipEndDate('2026-11-15', 3)).toBe('2027-02-14');
    expect(membershipEndDate('2026-12-01', 24)).toBe('2028-11-30');
  });
});

describe('months and financial years', () => {
  it('reads the month and its bounds', () => {
    expect(istMonth('2026-12-31')).toBe('2026-12');
    expect(monthBounds('2026-02')).toEqual({ first: '2026-02-01', last: '2026-02-28' });
    expect(monthBounds('2028-02').last).toBe('2028-02-29');
  });
  it('lists months inclusively and caps the range at 24', () => {
    expect(monthsBetween('2026-11', '2027-02')).toEqual([
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
    ]);
    expect(monthsBetween('2026-12', '2026-12')).toEqual(['2026-12']);
    expect(monthsBetween('2025-01', '2026-12')).toHaveLength(24);
    expect(() => monthsBetween('2024-12', '2026-12')).toThrow();
    expect(() => monthsBetween('2026-12', '2026-11')).toThrow();
  });
  it('rolls the financial year over on 1 April', () => {
    expect(financialYear('2027-03-31')).toBe('2026-27');
    expect(financialYear('2027-04-01')).toBe('2027-28');
    expect(financialYear('2026-12-17')).toBe('2026-27');
    expect(financialYear('2099-04-01')).toBe('2099-00');
  });
  it('measures how much of a month has passed', () => {
    expect(elapsedFraction('2026-11', '2026-12-01')).toBe(1);
    expect(elapsedFraction('2027-01', '2026-12-31')).toBe(0);
    expect(elapsedFraction('2026-12', '2026-12-31')).toBe(1);
    expect(elapsedFraction('2026-12', '2026-12-01')).toBeCloseTo(1 / 31);
    expect(elapsedFraction('2026-06', '2026-06-15')).toBe(0.5);
  });
});

describe('membership state and renewal (FIN-07)', () => {
  const m = { startDate: '2026-12-10', endDate: '2027-03-09', voided: false };
  it('derives the state from today', () => {
    expect(membershipState(m, '2026-12-09')).toBe('upcoming');
    expect(membershipState(m, '2026-12-10')).toBe('active');
    expect(membershipState(m, '2027-03-09')).toBe('active');
    expect(membershipState(m, '2027-03-10')).toBe('expired');
    expect(membershipState({ ...m, voided: true }, '2026-12-15')).toBe('void');
  });
  it('is due from 7 days before the end through the end date', () => {
    const t = '2026-12-17';
    expect(renewalState({ endDate: '2026-12-25' }, false, t)).toBeNull();
    expect(renewalState({ endDate: '2026-12-24' }, false, t)).toBe('due');
    expect(renewalState({ endDate: '2026-12-17' }, false, t)).toBe('due');
  });
  it('is overdue for 30 days after the end, then lapsed', () => {
    const t = '2026-12-17';
    expect(renewalState({ endDate: '2026-12-16' }, false, t)).toBe('overdue');
    expect(renewalState({ endDate: '2026-11-17' }, false, t)).toBe('overdue');
    expect(renewalState({ endDate: '2026-11-16' }, false, t)).toBe('lapsed');
    expect(OVERDUE_WINDOW_DAYS).toBe(30);
  });
  it('is nothing once renewed', () => {
    expect(renewalState({ endDate: '2026-12-16' }, true, '2026-12-17')).toBeNull();
  });
  it('flips at the IST day edge', () => {
    // 18:29Z is still the 16th in IST, 18:31Z is the 17th.
    const end = '2026-12-16';
    expect(renewalState({ endDate: end }, false, '2026-12-16')).toBe('due');
    expect(renewalState({ endDate: end }, false, '2026-12-17')).toBe('overdue');
  });
  it('starts a renewal the day after the end, or today when that is long past', () => {
    expect(defaultRenewalStart('2026-12-20', '2026-12-17')).toBe('2026-12-21');
    expect(defaultRenewalStart('2026-12-16', '2026-12-17')).toBe('2026-12-17');
    expect(defaultRenewalStart('2026-11-16', '2026-12-17')).toBe('2026-11-17');
    expect(defaultRenewalStart('2026-11-15', '2026-12-17')).toBe('2026-12-17');
  });
  it('counts days to the end', () => {
    expect(daysBetween('2026-12-17', '2026-12-24')).toBe(7);
    expect(daysBetween('2026-12-17', '2026-12-16')).toBe(-1);
  });
});

describe('overlap, sale dates and kind', () => {
  it('treats ranges as inclusive', () => {
    const a = { startDate: '2026-01-01', endDate: '2026-03-31' };
    expect(overlaps(a, { startDate: '2026-03-31', endDate: '2026-06-30' })).toBe(true);
    expect(overlaps(a, { startDate: '2026-04-01', endDate: '2026-06-30' })).toBe(false);
    expect(overlaps({ startDate: '2026-04-01', endDate: '2026-06-30' }, a)).toBe(false);
    expect(overlaps(a, { startDate: '2025-12-01', endDate: '2026-01-01' })).toBe(true);
  });
  it('allows sales from 30 days ago to today, and any past date for migrated rows', () => {
    const t = '2026-12-17';
    expect(saleDateAllowed('2026-12-17', t, 'sale')).toBe(true);
    expect(saleDateAllowed('2026-11-17', t, 'sale')).toBe(true);
    expect(saleDateAllowed('2026-11-16', t, 'sale')).toBe(false);
    expect(saleDateAllowed('2026-12-18', t, 'sale')).toBe(false);
    expect(saleDateAllowed('2024-01-01', t, 'migrated')).toBe(true);
    expect(saleDateAllowed('2026-12-18', t, 'migrated')).toBe(false);
  });
  it('infers the kind', () => {
    expect(membershipKind(false)).toBe('new');
    expect(membershipKind(true)).toBe('renewal');
  });
});

describe('offers and discounts (FIN-02)', () => {
  const o = {
    active: true,
    validFrom: '2026-12-01',
    validTo: '2026-12-31',
    planIds: [] as string[],
  };
  it('applies inside the window, for the plan', () => {
    expect(offerApplies(o, 'p1', '2026-12-01')).toBe(true);
    expect(offerApplies(o, 'p1', '2026-12-31')).toBe(true);
    expect(offerApplies(o, 'p1', '2026-11-30')).toBe(false);
    expect(offerApplies(o, 'p1', '2027-01-01')).toBe(false);
    expect(offerApplies({ ...o, active: false }, 'p1', '2026-12-10')).toBe(false);
    expect(offerApplies({ ...o, planIds: ['p2'] }, 'p1', '2026-12-10')).toBe(false);
    expect(offerApplies({ ...o, planIds: ['p1', 'p2'] }, 'p1', '2026-12-10')).toBe(true);
  });
  it('rounds a percent half up', () => {
    expect(discountPaise({ kind: 'percent', value: 10 }, 400000)).toBe(40000);
    expect(discountPaise({ kind: 'percent', value: 15 }, 800000)).toBe(120000);
    expect(discountPaise({ kind: 'percent', value: 10 }, 15)).toBe(2); // 1.5 -> 2
    expect(discountPaise({ kind: 'percent', value: 10 }, 14)).toBe(1); // 1.4 -> 1
    expect(discountPaise({ kind: 'percent', value: 100 }, 999)).toBe(999);
    expect(discountPaise({ kind: 'percent', value: 33 }, 1)).toBe(0);
  });
  it('caps a flat discount at the fee', () => {
    expect(discountPaise({ kind: 'flat', value: 50000 }, 1200000)).toBe(50000);
    expect(discountPaise({ kind: 'flat', value: 50000 }, 30000)).toBe(30000);
  });
});

describe('balance and dues (FIN-05, FIN-15)', () => {
  it('subtracts the prior and live payments, never below zero', () => {
    expect(balancePaise({ pricePaise: 10000, priorPaidPaise: 0 }, 4000)).toBe(6000);
    expect(balancePaise({ pricePaise: 10000, priorPaidPaise: 3000 }, 4000)).toBe(3000);
    expect(balancePaise({ pricePaise: 10000, priorPaidPaise: 0 }, 12000)).toBe(0);
  });
  it('is the balance still owed at the end of the month', () => {
    const ms = [
      { id: 'a', soldOn: '2026-10-05', pricePaise: 10000, priorPaidPaise: 0 },
      { id: 'b', soldOn: '2026-11-20', pricePaise: 20000, priorPaidPaise: 5000 },
      { id: 'c', soldOn: '2026-11-25', pricePaise: 8000, priorPaidPaise: 0, voided: true },
    ];
    const ps = [
      { membershipId: 'a', receivedOn: '2026-10-05', amountPaise: 4000 },
      { membershipId: 'a', receivedOn: '2026-11-30', amountPaise: 6000 },
      { membershipId: 'b', receivedOn: '2026-12-02', amountPaise: 5000 },
      { membershipId: 'b', receivedOn: '2026-12-03', amountPaise: 1000, voided: true },
    ];
    expect(outstandingAt(ms, ps, '2026-10-31')).toBe(6000);
    expect(outstandingAt(ms, ps, '2026-11-30')).toBe(15000); // a is paid; b owes 20000 - 5000 prior
    expect(outstandingAt(ms, ps, '2026-12-31')).toBe(10000);
    expect(outstandingAt(ms, ps, '2026-09-30')).toBe(0);
  });
  it('counts a payment made on the last day of the month', () => {
    const ms = [{ id: 'a', soldOn: '2026-11-01', pricePaise: 5000, priorPaidPaise: 0 }];
    const ps = [{ membershipId: 'a', receivedOn: '2026-11-30', amountPaise: 5000 }];
    expect(outstandingAt(ms, ps, '2026-11-30')).toBe(0);
    expect(outstandingAt(ms, ps, '2026-11-29')).toBe(5000);
  });
});

describe('receipts and references (FIN-05)', () => {
  it('numbers by financial year with six digits', () => {
    expect(formatReceiptNo('2026-27', 123)).toBe('BOSS/2026-27/000123');
    expect(formatReceiptNo('2027-28', 1)).toBe('BOSS/2027-28/000001');
    expect(formatReceiptNo('2026-27', 1234567)).toBe('BOSS/2026-27/1234567');
  });
  it('accepts a transaction id or the last four digits', () => {
    for (const ok of ['412345678901', '8821', 'UTR-AX12/9', 'HDFC 4412', 'T2612171234']) {
      expect(referenceAllowed(ok), ok).toBe(true);
    }
  });
  it('refuses UPI handles and phone numbers', () => {
    for (const bad of [
      '98765@upi',
      '9876543210',
      '+919876543210',
      '98765 43210',
      '98765-43210',
      'a@b',
      '',
    ]) {
      expect(referenceAllowed(bad), bad).toBe(false);
    }
  });
});

describe('trainerLoad (ANA-02)', () => {
  it('is over only when clients exceed the limit', () => {
    const rows = trainerLoad(
      [
        { trainerId: 'a', clients: 24 },
        { trainerId: 'b', clients: 25 },
        { trainerId: 'c', clients: 26 },
      ],
      25,
    );
    expect(rows.map((r) => r.over)).toEqual([false, false, true]);
    expect(rows[0]).toMatchObject({ trainerId: 'a', clients: 24, limit: 25 });
  });
});
