import type { ClientSession, Types } from 'mongoose';
import type { AuditAction } from '@boss/shared';
import { AuditLog } from '../models/audit-log';

export interface AuditEntry {
  actorId: Types.ObjectId | string;
  action: AuditAction;
  entity: string;
  entityId: Types.ObjectId | string;
  before?: unknown;
  after?: unknown;
}

/** Pass `session` to write inside a transaction so the entry commits or aborts with the change. */
export async function audit(entry: AuditEntry, opts: { session?: ClientSession } = {}) {
  const [doc] = await AuditLog.create([entry], opts.session ? { session: opts.session } : {});
  return doc!;
}
