import type { ExpenseCategory, FinanceReport, RangeQuery } from '../../contract';
import { buildFinanceReport, duesAsOf } from '../../domain/analytics/finance-report';
import { istMonth, monthBounds, monthsBetween } from '../../domain/finance/dates';
import { todayIst } from '../../domain/roster-rules';
import { HttpError } from '../../lib/http-error';
import { Expense } from '../../models/expense';
import { Membership } from '../../models/membership';
import { Payment } from '../../models/payment';

const rangeInvalid = () => new HttpError(400, 'Pick a valid month range', 'range_invalid');

/**
 * Cash-basis finance by IST month (task 16). Dates are IST day strings, so a month is a plain string
 * range: a payment received on 2026-11-30 is November however late it was typed in. Voided payments,
 * memberships and expenses never count. Migrated memberships are not billed and their prior payment
 * is not income. The dues rule is written on `duesAsOf` in the domain file.
 */
export async function financeReport(q: RangeQuery, now: Date): Promise<FinanceReport> {
  const today = todayIst(now);
  let months: string[];
  try {
    months = monthsBetween(q.from, q.to);
  } catch {
    throw rangeInvalid();
  }
  if (q.to > istMonth(today)) throw rangeInvalid();

  const first = monthBounds(q.from).first;
  const last = monthBounds(q.to).last;
  const monthOf = (field: string) => ({ $substrBytes: [field, 0, 7] });
  const asOfMax = duesAsOf(q.to, today);

  const [income, expenses, billed, memberships, payments] = await Promise.all([
    Payment.aggregate<{ _id: string; total: number }>([
      { $match: { voidedAt: null, receivedOn: { $gte: first, $lte: last } } },
      { $group: { _id: monthOf('$receivedOn'), total: { $sum: '$amountPaise' } } },
    ]),
    Expense.aggregate<{ _id: { month: string; category: ExpenseCategory }; total: number }>([
      { $match: { voidedAt: null, date: { $gte: first, $lte: last } } },
      {
        $group: {
          _id: { month: monthOf('$date'), category: '$category' },
          total: { $sum: '$amountPaise' },
        },
      },
    ]),
    Membership.aggregate<{ _id: string; total: number }>([
      { $match: { voidedAt: null, source: 'sale', soldOn: { $gte: first, $lte: last } } },
      { $group: { _id: monthOf('$soldOn'), total: { $sum: '$pricePaise' } } },
    ]),
    // Only memberships that can owe something: price above what was paid before the app.
    Membership.find(
      {
        voidedAt: null,
        soldOn: { $lte: asOfMax },
        $expr: { $gt: ['$pricePaise', '$priorPaidPaise'] },
      },
      { soldOn: 1, pricePaise: 1, priorPaidPaise: 1 },
    ).lean(),
    Payment.find(
      { voidedAt: null, receivedOn: { $lte: asOfMax } },
      { membershipId: 1, receivedOn: 1, amountPaise: 1 },
    ).lean(),
  ]);

  return buildFinanceReport({
    months,
    today,
    income: Object.fromEntries(income.map((r) => [r._id, r.total])),
    expenses: expenses.map((r) => ({
      month: r._id.month,
      category: r._id.category,
      total: r.total,
    })),
    billed: Object.fromEntries(billed.map((r) => [r._id, r.total])),
    memberships: memberships.map((m) => ({
      id: String(m._id),
      soldOn: m.soldOn,
      pricePaise: m.pricePaise,
      priorPaidPaise: m.priorPaidPaise,
    })),
    payments: payments.map((p) => ({
      membershipId: String(p.membershipId),
      receivedOn: p.receivedOn,
      amountPaise: p.amountPaise,
    })),
  });
}
