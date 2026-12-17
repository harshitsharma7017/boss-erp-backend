import type { MyMembership, MyMembershipItem, MyPayments } from '../../contract';
import { todayIst } from '../../domain/roster-rules';
import { Membership, type MembershipRow } from '../../models/membership';
import { Payment, type PaymentRow } from '../../models/payment';
import { membershipSummaries } from './dto';

/** The signed-in member's own memberships. Money for their own plan only; the trainer's first name. */
export async function myMembership(memberId: string, now: Date): Promise<MyMembership> {
  const today = todayIst(now);
  const rows = (await Membership.find({ memberId, voidedAt: null }).lean()) as MembershipRow[];
  const items = (await membershipSummaries(rows, today)).map((s): MyMembershipItem => ({
    id: s.id,
    plan: { name: s.plan.name, modeName: s.plan.modeName, durationMonths: s.plan.durationMonths },
    startDate: s.startDate,
    endDate: s.endDate,
    state: s.state,
    renewal: s.renewal,
    daysLeft: s.daysLeft,
    batchLabel: s.batch?.label ?? null,
    trainer: s.trainer ? { firstName: s.trainer.firstName } : null,
    offer: s.offer,
    feePaise: s.feePaise,
    discountPaise: s.discountPaise,
    pricePaise: s.pricePaise,
    paidPaise: s.paidPaise,
    balancePaise: s.balancePaise,
    soldOn: s.soldOn,
  }));
  const current =
    items
      .filter((i) => i.state === 'active')
      .sort((a, b) => b.endDate.localeCompare(a.endDate))[0] ?? null;
  const upcoming =
    items
      .filter((i) => i.state === 'upcoming')
      .sort((a, b) => a.startDate.localeCompare(b.startDate))[0] ?? null;
  const history = items
    .filter((i) => i.state === 'expired')
    .sort((a, b) => b.endDate.localeCompare(a.endDate))
    .slice(0, 10);
  return {
    current,
    upcoming,
    history,
    trainer: current?.trainer ?? null,
    batchLabel: current?.batchLabel ?? null,
  };
}

export async function myPayments(memberId: string): Promise<MyPayments> {
  const rows = (await Payment.find({ memberId })
    .sort({ receivedOn: -1, _id: -1 })
    .limit(100)
    .lean()) as PaymentRow[];
  const memberships = await Membership.find(
    { _id: { $in: rows.map((r) => r.membershipId) } },
    { plan: 1 },
  ).lean();
  const plans = new Map(memberships.map((m) => [String(m._id), m.plan.name]));
  return {
    payments: rows.map((p) => ({
      id: String(p._id),
      receiptNo: p.receiptNo,
      amountPaise: p.amountPaise,
      method: p.method,
      reference: p.reference ?? null,
      receivedOn: p.receivedOn,
      planName: plans.get(String(p.membershipId)) ?? '',
      voided: !!p.voidedAt,
    })),
  };
}
