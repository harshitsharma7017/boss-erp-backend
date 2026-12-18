import type { CreateExpense, ExpensesQuery, Role } from '../../contract';
import { EXPENSE_PAGE_SIZE } from '../../contract';
import { decodeCursor, encodeCursor } from '../../domain/feed/cursor';
import { monthBounds } from '../../domain/finance/dates';
import { todayIst } from '../../domain/roster-rules';
import { nameKeyOf } from '../../domain/text/name-key';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { withTx } from '../../lib/tx';
import { Expense, type ExpenseDoc } from '../../models/expense';
import { loadNames } from './dto';
import { isDuplicate, notFound, toOid } from './errors';

type Actor = { id: string; role: Role };

const err = (status: number, message: string, code: string) => new HttpError(status, message, code);

/** The rows as the owner sees them. Voided rows are included and marked. */
export async function expenseRows(rows: ExpenseDoc[]) {
  const names = await loadNames(rows.map((r) => r.recordedBy));
  return rows.map((r) => {
    const by = names.get(String(r.recordedBy));
    return {
      id: String(r._id),
      date: r.date,
      category: r.category,
      amountPaise: r.amountPaise,
      note: r.note ?? '',
      channel: r.channel ?? null,
      campaign: r.campaign ?? null,
      recordedBy: {
        id: String(r.recordedBy),
        firstName: by?.firstName ?? 'Former staff',
        role: by?.role ?? ('owner' as const),
      },
      voided: !!r.voidedAt,
      voidReason: r.voidReason ?? null,
      createdAt: r.createdAt.toISOString(),
    };
  });
}

/**
 * Records an expense once per (actor, clientId): a replay returns the stored row. The date may not be
 * in the future; channel and campaign are for marketing only, and a marketing row with no channel
 * is stored as `other`.
 */
export async function createExpense(actor: Actor, input: CreateExpense, now: Date) {
  const replay = async () =>
    (await Expense.findOne({
      recordedBy: actor.id,
      clientId: input.clientId,
    }).lean()) as ExpenseDoc | null;
  const again = await replay();
  if (again) return { row: again, created: false };

  if (input.date > todayIst(now)) {
    throw err(400, 'The date cannot be in the future', 'date_invalid');
  }
  const marketing = input.category === 'marketing';
  const campaign = input.campaign?.trim() || null;
  if (!marketing && (input.channel || campaign)) {
    throw err(400, 'Channel and campaign are for marketing only', 'channel_not_allowed');
  }
  try {
    const row = await withTx(async (s) => {
      const [created] = await Expense.create(
        [
          {
            date: input.date,
            category: input.category,
            amountPaise: input.amountPaise,
            note: input.note ?? '',
            channel: marketing ? (input.channel ?? 'other') : null,
            campaign,
            campaignKey: campaign ? nameKeyOf(campaign) : null,
            recordedBy: actor.id,
            clientId: input.clientId,
          },
        ],
        { session: s },
      );
      const doc = created!.toObject() as ExpenseDoc;
      await audit(
        {
          actorId: actor.id,
          action: 'expense.create',
          entity: 'expense',
          entityId: doc._id,
          after: { category: doc.category, amountPaise: doc.amountPaise },
        },
        { session: s },
      );
      return doc;
    });
    return { row, created: true };
  } catch (e) {
    if (isDuplicate(e, 'clientId')) {
      const raced = await replay();
      if (raced) return { row: raced, created: false };
    }
    throw e;
  }
}

/** One month of expenses, newest day first. `totalPaise` is the live total of the whole month (and category). */
export async function listExpenses(q: ExpensesQuery) {
  const { first, last } = monthBounds(q.month);
  const range = {
    date: { $gte: first, $lte: last },
    ...(q.category ? { category: q.category } : {}),
  };
  const where: Record<string, unknown>[] = [range];
  if (q.cursor !== undefined) {
    const c = decodeCursor(q.cursor);
    if (!c) throw err(400, 'Invalid cursor', 'invalid_cursor');
    const day = c.createdAt.toISOString().slice(0, 10);
    where.push({ $or: [{ date: { $lt: day } }, { date: day, _id: { $lt: c.id } }] });
  }
  const [found, totals] = await Promise.all([
    Expense.find({ $and: where })
      .sort({ date: -1, _id: -1 })
      .limit(EXPENSE_PAGE_SIZE + 1)
      .lean() as Promise<ExpenseDoc[]>,
    Expense.aggregate<{ total: number }>([
      { $match: { ...range, voidedAt: null } },
      { $group: { _id: null, total: { $sum: '$amountPaise' } } },
    ]),
  ]);
  const rows = found.slice(0, EXPENSE_PAGE_SIZE);
  const last_ = rows[rows.length - 1];
  return {
    rows,
    totalPaise: totals[0]?.total ?? 0,
    nextCursor:
      found.length > EXPENSE_PAGE_SIZE && last_
        ? encodeCursor({
            createdAt: new Date(`${last_.date}T00:00:00Z`),
            id: String(last_._id),
          })
        : null,
  };
}

/** Owner only. The row stays (marked void) and stops counting in the report. */
export async function voidExpense(actor: Actor, id: string, reason: string, now: Date) {
  const oid = toOid(id);
  const found = oid ? ((await Expense.findById(oid).lean()) as ExpenseDoc | null) : null;
  if (!found) throw notFound.expense();
  if (found.voidedAt) throw err(409, 'This expense is already void', 'already_void');
  return withTx(async (s) => {
    const res = await Expense.updateOne(
      { _id: found._id, voidedAt: null },
      { $set: { voidedAt: now, voidedBy: actor.id, voidReason: reason } },
      { session: s },
    );
    if (res.matchedCount === 0) throw err(409, 'This expense is already void', 'already_void');
    await audit(
      {
        actorId: actor.id,
        action: 'expense.void',
        entity: 'expense',
        entityId: found._id,
        after: { category: found.category, amountPaise: found.amountPaise },
      },
      { session: s },
    );
    return (await Expense.findById(found._id).session(s).lean()) as ExpenseDoc;
  });
}
