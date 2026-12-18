import { EXPENSE_CATEGORIES, type ExpenseCategory, type FinanceReport } from '../../contract';
import { monthBounds, istMonth } from '../finance/dates';
import { outstandingAt, type DueMembership, type DuePayment } from '../finance/dues';

/**
 * The day a month's "dues outstanding" is measured at: its last day, or today for the current month.
 *
 * THE DUES RULE. Dues outstanding for month M is what was still owed at the END of M's last day (today
 * for the current month): for every live membership sold on or before that day, its price minus any
 * amount paid before the app (`priorPaidPaise`) minus its live payments received on or before that
 * day, never below 0 per membership; then summed. It is worked out from today's data, not from a
 * snapshot, so:
 * - a payment or membership voided LATER is treated as if it never happened, in every month: a
 *   voided payment raises the dues of every month from its `receivedOn` on and lowers that month's
 *   income; a voided membership (only possible with no live payments) leaves billed and dues of
 *   every month from its `soldOn` on;
 * - a BACKDATED payment counts in the month it was received on, not the month it was typed in: it
 *   lowers that earlier month's dues and raises that month's income;
 * - a MIGRATED membership counts from its `soldOn` (its start date) with `priorPaidPaise` as already
 *   paid, so only what was still unpaid shows as owing; it is never income or billed;
 * - a membership that STARTS NEXT MONTH but was sold this month is owed from the day it was sold
 *   (`soldOn`), not from its start date: dues follow the sale, not the service period;
 * - a payment dated before its membership's `soldOn` does not count before that day (the membership
 *   does not exist yet) and counts from the sale day on.
 * Dues are a balance, not a flow, so they do not add up across months.
 */
export function duesAsOf(month: string, today: string): string {
  const { last } = monthBounds(month);
  return today < last ? today : last;
}

export interface FinanceReportInput {
  months: string[];
  today: string;
  /** Live payments received in each month. */
  income: Record<string, number>;
  /** Live expenses in each month, by category. */
  expenses: { month: string; category: ExpenseCategory; total: number }[];
  /** Live `sale` memberships' price by sold month. */
  billed: Record<string, number>;
  /** Live memberships and payments with their dates, for the dues. */
  memberships: DueMembership[];
  payments: DuePayment[];
}

/** Every figure in integer paise; totals are exact sums of the rows. */
export function buildFinanceReport(input: FinanceReportInput): FinanceReport {
  const { months, today } = input;
  const spent = new Map<string, number>();
  const byCat = new Map<string, number>();
  for (const e of input.expenses) {
    spent.set(e.month, (spent.get(e.month) ?? 0) + e.total);
    byCat.set(`${e.category}|${e.month}`, e.total);
  }
  const rows = months.map((month) => {
    const incomePaise = input.income[month] ?? 0;
    const expensesPaise = spent.get(month) ?? 0;
    return {
      month,
      incomePaise,
      expensesPaise,
      profitPaise: incomePaise - expensesPaise,
      billedPaise: input.billed[month] ?? 0,
      duesOutstandingPaise: outstandingAt(
        input.memberships,
        input.payments,
        duesAsOf(month, today),
      ),
      partial: month === istMonth(today),
    };
  });
  const sum = (pick: (r: (typeof rows)[number]) => number) =>
    rows.reduce((total, r) => total + pick(r), 0);
  return {
    from: months[0]!,
    to: months[months.length - 1]!,
    currentMonth: istMonth(today),
    months: rows,
    byCategory: EXPENSE_CATEGORIES.map((category) => {
      const perMonth = months.map((m) => byCat.get(`${category}|${m}`) ?? 0);
      return {
        category,
        months: perMonth,
        totalPaise: perMonth.reduce((a, b) => a + b, 0),
      };
    }),
    totals: {
      incomePaise: sum((r) => r.incomePaise),
      expensesPaise: sum((r) => r.expensesPaise),
      profitPaise: sum((r) => r.profitPaise),
      billedPaise: sum((r) => r.billedPaise),
      closingDuesPaise: rows[rows.length - 1]!.duesOutstandingPaise,
    },
  };
}
