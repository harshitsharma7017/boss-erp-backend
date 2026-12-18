import { Schema, model } from 'mongoose';

/**
 * Leads the Meta CSV import must never create again: one row per keyed digest
 * (`suppressionDigest` in `lib/lead-suppression.ts`) of an erased inquiry's mobile or Meta lead id,
 * or a lost Meta lead's lead id. No name, mobile, email, lead id or inquiry id is stored in clear,
 * and nothing says why a digest is here. No TTL for now (retention is an open question).
 */
const leadSuppressionSchema = new Schema(
  {
    _id: { type: String, required: true, match: /^[0-9a-f]{64}$/ },
    at: { type: Date, required: true },
  },
  { collection: 'lead_suppressions', versionKey: false },
);

export const LeadSuppression = model('LeadSuppression', leadSuppressionSchema);
