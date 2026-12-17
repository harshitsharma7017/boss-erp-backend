import type { ClientSession } from 'mongoose';
import {
  TRAINER_CLIENT_LIMIT_DEFAULT,
  type ClientRow,
  type TrainerClients,
  type TrainerLoad,
} from '../../contract';
import { BusinessSettings } from '../../models/business-settings';
import { Membership, type MembershipRow } from '../../models/membership';
import { membershipState, renewalState } from '../../domain/finance/membership';
import { trainerLoad } from '../../domain/trainers/load';
import { TrainerAssignment } from '../../models/trainer-assignment';
import { User } from '../../models/user';
import { loadNames, renewalsOf } from './dto';
import { notFound, toOid } from './errors';

export async function trainerClientLimit(session?: ClientSession): Promise<number> {
  const row = await BusinessSettings.findOne({ key: 'default' })
    .session(session ?? null)
    .lean();
  return row?.trainerClientLimit ?? TRAINER_CLIENT_LIMIT_DEFAULT;
}

/** Distinct members whose membership active today names this trainer (upcoming ones excluded). */
export async function clientCount(
  trainerId: string,
  today: string,
  session?: ClientSession,
): Promise<number> {
  const members = await Membership.distinct('memberId', {
    trainerId,
    voidedAt: null,
    startDate: { $lte: today },
    endDate: { $gte: today },
  }).session(session ?? null);
  return members.length;
}

/** Every active trainer with their client count today and whether it is over the limit. */
export async function loadRows(today: string): Promise<TrainerLoad> {
  const [limit, trainers, grouped] = await Promise.all([
    trainerClientLimit(),
    User.find({ role: 'trainer', status: 'active' }, { firstName: 1 }).lean(),
    Membership.aggregate<{ _id: unknown; clients: number }>([
      {
        $match: {
          voidedAt: null,
          trainerId: { $ne: null },
          startDate: { $lte: today },
          endDate: { $gte: today },
        },
      },
      { $group: { _id: { t: '$trainerId', m: '$memberId' } } },
      { $group: { _id: '$_id.t', clients: { $sum: 1 } } },
    ]),
  ]);
  const counts = new Map(grouped.map((g) => [String(g._id), g.clients]));
  const rows = trainerLoad(
    trainers.map((t) => ({ trainerId: String(t._id), clients: counts.get(String(t._id)) ?? 0 })),
    limit,
  );
  const byId = new Map(trainers.map((t) => [String(t._id), t.firstName]));
  const list = rows
    .map((r) => ({
      trainer: {
        id: r.trainerId,
        firstName: byId.get(r.trainerId) ?? '',
        role: 'trainer' as const,
      },
      clients: r.clients,
      over: r.over,
    }))
    .sort(
      (a, b) => b.clients - a.clients || a.trainer.firstName.localeCompare(b.trainer.firstName),
    );
  return { limit, trainers: list, anyOver: list.some((r) => r.over) };
}

export async function assertTrainer(id: string) {
  const oid = toOid(id);
  const trainer = oid ? await User.findOne({ _id: oid, role: 'trainer' }, { _id: 1 }).lean() : null;
  if (!trainer) throw notFound.trainer();
  return trainer._id;
}

/**
 * A trainer's clients: members whose membership active today names them (no money, phone or email),
 * and the past stretches from the assignment history, so a list can always be traced back.
 */
export async function clientsOf(trainerId: string, today: string): Promise<TrainerClients> {
  const [activeRows, stretches] = await Promise.all([
    Membership.find({
      trainerId,
      voidedAt: null,
      startDate: { $lte: today },
      endDate: { $gte: today },
    }).lean() as Promise<MembershipRow[]>,
    TrainerAssignment.find({ trainerId }).sort({ from: -1, _id: -1 }).limit(500).lean(),
  ]);
  const memberships = (await Membership.find({
    _id: { $in: stretches.map((a) => a.membershipId) },
  }).lean()) as MembershipRow[];
  const byId = new Map(memberships.map((m) => [String(m._id), m]));
  const [names, renewals] = await Promise.all([
    loadNames([...activeRows, ...memberships].map((m) => m.memberId)),
    renewalsOf([...activeRows, ...memberships].map((m) => m._id)),
  ]);
  const row = (m: MembershipRow): ClientRow => ({
    member: {
      id: String(m.memberId),
      firstName: names.get(String(m.memberId))?.firstName ?? 'Former member',
    },
    plan: { name: m.plan.name, modeName: m.plan.modeName },
    batchLabel: m.batchLabel ?? null,
    startDate: m.startDate,
    endDate: m.endDate,
    state: membershipState({ ...m, voided: !!m.voidedAt }, today),
    renewal: m.voidedAt ? null : renewalState(m, renewals.has(String(m._id)), today),
  });
  const current = activeRows
    .map(row)
    .sort((a, b) => a.member.firstName.localeCompare(b.member.firstName));
  const past = stretches.flatMap((a) => {
    const m = byId.get(String(a.membershipId));
    if (!m) return [];
    const to = a.to ?? (m.endDate < today ? m.endDate : null);
    return to ? [{ ...row(m), from: a.from, to, reason: a.reason }] : [];
  });
  past.sort(
    (a, b) => b.to.localeCompare(a.to) || a.member.firstName.localeCompare(b.member.firstName),
  );
  return { current, past };
}

export async function setTrainerClientLimit(limit: number, actorId: string) {
  const before = await trainerClientLimit();
  const row = await BusinessSettings.findOneAndUpdate(
    { key: 'default' },
    { $set: { trainerClientLimit: limit, updatedBy: actorId } },
    { upsert: true, returnDocument: 'after' },
  );
  return { before, id: row!._id };
}
