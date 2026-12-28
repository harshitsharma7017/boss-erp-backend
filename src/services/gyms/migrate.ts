import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import mongoose, { Types } from 'mongoose';
import { runSystem } from '../../lib/gym-context';
import { Gym } from '../../models/gym';
import { isGymScoped } from '../../models/plugins/gym-scoped';
import { Counter } from '../../models/counter';
import { receiptCounterId } from '../../domain/finance/receipt';
import { provisionGym } from './provision';

export const FIRST_GYM = { name: 'BOSS Fitness', code: 'MAIN' } as const;

export interface MigrateResult {
  gymId: string;
  createdGym: boolean;
  /** Documents given the first gym's id, per collection (only collections that needed it). */
  filled: Record<string, number>;
}

/**
 * The first gym's receipts continue the old series' count under its own code (MG-08):
 * 'receipt:2026-27' at 45 makes 'receipt:MAIN:2026-27' at least 45, so the next is MAIN/…/000046.
 */
export async function carryReceiptCounters(gymCode: string): Promise<void> {
  const old = await Counter.find({ _id: /^receipt:\d{4}-\d{2}$/ })
    .lean()
    .exec();
  for (const c of old) {
    const fy = String(c._id).slice('receipt:'.length);
    await Counter.updateOne(
      { _id: receiptCounterId(fy, gymCode) },
      { $max: { seq: c.seq } },
      { upsert: true },
    ).exec();
  }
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
export async function migrateToGyms(
  opts: { loadModels?: boolean; scanLocation?: string } = {},
): Promise<MigrateResult> {
  if (opts.loadModels !== false) await loadAllModels();
  return runSystem(async () => {
    let gym = await Gym.findOne().sort({ createdAt: 1, _id: 1 }).exec();
    const createdGym = !gym;
    // The first gym keeps the configured location, so printed wall codes keep working.
    gym ??= await Gym.create({ ...FIRST_GYM, scanLocation: opts.scanLocation ?? 'main' });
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
    await carryReceiptCounters(gym.code);
    // Unique indexes become per gym (shift codes, channel slugs, settings keys and more): drop the old
    // whole-database ones and build the new ones.
    for (const name of mongoose.modelNames().sort()) {
      const model = mongoose.model(name);
      if (isGymScoped(model.schema)) await model.syncIndexes();
    }
    await provisionGym(String(gymId));
    return { gymId: String(gymId), createdGym, filled };
  });
}
