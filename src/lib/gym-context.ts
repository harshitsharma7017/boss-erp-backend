import { AsyncLocalStorage } from 'node:async_hooks';
import { HttpError } from './http-error';

/**
 * Which gym the current request or job works in (docs/multi-gym-plan.md):
 * - `gym`: one gym; every gym-scoped query is filtered to it and new documents get its id;
 * - `all`: the owner's All gyms view (every read request); queries are not filtered and writes to a
 *   gym-scoped collection answer `gym_required`;
 * - `system`: login, migrations and jobs that choose their gyms themselves; not filtered;
 * - `none`: the owner chose All gyms (or has several gyms and chose none) on a write: every
 *   gym-scoped query answers 400 `gym_required`.
 */
export type GymScope =
  | { kind: 'gym'; gymId: string }
  | { kind: 'all' }
  | { kind: 'system' }
  | { kind: 'none' }
  /** Set at the start of every HTTP request: nothing chosen yet, so scoped queries throw. */
  | { kind: 'unscoped' };

const storage = new AsyncLocalStorage<GymScope>();

/**
 * Used when no scope is set. Unset in production, so an unscoped query throws `unscoped_query`.
 * The test setup points it at a default gym so tests that write models directly keep working; the
 * isolation tests switch it off to prove every route sets its own scope.
 */
let fallback: GymScope | undefined;

export function setFallbackScope(scope: GymScope | undefined): void {
  fallback = scope;
}

/** The tests' default scope, used where a request finds no gym at all (a database with no gyms). */
export const fallbackScope = (): GymScope | undefined => fallback;

export function currentScope(): GymScope | undefined {
  return storage.getStore() ?? fallback;
}

export const gymRequired = () => new HttpError(400, 'Choose a gym first', 'gym_required');

/** The scope, or an error naming the problem (code `unscoped_query`). */
export function requireScope(): GymScope {
  const scope = currentScope();
  if (!scope || scope.kind === 'unscoped') {
    throw new HttpError(500, 'Gym-scoped query without a gym scope', 'unscoped_query');
  }
  if (scope.kind === 'none') throw gymRequired();
  return scope;
}

/** The one gym in scope; throws `gym_required` in an All gyms or system scope. */
export function scopedGymId(): string {
  const scope = requireScope();
  if (scope.kind !== 'gym') throw gymRequired();
  return scope.gymId;
}

export const runInGym = <T>(gymId: string, fn: () => T): T =>
  storage.run({ kind: 'gym', gymId }, fn);
export const runAllGyms = <T>(fn: () => T): T => storage.run({ kind: 'all' }, fn);
export const runSystem = <T>(fn: () => T): T => storage.run({ kind: 'system' }, fn);
export const runInScope = <T>(scope: GymScope, fn: () => T): T => storage.run(scope, fn);

/**
 * First middleware of the app: a request starts with no gym, so the tests' fallback scope never hides
 * a route that forgot to choose one. requireAuth and inPublicGym set the real scope.
 */
export const startUnscoped = (_req: unknown, _res: unknown, next: () => void): void =>
  storage.run({ kind: 'unscoped' }, next);
