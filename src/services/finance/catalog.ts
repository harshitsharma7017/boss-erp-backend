import type { ClientSession, Types } from 'mongoose';
import type {
  Catalog,
  CreateBatch,
  CreateMode,
  CreateOffer,
  CreatePlan,
  UpdateBatch,
  UpdateMode,
  UpdateOffer,
  UpdatePlan,
} from '../../contract';
import { nameKeyOf } from '../../domain/text/name-key';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { withTx } from '../../lib/tx';
import { Batch, type BatchRow } from '../../models/batch';
import { Membership } from '../../models/membership';
import { Mode, type ModeRow } from '../../models/mode';
import { Offer, type OfferRow } from '../../models/offer';
import { Plan, type PlanRow } from '../../models/plan';
import { User } from '../../models/user';
import { isDuplicate, modeMismatch, nameTaken, notFound, toOid, trainerInvalid } from './errors';

export const modeDto = (m: ModeRow, plans: PlanRow[], batches: BatchRow[]) => {
  const plan = m.defaultPlanId
    ? plans.find((p) => String(p._id) === String(m.defaultPlanId) && p.active)
    : undefined;
  const batch = m.defaultBatchId
    ? batches.find((b) => String(b._id) === String(m.defaultBatchId) && b.active)
    : undefined;
  return {
    id: String(m._id),
    name: m.name,
    active: m.active,
    defaultPlanId: m.defaultPlanId ? String(m.defaultPlanId) : null,
    defaultBatchId: m.defaultBatchId ? String(m.defaultBatchId) : null,
    preset:
      m.active && plan
        ? {
            planId: String(plan._id),
            batchId: batch ? String(batch._id) : null,
            trainerId: batch?.trainerId ? String(batch.trainerId) : null,
            feePaise: plan.feePaise,
          }
        : null,
  };
};

export const planDto = (p: PlanRow) => ({
  id: String(p._id),
  modeId: String(p.modeId),
  name: p.name,
  durationMonths: p.durationMonths,
  feePaise: p.feePaise,
  active: p.active,
});

export const offerDto = (o: OfferRow) => ({
  id: String(o._id),
  name: o.name,
  kind: o.kind,
  value: o.value,
  validFrom: o.validFrom,
  validTo: o.validTo,
  planIds: o.planIds.map(String),
  active: o.active,
});

export const batchDto = (
  b: BatchRow,
  trainers: Map<string, { firstName: string; role: 'trainer' }>,
  enrolled: number,
) => {
  const t = b.trainerId ? trainers.get(String(b.trainerId)) : undefined;
  return {
    id: String(b._id),
    modeId: String(b.modeId),
    name: b.name,
    days: b.days,
    startTime: b.startTime,
    endTime: b.endTime,
    trainer:
      b.trainerId && t ? { id: String(b.trainerId), firstName: t.firstName, role: t.role } : null,
    capacity: b.capacity,
    enrolled,
    active: b.active,
  };
};

