import { Schema, model, type InferSchemaType } from 'mongoose';
import { REPORT_CONTEXTS, REPORT_REASONS, REPORT_STATUSES } from '../contract';

/** Shares the `reports` collection with the seeded post reports (Sprint 6 feed). */
const reportSchema = new Schema(
  {
    reporterId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    targetType: { type: String, enum: ['member', 'post'], required: true },
    targetId: { type: Schema.Types.ObjectId, required: true },
    reason: { type: String, enum: REPORT_REASONS, required: true },
    note: { type: String, default: null },
    context: { type: String, enum: REPORT_CONTEXTS, default: null },
    status: { type: String, enum: REPORT_STATUSES, default: 'open', required: true },
    action: { type: String, enum: ['none', 'buddy_restricted'], default: null },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    reviewNote: { type: String, default: null },
    createdAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'reports', versionKey: false },
);
reportSchema.index(
  { reporterId: 1, targetType: 1, targetId: 1 },
  { unique: true, partialFilterExpression: { status: 'open' } },
);
reportSchema.index({ reporterId: 1, createdAt: -1 });
reportSchema.index({ status: 1, createdAt: 1 });

export const Report = model('Report', reportSchema);

/** The fields of a report plus its string id; what loaded documents are read as. */
export type ReportDoc = InferSchemaType<typeof reportSchema> & { id: string };
