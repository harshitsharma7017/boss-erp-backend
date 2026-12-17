import type { ClientSession, Types } from 'mongoose';
import type { CreateMembership, Role, UpdateMembership } from '../../contract';
import { START_AHEAD_DAYS } from '../../domain/finance/constants';
import { membershipEndDate } from '../../domain/finance/dates';
import { membershipKind, overlaps, saleDateAllowed } from '../../domain/finance/membership';
import { discountPaise } from '../../domain/finance/pricing';
import { todayIst } from '../../domain/roster-rules';
import { addDays } from '../../domain/roster-rules/week';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { withTx } from '../../lib/tx';
import { Batch, type BatchRow } from '../../models/batch';
import { Membership, type MembershipRow } from '../../models/membership';
import { Mode } from '../../models/mode';
import { Offer } from '../../models/offer';
import { Payment } from '../../models/payment';
import { Plan } from '../../models/plan';
import { TrainerAssignment } from '../../models/trainer-assignment';
import { User } from '../../models/user';
import { closeAssignment, openAssignment } from './assignments';
import { isDuplicate, modeMismatch, notFound, toOid, trainerInvalid } from './errors';
import { clientCount, trainerClientLimit } from './trainers';

type Actor = { id: string; role: Role };
export type Warning = 'trainer_over_limit';

const conflict = (status: number, message: string, code: string) =>
  new HttpError(status, message, code);
const saleDateInvalid = () =>
  conflict(400, 'That sale or start date is not allowed', 'sale_date_invalid');
const overlapError = () =>
  conflict(409, 'This member already has a membership in those dates', 'membership_overlap');
const batchFull = () => conflict(409, 'That batch is full', 'batch_full');

const label = (b: Pick<BatchRow, 'name' | 'startTime' | 'endTime'>) =>
  `${b.name} ${b.startTime}–${b.endTime}`;

/** Live (not voided) memberships of a member, latest end first. */
export async function liveMemberships(
  memberId: Types.ObjectId | string,
  session?: ClientSession,
): Promise<MembershipRow[]> {
  const rows = (await Membership.find({ memberId, voidedAt: null })
    .session(session ?? null)
    .lean()) as MembershipRow[];
  return rows.sort(
    (a, b) =>
      b.endDate.localeCompare(a.endDate) ||
      b.startDate.localeCompare(a.startDate) ||
      String(b._id).localeCompare(String(a._id)),
  );
}

async function checkTrainer(id: string, session: ClientSession): Promise<Types.ObjectId> {
  const oid = toOid(id);
  const user = oid
    ? await User.findOne({ _id: oid, role: 'trainer', status: 'active' }, { _id: 1 })
        .session(session)
        .lean()
    : null;
  if (!user) throw trainerInvalid();
  return user._id;
}

async function findBatch(
  id: string,
  modeId: Types.ObjectId,
  endDate: string,
  today: string,
  session: ClientSession,
  excludeMembership?: Types.ObjectId,
): Promise<BatchRow> {
  const oid = toOid(id);
  const batch = oid
    ? ((await Batch.findById(oid).session(session).lean()) as BatchRow | null)
    : null;
  if (!batch) throw notFound.batch();
  if (!batch.active) throw conflict(409, 'That batch is archived', 'batch_inactive');
  if (String(batch.modeId) !== String(modeId)) throw modeMismatch('That batch is in another mode');
  if (endDate >= today) {
    const taken = await Membership.countDocuments({
      batchId: batch._id,
      voidedAt: null,
      endDate: { $gte: today },
      ...(excludeMembership ? { _id: { $ne: excludeMembership } } : {}),
    }).session(session);
    if (taken >= batch.capacity) throw batchFull();
  }
  return batch;
}

async function warningsFor(
  trainerId: Types.ObjectId | null,
  today: string,
  session: ClientSession,
): Promise<Warning[]> {
  if (!trainerId) return [];
  const [clients, limit] = await Promise.all([
    clientCount(String(trainerId), today, session),
    trainerClientLimit(session),
  ]);
  return clients > limit ? ['trainer_over_limit'] : [];
}

