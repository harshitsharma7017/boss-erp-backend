import { Schema, model, type InferSchemaType } from 'mongoose';
import {
  REPORT_ACTIONS,
  REPORT_CONTEXTS,
  REPORT_REASONS,
  REPORT_STATUSES,
  REPORT_TARGET_TYPES,
  ROLES,
} from '../contract';
import { embeddedMediaSchema } from './embedded-media';
import { gymScoped } from './plugins/gym-scoped';

/** What was reported, copied when the report is filed so it survives edits, deletes and story expiry. */
const snapshotSchema = new Schema(
  {
    authorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    authorRole: { type: String, enum: ROLES, required: true },
    postId: { type: Schema.Types.ObjectId, default: null },
    text: { type: String, default: '' },
    media: { type: embeddedMediaSchema, default: null },
    contentCreatedAt: { type: Date, required: true },
    expiresAt: { type: Date, default: null },
  },
  { _id: false },
);

/** Reports of members and of feed content (post, story, comment). */
const reportSchema = new Schema(
  {
    reporterId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    targetType: { type: String, enum: REPORT_TARGET_TYPES, required: true },
    targetId: { type: Schema.Types.ObjectId, required: true },
    reason: { type: String, enum: REPORT_REASONS, required: true },
    note: { type: String, default: null },
    context: { type: String, enum: REPORT_CONTEXTS, default: null },
    status: { type: String, enum: REPORT_STATUSES, default: 'open', required: true },
    action: { type: String, enum: REPORT_ACTIONS, default: null },
    actions: { type: [{ type: String, enum: REPORT_ACTIONS }], default: [] },
    snapshot: { type: snapshotSchema, default: null },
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
reportSchema.index({ targetType: 1, targetId: 1, status: 1 });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
reportSchema.plugin(gymScoped);

export const Report = model('Report', reportSchema);

/** The fields of a report plus its string id; what loaded documents are read as. */
export type ReportDoc = InferSchemaType<typeof reportSchema> & { id: string };