/** Live memberships that have not ended, per batch. */
export async function enrolledByBatch(ids: Types.ObjectId[], today: string) {
  if (!ids.length) return new Map<string, number>();
  const rows = await Membership.aggregate<{ _id: Types.ObjectId; n: number }>([
    { $match: { batchId: { $in: ids }, voidedAt: null, endDate: { $gte: today } } },
    { $group: { _id: '$batchId', n: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
}

async function trainerMap(ids: (Types.ObjectId | null | undefined)[]) {
  const wanted = ids.filter((i): i is Types.ObjectId => !!i);
  const users = wanted.length
    ? await User.find({ _id: { $in: wanted } }, { firstName: 1, role: 1 }).lean()
    : [];
  return new Map(
    users.map((u) => [String(u._id), { firstName: u.firstName, role: 'trainer' as const }]),
  );
}

export async function loadCatalog(today: string): Promise<Catalog> {
  const [modes, plans, batches, offers] = await Promise.all([
    Mode.find({}).sort({ sortOrder: 1, _id: 1 }).lean() as Promise<ModeRow[]>,
    Plan.find({}).sort({ modeId: 1, durationMonths: 1, _id: 1 }).lean() as Promise<PlanRow[]>,
    Batch.find({}).sort({ modeId: 1, startTime: 1, _id: 1 }).lean() as Promise<BatchRow[]>,
    Offer.find({}).sort({ validFrom: -1, _id: 1 }).lean() as Promise<OfferRow[]>,
  ]);
  const trainers = await trainerMap(batches.map((b) => b.trainerId));
  const enrolled = await enrolledByBatch(
    batches.map((b) => b._id),
    today,
  );
  return {
    modes: modes.map((m) => modeDto(m, plans, batches)),
    plans: plans.map(planDto),
    batches: batches.map((b) => batchDto(b, trainers, enrolled.get(String(b._id)) ?? 0)),
    offers: offers.map(offerDto),
  };
}

const changed = (input: object) =>
  Object.entries(input)
    .filter(([, v]) => v !== undefined)
    .map(([k]) => k);

const timeError = () =>
  new HttpError(400, 'The end time must be after the start time', 'time_invalid');
const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** A trainer id must be an active trainer; null clears. */
async function checkTrainer(id: string | null | undefined): Promise<Types.ObjectId | null> {
  if (id === null || id === undefined) return null;
  const oid = toOid(id);
  const user = oid
    ? await User.findOne({ _id: oid, role: 'trainer', status: 'active' }, { _id: 1 }).lean()
    : null;
  if (!user) throw trainerInvalid();
  return user._id;
}

async function findMode(id: string): Promise<ModeRow> {
  const oid = toOid(id);
  const row = oid ? ((await Mode.findById(oid).lean()) as ModeRow | null) : null;
  if (!row) throw notFound.mode();
  return row;
}

type Actor = { id: string };
/** The parsed offer input (planIds defaults to []). */
type CreateOfferParsed = Omit<CreateOffer, 'planIds'> & { planIds: string[] };

/** Create once per (actor, clientId). A duplicate name maps to 409 name_taken. */
async function createOnce<T extends { _id: Types.ObjectId }>(
  find: () => Promise<T | null>,
  insert: (s: ClientSession) => Promise<T>,
): Promise<{ row: T; created: boolean }> {
  const replay = await find();
  if (replay) return { row: replay, created: false };
  try {
    return { row: await withTx(insert), created: true };
  } catch (e) {
    if (isDuplicate(e, 'clientId')) {
      const again = await find();
      if (again) return { row: again, created: false };
    }
    if (isDuplicate(e, 'nameKey')) throw nameTaken();
    throw e;
  }
}

async function updateOnce<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (isDuplicate(e, 'nameKey')) throw nameTaken();
    throw e;
  }
}

// Modes

export async function createMode(actor: Actor, input: CreateMode) {
  const { row, created } = await createOnce(
    () =>
      Mode.findOne({
        createdBy: actor.id,
        clientId: input.clientId,
      }).lean() as Promise<ModeRow | null>,
    async (s) => {
      const count = await Mode.countDocuments({}, { session: s });
      const [doc] = await Mode.create(
        [
          {
            name: input.name,
            nameKey: nameKeyOf(input.name),
            sortOrder: count,
            createdBy: actor.id,
            updatedBy: actor.id,
            clientId: input.clientId,
          },
        ],
        { session: s },
      );
      await audit(
        { actorId: actor.id, action: 'mode.create', entity: 'mode', entityId: doc!._id },
        { session: s },
      );
      return doc!.toObject() as ModeRow;
    },
  );
  return { row, created };
}

export async function updateMode(actor: Actor, id: string, input: UpdateMode) {
  const mode = await findMode(id);
  const set: Record<string, unknown> = { updatedBy: actor.id };
  if (input.name !== undefined) {
    set.name = input.name;
    set.nameKey = nameKeyOf(input.name);
  }
  if (input.active !== undefined) set.active = input.active;
  if (input.defaultPlanId !== undefined) {
    if (input.defaultPlanId === null) set.defaultPlanId = null;
    else {
      const oid = toOid(input.defaultPlanId);
      const plan = oid ? await Plan.findById(oid, { modeId: 1 }).lean() : null;
      if (!plan) throw notFound.plan();
      if (String(plan.modeId) !== String(mode._id))
        throw modeMismatch('That plan is in another mode');
      set.defaultPlanId = plan._id;
    }
  }
  if (input.defaultBatchId !== undefined) {
    if (input.defaultBatchId === null) set.defaultBatchId = null;
    else {
      const oid = toOid(input.defaultBatchId);
      const batch = oid ? await Batch.findById(oid, { modeId: 1 }).lean() : null;
      if (!batch) throw notFound.batch();
      if (String(batch.modeId) !== String(mode._id)) {
        throw modeMismatch('That batch is in another mode');
      }
      set.defaultBatchId = batch._id;
    }
  }
  return updateOnce(() =>
    withTx(async (s) => {
      const row = (await Mode.findByIdAndUpdate(
        mode._id,
        { $set: set },
        {
          returnDocument: 'after',
          session: s,
        },
      ).lean()) as ModeRow;
      await audit(
        {
          actorId: actor.id,
          action: 'mode.update',
          entity: 'mode',
          entityId: mode._id,
          after: { changed: changed(input) },
        },
        { session: s },
      );
      return row;
    }),
  );
}

// Plans

export async function createPlan(actor: Actor, input: CreatePlan) {
  const mode = await findMode(input.modeId);
  return createOnce(
    () =>
      Plan.findOne({
        createdBy: actor.id,
        clientId: input.clientId,
      }).lean() as Promise<PlanRow | null>,
    async (s) => {
      const [doc] = await Plan.create(
        [
          {
            modeId: mode._id,
            name: input.name,
            nameKey: nameKeyOf(input.name),
            durationMonths: input.durationMonths,
            feePaise: input.feePaise,
            createdBy: actor.id,
            updatedBy: actor.id,
            clientId: input.clientId,
          },
        ],
        { session: s },
      );
      await audit(
        {
          actorId: actor.id,
          action: 'plan.create',
          entity: 'plan',
          entityId: doc!._id,
          after: {
            modeId: String(mode._id),
            durationMonths: input.durationMonths,
            feePaise: input.feePaise,
          },
        },
        { session: s },
      );
      return doc!.toObject() as PlanRow;
    },
  );
}

export async function updatePlan(actor: Actor, id: string, input: UpdatePlan) {
  const oid = toOid(id);
  const plan = oid ? await Plan.findById(oid, { _id: 1 }).lean() : null;
  if (!plan) throw notFound.plan();
  const set: Record<string, unknown> = { ...input, updatedBy: actor.id };
  if (input.name !== undefined) set.nameKey = nameKeyOf(input.name);
  return updateOnce(() =>
    withTx(async (s) => {
      const row = (await Plan.findByIdAndUpdate(
        plan._id,
        { $set: set },
        {
          returnDocument: 'after',
          session: s,
        },
      ).lean()) as PlanRow;
      await audit(
        {
          actorId: actor.id,
          action: 'plan.update',
          entity: 'plan',
          entityId: plan._id,
          after: { changed: changed(input) },
        },
        { session: s },
      );
      return row;
    }),
  );
}

// Batches

export async function createBatch(actor: Actor, input: CreateBatch) {
  const mode = await findMode(input.modeId);
  if (mins(input.endTime) <= mins(input.startTime)) throw timeError();
  const trainerId = await checkTrainer(input.trainerId);
  return createOnce(
    () =>
      Batch.findOne({
        createdBy: actor.id,
        clientId: input.clientId,
      }).lean() as Promise<BatchRow | null>,
    async (s) => {
      const [doc] = await Batch.create(
        [
          {
            modeId: mode._id,
            name: input.name,
            days: [...input.days].sort((a, b) => a - b),
            startTime: input.startTime,
            endTime: input.endTime,
            trainerId,
            capacity: input.capacity,
            createdBy: actor.id,
            updatedBy: actor.id,
            clientId: input.clientId,
          },
        ],
        { session: s },
      );
      await audit(
        {
          actorId: actor.id,
          action: 'batch.create',
          entity: 'batch',
          entityId: doc!._id,
          after: { modeId: String(mode._id), trainerId: trainerId ? String(trainerId) : null },
        },
        { session: s },
      );
      return doc!.toObject() as BatchRow;
    },
  );
}

export async function updateBatch(actor: Actor, id: string, input: UpdateBatch) {
  const oid = toOid(id);
  const batch = oid ? ((await Batch.findById(oid).lean()) as BatchRow | null) : null;
  if (!batch) throw notFound.batch();
  const start = input.startTime ?? batch.startTime;
  const end = input.endTime ?? batch.endTime;
  if (mins(end) <= mins(start)) throw timeError();
  const set: Record<string, unknown> = { ...input, updatedBy: actor.id };
  if (input.days) set.days = [...input.days].sort((a, b) => a - b);
  if (input.trainerId !== undefined) set.trainerId = await checkTrainer(input.trainerId);
  return withTx(async (s) => {
    const row = (await Batch.findByIdAndUpdate(
      batch._id,
      { $set: set },
      {
        returnDocument: 'after',
        session: s,
      },
    ).lean()) as BatchRow;
    await audit(
      {
        actorId: actor.id,
        action: 'batch.update',
        entity: 'batch',
        entityId: batch._id,
        after: { changed: changed(input) },
      },
      { session: s },
    );
    return row;
  });
}

// Offers

const datesError = () =>
  new HttpError(400, 'The offer must end on or after it starts', 'offer_dates_invalid');

async function checkPlanIds(ids: string[]): Promise<Types.ObjectId[]> {
  const oids = ids.map(toOid);
  if (oids.some((o) => !o)) throw new HttpError(400, 'Unknown plan', 'plan_invalid');
  const unique = [...new Map((oids as Types.ObjectId[]).map((o) => [String(o), o])).values()];
  const found = await Plan.countDocuments({ _id: { $in: unique } });
  if (found !== unique.length) throw new HttpError(400, 'Unknown plan', 'plan_invalid');
  return unique;
}

export async function createOffer(actor: Actor, input: CreateOfferParsed) {
  if (input.validFrom > input.validTo) throw datesError();
  const planIds = await checkPlanIds(input.planIds);
  return createOnce(
    () =>
      Offer.findOne({
        createdBy: actor.id,
        clientId: input.clientId,
      }).lean() as Promise<OfferRow | null>,
    async (s) => {
      const [doc] = await Offer.create(
        [
          {
            name: input.name,
            kind: input.kind,
            value: input.value,
            validFrom: input.validFrom,
            validTo: input.validTo,
            planIds,
            createdBy: actor.id,
            updatedBy: actor.id,
            clientId: input.clientId,
          },
        ],
        { session: s },
      );
      await audit(
        { actorId: actor.id, action: 'offer.create', entity: 'offer', entityId: doc!._id },
        { session: s },
      );
      return doc!.toObject() as OfferRow;
    },
  );
}

export async function updateOffer(actor: Actor, id: string, input: UpdateOffer) {
  const oid = toOid(id);
  const offer = oid ? ((await Offer.findById(oid).lean()) as OfferRow | null) : null;
  if (!offer) throw notFound.offer();
  if ((input.validFrom ?? offer.validFrom) > (input.validTo ?? offer.validTo)) throw datesError();
  const set: Record<string, unknown> = { ...input, updatedBy: actor.id };
  if (input.planIds) set.planIds = await checkPlanIds(input.planIds);
  return withTx(async (s) => {
    const row = (await Offer.findByIdAndUpdate(
      offer._id,
      { $set: set },
      {
        returnDocument: 'after',
        session: s,
      },
    ).lean()) as OfferRow;
    await audit(
      {
        actorId: actor.id,
        action: 'offer.update',
        entity: 'offer',
        entityId: offer._id,
        after: { changed: changed(input) },
      },
      { session: s },
    );
    return row;
  });
}

/** Rows for a single-resource response: the full lists the DTOs need. */
export async function modeResponse(row: ModeRow) {
  const [plans, batches] = await Promise.all([
    Plan.find({ modeId: row._id }).lean() as Promise<PlanRow[]>,
    Batch.find({ modeId: row._id }).lean() as Promise<BatchRow[]>,
  ]);
  return modeDto(row, plans, batches);
}

export async function batchResponse(row: BatchRow, today: string) {
  const [trainers, enrolled] = await Promise.all([
    trainerMap([row.trainerId]),
    enrolledByBatch([row._id], today),
  ]);
  return batchDto(row, trainers, enrolled.get(String(row._id)) ?? 0);
}

/** What choosing a mode fills in (the catalog already carries it; this is for one mode). */
export async function presetFor(modeId: string) {
  return (await modeResponse(await findMode(modeId))).preset;
}