/**
 * Sells (or records) a membership inside `s`: checks the plan, mode, batch, trainer, offer, dates,
 * overlap and the renewal link, then writes the membership, its assignment row and the audit row.
 * Used on its own and inside the add-member transaction.
 */
export async function createMembershipIn(
  actor: Actor,
  input: CreateMembership,
  now: Date,
  s: ClientSession,
): Promise<{ row: MembershipRow; warnings: Warning[] }> {
  const today = todayIst(now);
  const source = input.source ?? 'sale';
  if (source === 'migrated' && actor.role !== 'owner') {
    throw conflict(403, 'Only the owner can record an existing membership', 'owner_only');
  }
  const memberOid = toOid(input.memberId);
  const member = memberOid
    ? await User.findOne({ _id: memberOid, role: 'member' }, { _id: 1 }).session(s).lean()
    : null;
  if (!member) throw notFound.member();
  const planOid = toOid(input.planId);
  const plan = planOid ? await Plan.findById(planOid).session(s).lean() : null;
  if (!plan) throw notFound.plan();
  if (!plan.active) throw conflict(409, 'That plan is archived', 'plan_inactive');
  const mode = await Mode.findById(plan.modeId, { name: 1 }).session(s).lean();

  const soldOn = input.soldOn ?? today;
  const startDate = input.startDate;
  const startOk =
    source === 'migrated'
      ? startDate <= today
      : startDate >= addDays(today, -30) && startDate <= addDays(today, START_AHEAD_DAYS);
  if (!saleDateAllowed(soldOn, today, source) || !startOk) throw saleDateInvalid();
  const endDate = membershipEndDate(startDate, plan.durationMonths);

  const batch = input.batchId
    ? await findBatch(input.batchId, plan.modeId, endDate, today, s)
    : null;
  let trainerId: Types.ObjectId | null;
  if (input.trainerId === undefined) trainerId = batch?.trainerId ?? null;
  else trainerId = input.trainerId === null ? null : await checkTrainer(input.trainerId, s);

  let offer = null;
  if (input.offerId) {
    const offerOid = toOid(input.offerId);
    offer = offerOid ? await Offer.findById(offerOid).session(s).lean() : null;
    if (!offer) throw notFound.offer();
    const applies =
      offer.active &&
      soldOn >= offer.validFrom &&
      soldOn <= offer.validTo &&
      (offer.planIds.length === 0 || offer.planIds.some((p) => String(p) === String(plan._id)));
    if (!applies) throw conflict(400, 'That offer does not apply', 'offer_not_applicable');
  }
  const discount = offer ? discountPaise(offer, plan.feePaise) : 0;
  const price = plan.feePaise - discount;
  const priorPaid = source === 'migrated' ? (input.priorPaidPaise ?? 0) : 0;
  if (priorPaid > price) {
    throw conflict(400, 'Already-paid is more than the price', 'prior_paid_invalid');
  }

  const live = await liveMemberships(member._id, s);
  if (live.some((m) => overlaps({ startDate, endDate }, m))) throw overlapError();
  // Omitted: the latest live membership that ended before this one starts. Null: not a renewal.
  let previous: MembershipRow | null = null;
  if (input.previousMembershipId) {
    previous = live.find((m) => String(m._id) === input.previousMembershipId) ?? null;
    if (!previous || previous.endDate >= startDate) {
      throw conflict(400, 'That is not an earlier membership of this member', 'previous_invalid');
    }
  } else if (input.previousMembershipId === undefined) {
    previous = live.find((m) => m.endDate < startDate) ?? null;
  }
  if (previous && live.some((m) => String(m.previousMembershipId) === String(previous!._id))) {
    throw conflict(409, 'That membership is already renewed', 'already_renewed');
  }

  let created;
  try {
    [created] = await Membership.create(
      [
        {
          memberId: member._id,
          kind: membershipKind(previous !== null),
          source,
          previousMembershipId: previous?._id ?? null,
          plan: {
            planId: plan._id,
            name: plan.name,
            modeId: plan.modeId,
            modeName: mode?.name ?? '',
            durationMonths: plan.durationMonths,
            feePaise: plan.feePaise,
          },
          offer: offer
            ? { offerId: offer._id, name: offer.name, kind: offer.kind, value: offer.value }
            : null,
          discountPaise: discount,
          pricePaise: price,
          priorPaidPaise: priorPaid,
          paidPaise: 0,
          soldOn,
          startDate,
          endDate,
          batchId: batch?._id ?? null,
          batchLabel: batch ? label(batch) : null,
          trainerId,
          note: input.note ?? '',
          soldBy: actor.id,
          clientId: input.clientId,
        },
      ],
      { session: s },
    );
  } catch (e) {
    if (isDuplicate(e, 'previousMembershipId')) {
      throw conflict(409, 'That membership is already renewed', 'already_renewed');
    }
    throw e;
  }
  const row = created!.toObject() as MembershipRow;
  if (trainerId) {
    await openAssignment(
      {
        memberId: member._id,
        trainerId,
        membershipId: row._id,
        from: startDate,
        reason: 'membership_start',
        by: actor.id,
        at: now,
      },
      s,
    );
  }
  await audit(
    {
      actorId: actor.id,
      action: 'membership.create',
      entity: 'membership',
      entityId: row._id,
      after: { memberId: String(member._id), planId: String(plan._id), pricePaise: price },
    },
    { session: s },
  );
  return { row, warnings: await warningsFor(trainerId, today, s) };
}

