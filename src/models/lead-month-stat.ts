import { Schema, model, type InferSchemaType } from 'mongoose';
import { INQUIRY_SOURCES } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

/**
 * Anonymous lead counters: no name, phone or inquiry id, so they outlive the inquiries (lost ones
 * are deleted 180 days after they are lost; the owner may delete any). `month` is the IST month the
 * inquiry was CREATED in; `enrolled` is attributed to that same month. `campaignKey` is '' when there
 * is none (every source but Meta ads). Written inside the inquiry transactions (create, import,
 * enrol, link, and a source or campaign edit); `npm run job:lead-stats` rebuilds it.
 */
const leadMonthStatSchema = new Schema(
  {
    month: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    source: { type: String, enum: INQUIRY_SOURCES, required: true },
    campaignKey: { type: String, default: '' },
    // The campaign as first written (display only).
    campaign: { type: String, default: null },
    created: { type: Number, default: 0, min: 0 },
    enrolled: { type: Number, default: 0, min: 0 },
  },
  { collection: 'lead_month_stats', versionKey: false },
);
leadMonthStatSchema.index({ gymId: 1, month: 1, source: 1, campaignKey: 1 }, { unique: true });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
leadMonthStatSchema.plugin(gymScoped);

export const LeadMonthStat = model('LeadMonthStat', leadMonthStatSchema);
export type LeadMonthStatRow = InferSchemaType<typeof leadMonthStatSchema>;
