import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import mongoose, { Types } from 'mongoose';
import { runSystem } from '../../lib/gym-context';
import { Gym } from '../../models/gym';
import { isGymScoped } from '../../models/plugins/gym-scoped';

export const FIRST_GYM = { name: 'BOSS Fitness', code: 'MAIN' } as const;

export interface MigrateResult {
  gymId: string;
  createdGym: boolean;
  /** Documents given the first gym's id, per collection (only collections that needed it). */
  filled: Record<string, number>;
}

/** Loads every model file so mongoose.modelNames() is complete. */
async function loadAllModels(): Promise<void> {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../models');
  for (const f of await readdir(dir)) {
    if (/\.(ts|js)$/.test(f) && !/\.test\./.test(f)) await import(path.join(dir, f));
  }
}

/**
 * docs/multi-gym-plan.md, "Migration" (MG-11): puts everything that existed before multiple gyms
 * into the first gym. Creates that gym if there is none, then sets `gymId` on every document of a
 * gym-scoped collection that lacks one (owners keep none). Safe to run again: the second run finds
 * nothing to fill.
 */
export async function migrateToGyms(opts: { loadModels?: boolean } = {}): Promise<MigrateResult> {
  if (opts.loadModels !== false) await loadAllModels();
  return runSystem(async () => {
    let gym = await Gym.findOne().sort({ createdAt: 1, _id: 1 }).exec();
    const createdGym = !gym;
    gym ??= await Gym.create(FIRST_GYM);
    const gymId = new Types.ObjectId(String(gym._id));
    const filled: Record<string, number> = {};
    for (const name of mongoose.modelNames().sort()) {
      const model = mongoose.model(name);
      if (!isGymScoped(model.schema)) continue;
      const filter: Record<string, unknown> = { gymId: { $exists: false } };
      if (name === 'User') filter.role = { $ne: 'owner' };
      // Raw driver: no middleware, no validation of unrelated fields on old documents.
      const r = await model.collection.updateMany(filter, { $set: { gymId } });
      if (r.modifiedCount) filled[model.collection.collectionName] = r.modifiedCount;
    }
    return { gymId: String(gymId), createdGym, filled };
  });
}