/** Sells a membership once per (actor, clientId); a replay returns the stored row. */
export async function createMembership(actor: Actor, input: CreateMembership, now: Date) {
  const find = () =>
    Membership.findOne({
      soldBy: actor.id,
      clientId: input.clientId,
    }).lean() as Promise<MembershipRow | null>;
  const replay = await find();
  if (replay) return { row: replay, warnings: [] as Warning[], created: false };
  try {
    const out = await withTx((s) => createMembershipIn(actor, input, now, s));
    return { ...out, created: true };
  } catch (e) {
    if (isDuplicate(e, 'clientId')) {
      const again = await find();
      if (again) return { row: again, warnings: [] as Warning[], created: false };
    }
    throw e;
  }
}

export async function findMembership(id: string): Promise<MembershipRow> {
  const oid = toOid(id);
  const row = oid ? ((await Membership.findById(oid).lean()) as MembershipRow | null) : null;
  if (!row) throw notFound.membership();
  return row;
}

const voidedError = () => conflict(409, 'This membership is void', 'membership_void');

/** Edits batch, trainer, start date and note. A trainer change writes an assignment history row. */
export async function updateMembership(
  actor: Actor,
  id: string,
  input: UpdateMembership,
  now: Date,
) {
  const today = todayIst(now);
  const current = await findMembership(id);
  if (current.voidedAt) throw voidedError();
  return withTx(async (s) => {
    const set: Record<string, unknown> = {};
    const changed: string[] = [];
    let startDate = current.startDate;
    let endDate = current.endDate;
    let startChanged = false;

    if (input.startDate !== undefined && input.startDate !== current.startDate) {
      const hasPayments = await Payment.exists({
        membershipId: current._id,
        voidedAt: null,
      }).session(s);
      if (hasPayments && current.startDate < today) {
        throw conflict(400, 'The start date is locked once payments exist', 'start_locked');
      }
      const ok =
        current.source === 'migrated'
          ? input.startDate <= today
          : input.startDate >= addDays(today, -30) &&
            input.startDate <= addDays(today, START_AHEAD_DAYS);
      if (!ok) throw saleDateInvalid();
      startDate = input.startDate;
      endDate = membershipEndDate(startDate, current.plan.durationMonths);
      const others = (await liveMemberships(current.memberId, s)).filter(
        (m) => String(m._id) !== String(current._id),
      );
      if (others.some((m) => overlaps({ startDate, endDate }, m))) throw overlapError();
      Object.assign(set, { startDate, endDate });
      changed.push('startDate');
      startChanged = true;
    }

    if (input.batchId !== undefined) {
      const currentId = current.batchId ? String(current.batchId) : null;
      if (input.batchId === null) {
        if (currentId !== null) {
          Object.assign(set, { batchId: null, batchLabel: null });
          changed.push('batchId');
        }
      } else if (input.batchId !== currentId) {
        const batch = await findBatch(
          input.batchId,
          current.plan.modeId,
          endDate,
          today,
          s,
          current._id,
        );
        Object.assign(set, { batchId: batch._id, batchLabel: label(batch) });
        changed.push('batchId');
      }
    }

    let warnings: Warning[] = [];
    let newTrainer: Types.ObjectId | null | undefined;
    if (input.trainerId !== undefined) {
      const currentId = current.trainerId ? String(current.trainerId) : null;
      if (input.trainerId !== currentId) {
        newTrainer = input.trainerId === null ? null : await checkTrainer(input.trainerId, s);
        set.trainerId = newTrainer;
        changed.push('trainerId');
      }
    }

    if (input.note !== undefined && input.note !== (current.note ?? '')) {
      set.note = input.note;
      changed.push('note');
    }

    if (!changed.length) return { row: current, warnings };
    const row = (await Membership.findByIdAndUpdate(
      current._id,
      { $set: set },
      { returnDocument: 'after', session: s },
    ).lean()) as MembershipRow;

    if (newTrainer !== undefined) {
      const effective = startDate > today ? startDate : today;
      await closeAssignment(current._id, effective, now, s);
      if (newTrainer) {
        await openAssignment(
          {
            memberId: current.memberId,
            trainerId: newTrainer,
            membershipId: current._id,
            from: effective,
            reason: 'reassigned',
            by: actor.id,
            at: now,
          },
          s,
        );
      }
      warnings = await warningsFor(newTrainer, today, s);
    } else if (startChanged) {
      await TrainerAssignment.updateOne(
        { membershipId: current._id, to: null, from: current.startDate },
        { $set: { from: startDate } },
        { session: s },
      );
    }
    await audit(
      {
        actorId: actor.id,
        action: 'membership.update',
        entity: 'membership',
        entityId: current._id,
        after: { changed },
      },
      { session: s },
    );
    return { row, warnings };
  });
}

