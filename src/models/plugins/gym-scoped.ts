import { Schema, Types, type Aggregate, type Query } from 'mongoose';
import {
  currentScope,
  gymRequired,
  requireScope,
  scopedGymId,
  type GymScope,
} from '../../lib/gym-context';
import { HttpError } from '../../lib/http-error';

/** Every query middleware that reads or writes by filter (findById and exists go through findOne). */
const QUERY_HOOKS = [
  'find',
  'findOne',
  'findOneAndUpdate',
  'findOneAndDelete',
  'findOneAndReplace',
  'countDocuments',
  'distinct',
  'updateOne',
  'updateMany',
  'deleteOne',
  'deleteMany',
  'replaceOne',
] as const;

/** Query hooks that change documents: refused in the All gyms view, which is read-only. */
const WRITE_HOOKS = new Set<string>([
  'findOneAndUpdate',
  'findOneAndDelete',
  'findOneAndReplace',
  'updateOne',
  'updateMany',
  'deleteOne',
  'deleteMany',
  'replaceOne',
]);

const wrongGym = () => new HttpError(403, 'That belongs to another gym', 'wrong_gym');

/** Every schema the plugin was applied to (the migration and the isolation tests walk these). */
const scopedSchemas = new WeakSet<object>();
export const isGymScoped = (schema: object): boolean => scopedSchemas.has(schema);

export interface GymScopedOptions {
  /** Users: the owner has no gym and is visible in every gym. */
  ownerExempt?: boolean;
  /**
   * Audit log: a write outside one gym (the owner's own account changes) is kept with no gym instead
   * of failing; reads are still filtered to the gym in scope.
   */
  optional?: boolean;
}

/**
 * Makes a collection gym-wise (docs/multi-gym-plan.md, "Automatic filtering"): adds `gymId`, filters
 * every query and aggregation to the gym in scope, fills `gymId` on new documents, and refuses writes
 * that would move a document into another gym. With no scope at all it throws `unscoped_query`.
 * `bulkWrite` and `estimatedDocumentCount` bypass middleware, so callers set `gymId` themselves.
 */
export function gymScoped(schema: Schema, opts: GymScopedOptions = {}): void {
  scopedSchemas.add(schema);
  // A schema may declare gymId itself (for typing); the plugin then adds only the rule.
  if (!schema.path('gymId')) {
    schema.add({ gymId: { type: Schema.Types.ObjectId, ref: 'Gym', index: true } });
  }
  // Mongoose accepts a function here (required unless the user is the owner); its typing does not.
  const required = opts.optional
    ? false
    : opts.ownerExempt
      ? function (this: { role?: string }) {
          return this.role !== 'owner';
        }
      : true;
  schema.path('gymId').required(required as boolean);

  const filterFor = (gymId: string) => {
    const id = new Types.ObjectId(gymId);
    return opts.ownerExempt ? { $or: [{ gymId: id }, { role: 'owner' }] } : { gymId: id };
  };

  const guardUpdate = (q: Query<unknown, unknown>, scope: GymScope) => {
    if (scope.kind !== 'gym') return;
    const u = q.getUpdate() as Record<string, unknown> | null;
    if (!u) return;
    const set = (u.$set as Record<string, unknown> | undefined) ?? {};
    const target = u.gymId ?? set.gymId;
    if (target !== undefined && String(target) !== scope.gymId) throw wrongGym();
  };

  for (const hook of QUERY_HOOKS) {
    schema.pre(hook, { document: false, query: true }, function (this: Query<unknown, unknown>) {
      const scope = requireScope();
      if (scope.kind === 'all' && WRITE_HOOKS.has(hook)) throw gymRequired();
      if (scope.kind === 'gym') this.and([filterFor(scope.gymId)]);
      guardUpdate(this, scope);
    });
  }

  schema.pre('aggregate', function (this: Aggregate<unknown>) {
    const scope = requireScope();
    if (scope.kind === 'gym') this.pipeline().unshift({ $match: filterFor(scope.gymId) });
  });

  const fill = (doc: { gymId?: unknown; role?: string; set?: unknown }) => {
    if (opts.ownerExempt && doc.role === 'owner') {
      doc.gymId = undefined;
      return;
    }
    if (opts.optional) {
      const scope = currentScope();
      if (scope?.kind !== 'gym') return;
      if (doc.gymId == null) doc.gymId = new Types.ObjectId(scope.gymId);
      return;
    }
    const scope = requireScope();
    if (scope.kind === 'all') throw gymRequired(); // All gyms is read-only: a new record needs one gym
    if (scope.kind !== 'gym') return; // system: the caller sets gymId (validation requires it)
    if (doc.gymId == null) doc.gymId = new Types.ObjectId(scope.gymId);
    else if (String(doc.gymId) !== scope.gymId) throw wrongGym();
  };

  schema.pre('validate', function () {
    fill(this as unknown as { gymId?: unknown; role?: string });
  });

  schema.pre('insertMany', function (this: unknown, ...args: unknown[]) {
    // Mongoose passes the documents as the first argument (after `next` in older versions).
    const docs = args.find(Array.isArray) as { gymId?: unknown; role?: string }[] | undefined;
    for (const d of docs ?? []) fill(d);
  });

  schema.pre('estimatedDocumentCount', function () {
    throw new HttpError(
      500,
      'estimatedDocumentCount ignores the gym; use countDocuments',
      'unscoped_query',
    );
  });
}

/**
 * `{ gymId }` of the one gym in scope, for `bulkWrite` filters and upserts, which skip middleware.
 * Throws `gym_required` outside a single gym.
 */
export function gymMatch(): { gymId: Types.ObjectId } {
  return { gymId: new Types.ObjectId(scopedGymId()) };
}
