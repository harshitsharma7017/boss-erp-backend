import { Types } from 'mongoose';
import { runInGym } from '../../lib/gym-context';
import { Batch } from '../../models/batch';
import { Mode } from '../../models/mode';
import { Offer } from '../../models/offer';
import { Plan } from '../../models/plan';

type Row = { _id: Types.ObjectId } & Record<string, unknown>;

/**
 * Copies a gym's catalog into a new gym (docs/multi-gym-plan.md, MG-13): modes, plans, batches and
 * offers with new ids, links remapped. Never memberships, payments or people: batches lose their
 * trainer (the trainer belongs to the other gym). The copy is recorded as made by the owner.
 */
export async function copyCatalog(fromGymId: string, toGymId: string, actorId: string) {
  const read = <T extends Row>(q: () => Promise<T[]>) => runInGym(fromGymId, q);
  const [modes, plans, batches, offers] = await Promise.all([
    read(() => Mode.find({}).lean<Row[]>().exec()),
    read(() => Plan.find({}).lean<Row[]>().exec()),
    read(() => Batch.find({}).lean<Row[]>().exec()),
    read(() => Offer.find({}).lean<Row[]>().exec()),
  ]);
  const ids = new Map<string, Types.ObjectId>();
  const fresh = (old: unknown) => {
    const key = String(old);
    let id = ids.get(key);
    if (!id) ids.set(key, (id = new Types.ObjectId()));
    return id;
  };
  const remap = (old: unknown) => (old ? fresh(old) : null);
  const by = new Types.ObjectId(actorId);
  const strip = ({ _id, gymId: _g, createdAt: _c, updatedAt: _u, ...rest }: Row) => ({
    ...rest,
    _id: fresh(_id),
    createdBy: by,
    updatedBy: by,
    clientId: `copy-${String(_id)}`,
  });

  await runInGym(toGymId, async () => {
    // Plans and batches first get their new ids so modes can point at them.
    const planRows = plans.map((p) => ({ ...strip(p), modeId: fresh(p.modeId) }));
    const batchRows = batches.map((b) => ({
      ...strip(b),
      modeId: fresh(b.modeId),
      trainerId: null,
    }));
    const modeRows = modes.map((m) => ({
      ...strip(m),
      defaultPlanId: remap(m.defaultPlanId),
      defaultBatchId: remap(m.defaultBatchId),
    }));
    const offerRows = offers.map((o) => ({
      ...strip(o),
      planIds: ((o.planIds as unknown[]) ?? []).map(fresh),
    }));
    if (modeRows.length) await Mode.insertMany(modeRows);
    if (planRows.length) await Plan.insertMany(planRows);
    if (batchRows.length) await Batch.insertMany(batchRows);
    if (offerRows.length) await Offer.insertMany(offerRows);
  });
  return {
    modes: modes.length,
    plans: plans.length,
    batches: batches.length,
    offers: offers.length,
  };
}