/** Owner only. Blocked while live payments exist or a live renewal follows. Closes the trainer stretch. */
export async function voidMembership(actor: Actor, id: string, reason: string, now: Date) {
  const today = todayIst(now);
  const current = await findMembership(id);
  if (current.voidedAt) throw conflict(409, 'This membership is already void', 'already_void');
  return withTx(async (s) => {
    if (await Payment.exists({ membershipId: current._id, voidedAt: null }).session(s)) {
      throw conflict(409, 'Void its payments first', 'has_payments');
    }
    if (await Membership.exists({ previousMembershipId: current._id, voidedAt: null }).session(s)) {
      throw conflict(409, 'Void its renewal first', 'has_renewal');
    }
    const row = (await Membership.findOneAndUpdate(
      { _id: current._id, voidedAt: null },
      { $set: { voidedAt: now, voidedBy: actor.id, voidReason: reason } },
      { returnDocument: 'after', session: s },
    ).lean()) as MembershipRow | null;
    if (!row) throw conflict(409, 'This membership is already void', 'already_void');
    await closeAssignment(current._id, today, now, s, 'membership_void');
    await audit(
      {
        actorId: actor.id,
        action: 'membership.void',
        entity: 'membership',
        entityId: current._id,
        after: { memberId: String(current.memberId) },
      },
      { session: s },
    );
    return row;
  });
}
