import type { ClientSession, Types } from 'mongoose';
import type { PaymentsQuery, RecordPayment, Role } from '../../contract';
import { PAYMENT_BACKDATE_DAYS } from '../../domain/finance/constants';
import { financialYear } from '../../domain/finance/dates';
import { balancePaise } from '../../domain/finance/dues';
import { formatReceiptNo, receiptCounterId, referenceAllowed } from '../../domain/finance/receipt';
import { decodeCursor, encodeCursor } from '../../domain/feed/cursor';
import { todayIst } from '../../domain/roster-rules';
import { addDays } from '../../domain/roster-rules/week';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { withTx } from '../../lib/tx';
import { Counter } from '../../models/counter';
import { Membership, type MembershipRow } from '../../models/membership';
import { Payment, livePaidPaise, syncPaidPaise, type PaymentRow } from '../../models/payment';
import { User } from '../../models/user';
import { PAYMENT_PAGE_SIZE } from '../../contract';
import { isDuplicate, notFound, toOid } from './errors';
import { runSystem, scopedGymId } from '../../lib/gym-context';
import { Gym } from '../../models/gym';

type Actor = { id: string; role: Role };

/** The code of the gym in scope, for its receipt series; null when no gym record exists (tests). */
async function scopedGymCode(): Promise<string | null> {
  const id = scopedGymId();
  const gym = await runSystem(() => Gym.findById(id, { code: 1 }).lean().exec());
  return gym?.code ?? null;
}

const err = (status: number, message: string, code: string, details?: Record<string, unknown>) =>
  new HttpError(status, message, code, details);

/**
 * The receipt counter must exist before the payment transaction: two transactions that both create
 * it would collide. Call this before `withTx` (it is idempotent).
 */
export async function ensureReceiptCounter(now: Date): Promise<void> {
  const fy = financialYear(todayIst(now));
  const code = await scopedGymCode();
  try {
    await Counter.updateOne(
      { _id: receiptCounterId(fy, code) },
      { $setOnInsert: { seq: 0 } },
      { upsert: true },
    );
  } catch (e) {
    if (!isDuplicate(e)) throw e; // another request created it first
  }
}

/**
 * Records a payment inside `s`: checks the date, reference and balance, takes the next receipt number
 * from the financial-year counter, writes the payment, rewrites the membership's paid cache and audits.
 * An abort rolls the receipt number back with it.
 */
export async function recordPaymentIn(
  actor: Actor,
  membershipId: string | Types.ObjectId,
  input: RecordPayment,
  now: Date,
  s: ClientSession,
): Promise<{ payment: PaymentRow; membership: MembershipRow }> {
  const today = todayIst(now);
  if (input.reference && !referenceAllowed(input.reference)) {
    throw err(
      400,
      'Enter a transaction ID (UTR) or the last 4 digits, not a UPI ID or phone number',
      'reference_not_allowed',
    );
  }
  if (input.receivedOn > today || input.receivedOn < addDays(today, -PAYMENT_BACKDATE_DAYS)) {
    throw err(400, 'The received date must be within the last 30 days', 'payment_date_invalid');
  }
  const oid = typeof membershipId === 'string' ? toOid(membershipId) : membershipId;
  const membership = oid
    ? ((await Membership.findById(oid).session(s).lean()) as MembershipRow | null)
    : null;
  if (!membership) throw notFound.membership();
  if (membership.voidedAt) throw err(409, 'This membership is void', 'membership_void');

  const paid = await livePaidPaise(membership._id, s);
  const balance = balancePaise(membership, paid);
  if (input.amountPaise > balance) {
    throw err(409, 'That is more than the balance', 'overpayment', { balancePaise: balance });
  }
  const fy = financialYear(today);
  const code = await scopedGymCode();
  const counter = await Counter.findOneAndUpdate(
    { _id: receiptCounterId(fy, code) },
    { $inc: { seq: 1 } },
    { returnDocument: 'after', session: s },
  );
  if (!counter) throw new Error('receipt counter missing');
  const [created] = await Payment.create(
    [
      {
        membershipId: membership._id,
        memberId: membership.memberId,
        amountPaise: input.amountPaise,
        method: input.method,
        reference: input.reference ?? null,
        receivedOn: input.receivedOn,
        receiptNo: formatReceiptNo(fy, counter.seq, code),
        recordedBy: actor.id,
        clientId: input.clientId,
      },
    ],
    { session: s },
  );
  const payment = created!.toObject() as PaymentRow;
  await syncPaidPaise(membership._id, s);
  await audit(
    {
      actorId: actor.id,
      action: 'payment.record',
      entity: 'payment',
      entityId: payment._id,
      after: {
        membershipId: String(membership._id),
        amountPaise: input.amountPaise,
        method: input.method,
      },
    },
    { session: s },
  );
  const fresh = (await Membership.findById(membership._id).session(s).lean()) as MembershipRow;
  return { payment, membership: fresh };
}

/** Records once per (actor, clientId): a replay returns the stored payment with the current membership. */
export async function recordPayment(
  actor: Actor,
  membershipId: string,
  input: RecordPayment,
  now: Date,
) {
  const replay = async () => {
    const found = (await Payment.findOne({
      recordedBy: actor.id,
      clientId: input.clientId,
    }).lean()) as PaymentRow | null;
    if (!found) return null;
    const membership = (await Membership.findById(found.membershipId).lean()) as MembershipRow;
    return { payment: found, membership, created: false };
  };
  const again = await replay();
  if (again) return again;
  await ensureReceiptCounter(now);
  try {
    const out = await withTx((s) => recordPaymentIn(actor, membershipId, input, now, s));
    return { ...out, created: true };
  } catch (e) {
    if (isDuplicate(e, 'clientId')) {
      const raced = await replay();
      if (raced) return raced;
    }
    throw e;
  }
}

