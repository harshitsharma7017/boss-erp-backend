import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import {
  INQUIRY_CAMPAIGN_MAX,
  INQUIRY_FOLLOW_UPS_MAX,
  INQUIRY_GENDERS,
  INQUIRY_GOALS,
  INQUIRY_LOST_NOTE_MAX,
  INQUIRY_LOST_REASONS,
  INQUIRY_NAME_MAX,
  INQUIRY_NOTES_MAX,
  INQUIRY_ORIGINS,
  INQUIRY_SOURCES,
  INQUIRY_STATUSES,
  INQUIRY_TIMES,
  INQUIRY_FOLLOW_UP_NOTE_MAX,
} from '../contract';
import { gymScoped } from './plugins/gym-scoped';

const followUpSchema = new Schema(
  {
    at: { type: Date, required: true },
    by: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    note: { type: String, required: true, maxlength: INQUIRY_FOLLOW_UP_NOTE_MAX },
    nextFollowUpOn: { type: Date, required: true },
  },
  { versionKey: false },
);

/**
 * A front-desk lead. Staff-only: phone, email and DOB never leave /admin/inquiries.
 * `open` is stored (true iff status is new or follow_up) so the partial unique index can filter on it;
 * always write status through `statusFields()`, because updateOne bypasses hooks.
 * `followUpOn` is a Date at UTC midnight of the IST calendar day, non-null iff open.
 */
const inquirySchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: INQUIRY_NAME_MAX },
    // Null once enrolled: the member record holds the contact details then.
    phone: { type: String, default: null },
    email: { type: String, default: null, trim: true, lowercase: true },
    gender: { type: String, enum: INQUIRY_GENDERS, default: null },
    dateOfBirth: { type: Date, default: null },
    source: { type: String, enum: INQUIRY_SOURCES, required: true },
    // Who created it. Staff rows (and every row before the website form existed) read as `staff`.
    origin: { type: String, enum: INQUIRY_ORIGINS, default: 'staff', required: true },
    // The website form's consent: version and time only (no IP). Null for every other origin.
    consent: {
      type: new Schema(
        { version: { type: String, required: true }, at: { type: Date, required: true } },
        { _id: false },
      ),
      default: null,
    },
    // Meta ads only: the campaign as written, and its normalised key (matches the expenses' campaign).
    campaign: { type: String, default: null, maxlength: INQUIRY_CAMPAIGN_MAX },
    campaignKey: { type: String, default: null, maxlength: INQUIRY_CAMPAIGN_MAX },
    // The Meta lead id from an imported CSV. Kept after enrolment, so a re-upload never duplicates it.
    externalLeadId: { type: String, default: null, maxlength: 64 },
    goal: { type: String, enum: INQUIRY_GOALS, default: null },
    preferredTime: { type: String, enum: INQUIRY_TIMES, default: null },
    notes: { type: String, default: '', maxlength: INQUIRY_NOTES_MAX },
    status: { type: String, enum: INQUIRY_STATUSES, default: 'new', required: true },
    open: { type: Boolean, default: true, required: true },
    followUpOn: { type: Date, default: null },
    followUps: {
      type: [followUpSchema],
      default: [],
      validate: (v: unknown[]) => v.length <= INQUIRY_FOLLOW_UPS_MAX,
    },
    lostReason: { type: String, enum: INQUIRY_LOST_REASONS, default: null },
    lostNote: { type: String, default: null, maxlength: INQUIRY_LOST_NOTE_MAX },
    closedAt: { type: Date, default: null },
    closedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientId: { type: String, required: true },
    // Lost inquiries: closedAt + 180 days. The TTL monitor deletes the row.
    purgeAt: { type: Date, default: null },
  },
  { collection: 'inquiries', versionKey: false, timestamps: true },
);
// Idempotent create (the events pattern).
inquirySchema.index({ createdBy: 1, clientId: 1 }, { unique: true });
// One open inquiry per mobile; closed ones never block.
inquirySchema.index(
  { gymId: 1, phone: 1 },
  { unique: true, partialFilterExpression: { open: true } },
);
// A Meta lead id is imported once, whatever became of the inquiry (partial: most rows have none).
inquirySchema.index(
  { externalLeadId: 1 },
  { unique: true, partialFilterExpression: { externalLeadId: { $type: 'string' } } },
);
inquirySchema.index({ source: 1, createdAt: 1 }); // lead stats rebuild and reports
inquirySchema.index({ open: 1, followUpOn: 1, _id: 1 }); // Due and the due count
inquirySchema.index({ open: 1, createdAt: -1, _id: -1 }); // Open
inquirySchema.index({ status: 1, closedAt: -1, _id: -1 }); // Enrolled and Lost
inquirySchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
inquirySchema.plugin(gymScoped);

export const Inquiry = model('Inquiry', inquirySchema);
/** A lean inquiry row. */
export type InquiryRow = InferSchemaType<typeof inquirySchema> & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};
