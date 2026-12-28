import type { RequestHandler } from 'express';
import type { Logger } from 'pino';
import { Gym } from '../models/gym';
import { currentScope, fallbackScope, runInGym, runInScope, runSystem } from './gym-context';
// Note: run*(() => query) must return query.exec(): a Mongoose query runs when awaited, which would
// otherwise happen outside the scope.
import { HttpError } from './http-error';

/** Active gyms, oldest first (the first one is the default for the public website form). */
export async function activeGymIds(): Promise<string[]> {
  const gyms = await runSystem(() =>
    Gym.find({ active: true }, { _id: 1 }).sort({ createdAt: 1, _id: 1 }).lean().exec(),
  );
  return gyms.map((g) => String(g._id));
}

/**
 * Runs a job once per active gym inside that gym's scope (docs/multi-gym-plan.md, "Jobs"). A failure
 * in one gym is logged and the other gyms still run. With no gyms yet (tests, a fresh database before
 * the migration) it runs once in the ambient scope, which is the test default.
 */
export async function forEachGym<T>(
  logger: Pick<Logger, 'error'> | undefined,
  fn: (gymId: string | null) => Promise<T>,
): Promise<T[]> {
  const ids = await activeGymIds();
  if (ids.length === 0) {
    const scope = currentScope() ?? fallbackScope();
    return scope ? [await runInScope(scope, () => fn(null))] : [];
  }
  const out: T[] = [];
  for (const gymId of ids) {
    try {
      out.push(await runInGym(gymId, () => fn(gymId)));
    } catch (err) {
      logger?.error({ err, gymId }, 'job failed for one gym');
    }
  }
  return out;
}

/**
 * Public routes (website enquiry form, call-provider webhooks) have no signed-in user: they work in
 * the gym named by `gymCode` when the caller sends one, else the first active gym.
 */
export function inPublicGym(): RequestHandler {
  return async (req, _res, next) => {
    const code = typeof req.query.gym === 'string' ? req.query.gym.trim().toUpperCase() : '';
    const gym = await runSystem(() =>
      code
        ? Gym.findOne({ code, active: true }, { _id: 1 }).lean().exec()
        : Gym.findOne({ active: true }, { _id: 1 }).sort({ createdAt: 1, _id: 1 }).lean().exec(),
    );
    if (!gym) {
      if (code) throw new HttpError(404, 'Unknown gym', 'gym_not_found');
      // No gyms yet: the tests' default gym; in production scoped queries then throw unscoped_query.
      const fb = fallbackScope();
      return fb ? runInScope(fb, next) : next();
    }
    runInGym(String(gym._id), next);
  };
}

/** Adds up per-gym job results: numbers are summed, flags are true if any gym's is. */
export function mergeCounts<T extends object>(rows: T[], empty: T): T {
  const out = { ...empty } as Record<string, unknown>;
  for (const row of rows) {
    for (const [k, v] of Object.entries(row)) {
      if (typeof v === 'number') out[k] = ((out[k] as number | undefined) ?? 0) + v;
      else if (typeof v === 'boolean') out[k] = Boolean(out[k]) || v;
    }
  }
  return out as T;
}