/** Owner only. The row and its receipt number stay; the membership's balance is restored. */
export async function voidPayment(actor: Actor, id: string, reason: string, now: Date) {
  const oid = toOid(id);
  const found = oid ? ((await Payment.findById(oid).lean()) as PaymentRow | null) : null;
  if (!found) throw notFound.payment();
  if (found.voidedAt) throw err(409, 'This payment is already void', 'already_void');
  return withTx(async (s) => {
    const res = await Payment.updateOne(
      { _id: found._id, voidedAt: null },
      { $set: { voidedAt: now, voidedBy: actor.id, voidReason: reason } },
      { session: s },
    );
    if (res.matchedCount === 0) throw err(409, 'This payment is already void', 'already_void');
    await syncPaidPaise(found.membershipId, s);
    await audit(
      {
        actorId: actor.id,
        action: 'payment.void',
        entity: 'payment',
        entityId: found._id,
        after: { membershipId: String(found.membershipId), amountPaise: found.amountPaise },
      },
      { session: s },
    );
    return {
      payment: (await Payment.findById(found._id).session(s).lean()) as PaymentRow,
      membership: (await Membership.findById(found.membershipId)
        .session(s)
        .lean()) as MembershipRow,
    };
  });
}

const rangeInvalid = () => err(400, 'Pick a valid date range', 'range_invalid');
const DAY_MS = 86_400_000;

/** Owner: any range (default the last 30 days). Admin: today only. Newest received first. */
export async function listPayments(actor: Actor, q: PaymentsQuery, now: Date) {
  const today = todayIst(now);
  if (actor.role !== 'owner') {
    if ((q.from && q.from !== today) || (q.to && q.to !== today)) {
      throw err(403, 'Admins see today’s payments only', 'range_not_allowed');
    }
  }
  const to = q.to ?? today;
  const from = q.from ?? (actor.role === 'owner' ? addDays(to, -30) : today);
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS;
  if (from > to || span > 366) throw rangeInvalid();

  const range = { receivedOn: { $gte: from, $lte: to } };
  const where: Record<string, unknown>[] = [range];
  if (q.cursor !== undefined) {
    const c = decodeCursor(q.cursor);
    if (!c) throw err(400, 'Invalid cursor', 'invalid_cursor');
    const day = c.createdAt.toISOString().slice(0, 10);
    where.push({
      $or: [{ receivedOn: { $lt: day } }, { receivedOn: day, _id: { $lt: c.id } }],
    });
  }
  const [found, totals] = await Promise.all([
    Payment.find({ $and: where })
      .sort({ receivedOn: -1, _id: -1 })
      .limit(PAYMENT_PAGE_SIZE + 1)
      .lean() as Promise<PaymentRow[]>,
    Payment.aggregate<{ total: number }>([
      { $match: { ...range, voidedAt: null } },
      { $group: { _id: null, total: { $sum: '$amountPaise' } } },
    ]),
  ]);
  const rows = found.slice(0, PAYMENT_PAGE_SIZE);
  const last = rows[rows.length - 1];
  return {
    rows,
    totalPaise: totals[0]?.total ?? 0,
    nextCursor:
      found.length > PAYMENT_PAGE_SIZE && last
        ? encodeCursor({
            createdAt: new Date(`${last.receivedOn}T00:00:00Z`),
            id: String(last._id),
          })
        : null,
  };
}

/** A receipt. `memberId` limits it to one member's own payments (anything else is a 404). */
export async function receiptFor(id: string, memberId?: string) {
  const oid = toOid(id);
  const payment = oid ? ((await Payment.findById(oid).lean()) as PaymentRow | null) : null;
  if (!payment || (memberId && String(payment.memberId) !== memberId)) throw notFound.payment();
  const membership = (await Membership.findById(payment.membershipId).lean()) as MembershipRow;
  const [member, recorder, earlier] = await Promise.all([
    User.findById(payment.memberId, { firstName: 1 }).lean(),
    User.findById(payment.recordedBy, { firstName: 1 }).lean(),
    Payment.aggregate<{ total: number }>([
      {
        $match: {
          membershipId: payment.membershipId,
          voidedAt: null,
          // Same-millisecond payments are ordered by receipt number: it is taken from the FY counter
          // inside the payment transaction, so it follows recording order (FY first, 6-digit padded).
          $or: [
            { createdAt: { $lt: payment.createdAt } },
            { createdAt: payment.createdAt, receiptNo: { $lte: payment.receiptNo } },
          ],
        },
      },
      { $group: { _id: null, total: { $sum: '$amountPaise' } } },
    ]),
  ]);
  const paidToDate = membership.priorPaidPaise + (earlier[0]?.total ?? 0);
  return {
    receiptNo: payment.receiptNo,
    receivedOn: payment.receivedOn,
    amountPaise: payment.amountPaise,
    method: payment.method,
    reference: payment.reference ?? null,
    member: { firstName: member?.firstName ?? 'Former member' },
    plan: { name: membership.plan.name, modeName: membership.plan.modeName },
    period: { startDate: membership.startDate, endDate: membership.endDate },
    pricePaise: membership.pricePaise,
    paidToDatePaise: paidToDate,
    balancePaise: Math.max(0, membership.pricePaise - paidToDate),
    recordedBy: { firstName: recorder?.firstName ?? 'Former staff' },
    voided: !!payment.voidedAt,
  };
}
