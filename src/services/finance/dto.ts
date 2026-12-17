import type { Types } from 'mongoose';
import type { MembershipSummary } from '../../contract';
import { balancePaise } from '../../domain/finance/dues';
import { daysBetween, membershipState, renewalState } from '../../domain/finance/membership';
import { Membership, type MembershipRow } from '../../models/membership';
import { User } from '../../models/user';

const ids = (xs: (Types.ObjectId | null | undefined)[]) => [
  ...new Set(xs.filter((x): x is Types.ObjectId => !!x).map(String)),
];

export async function loadNames(userIds: (Types.ObjectId | null | undefined)[]) {
  const wanted = ids(userIds);
  const users = wanted.length
    ? await User.find({ _id: { $in: wanted } }, { firstName: 1, role: 1 }).lean()
    : [];
  return new Map(users.map((u) => [String(u._id), { firstName: u.firstName, role: u.role }]));
}

/** For each membership id, the id of its live renewal. */
export async function renewalsOf(membershipIds: Types.ObjectId[]) {
  if (!membershipIds.length) return new Map<string, string>();
  const rows = await Membership.find(
    { previousMembershipId: { $in: membershipIds }, voidedAt: null },
    { previousMembershipId: 1 },
  ).lean();
  return new Map(rows.map((r) => [String(r.previousMembershipId), String(r._id)]));
}

/** Staff view of memberships: money, trainer and the derived state and renewal state. */
export async function membershipSummaries(
  rows: MembershipRow[],
  today: string,
): Promise<MembershipSummary[]> {
  const [names, renewals] = await Promise.all([
    loadNames(rows.flatMap((r) => [r.memberId, r.trainerId])),
    renewalsOf(rows.map((r) => r._id)),
  ]);
  return rows.map((m) => {
    const voided = !!m.voidedAt;
    const renewedById = renewals.get(String(m._id)) ?? null;
    const trainer = m.trainerId ? names.get(String(m.trainerId)) : undefined;
    return {
      id: String(m._id),
      member: {
        id: String(m.memberId),
        firstName: names.get(String(m.memberId))?.firstName ?? 'Former member',
      },
      kind: m.kind,
      source: m.source,
      plan: {
        id: String(m.plan.planId),
        name: m.plan.name,
        modeId: String(m.plan.modeId),
        modeName: m.plan.modeName,
        durationMonths: m.plan.durationMonths,
      },
      startDate: m.startDate,
      endDate: m.endDate,
      state: membershipState({ ...m, voided }, today),
      renewal: voided ? null : renewalState(m, renewedById !== null, today),
      daysLeft: daysBetween(today, m.endDate),
      batch: m.batchId ? { id: String(m.batchId), label: m.batchLabel ?? '' } : null,
      trainer:
        m.trainerId && trainer
          ? { id: String(m.trainerId), firstName: trainer.firstName, role: trainer.role }
          : null,
      offer: m.offer ? { name: m.offer.name } : null,
      feePaise: m.plan.feePaise,
      discountPaise: m.discountPaise,
      pricePaise: m.pricePaise,
      priorPaidPaise: m.priorPaidPaise,
      paidPaise: m.paidPaise,
      balancePaise: balancePaise(m, m.paidPaise),
      note: m.note ?? '',
      previousMembershipId: m.previousMembershipId ? String(m.previousMembershipId) : null,
      renewedById,
      soldOn: m.soldOn,
      voided,
      voidReason: m.voidReason ?? null,
    };
  });
}

export async function membershipSummary(row: MembershipRow, today: string) {
  return (await membershipSummaries([row], today))[0]!;
}
