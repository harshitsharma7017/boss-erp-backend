import { currentScope, runSystem } from '../../lib/gym-context';
import { Gym } from '../../models/gym';

/**
 * The location id for the gym in scope's check-in codes (MG-07): the gym's `scanLocation`, else its
 * code in lower case, else (no gym record: tests, or a database before the migration) `fallback`,
 * which is SCAN_LOCATION_ID.
 */
export async function scanLocationFor(fallback: string): Promise<string> {
  const scope = currentScope();
  if (scope?.kind !== 'gym') return fallback;
  const gym = await runSystem(() =>
    Gym.findById(scope.gymId, { scanLocation: 1, code: 1 }).lean().exec(),
  );
  if (!gym) return fallback;
  return gym.scanLocation || gym.code.toLowerCase();
}
