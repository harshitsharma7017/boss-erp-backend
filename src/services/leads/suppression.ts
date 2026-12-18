import type { ClientSession } from 'mongoose';
import { suppressionDigest } from '../../lib/lead-suppression';
import { LeadSuppression } from '../../models/lead-suppression';

/** The digests that stop a lead from being imported again: its mobile and/or its Meta lead id. */
export function suppressionDigests(
  key: Buffer,
  what: { phone?: string | null; externalLeadId?: string | null },
): string[] {
  const out: string[] = [];
  if (what.phone) out.push(suppressionDigest(key, 'phone', what.phone));
  if (what.externalLeadId) out.push(suppressionDigest(key, 'lead', what.externalLeadId));
  return out;
}

/** Adds digests to the list, in the caller's transaction (idempotent: an existing one is kept). */
export async function suppress(digests: string[], now: Date, session: ClientSession) {
  if (!digests.length) return;
  try {
    await LeadSuppression.bulkWrite(
      digests.map((d) => ({
        updateOne: { filter: { _id: d }, update: { $setOnInsert: { at: now } }, upsert: true },
      })),
      { session },
    );
  } catch (e) {
    // A duplicate-key error names the digest, and a 500 is logged whole (its cause too): never let it out.
    if ((e as { code?: number }).code === 11000) {
      // eslint-disable-next-line preserve-caught-error -- the cause would log the digest
      throw new Error('lead suppression write failed');
    }
    throw e;
  }
}

/** Which of `digests` are on the list. */
export async function suppressedOf(digests: string[]): Promise<Set<string>> {
  if (!digests.length) return new Set();
  const rows = await LeadSuppression.find({ _id: { $in: digests } }, { _id: 1 }).lean();
  return new Set(rows.map((r) => r._id));
}
