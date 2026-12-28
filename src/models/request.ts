import { Schema, model } from 'mongoose';
import { REQUEST_STATUSES, REQUEST_TYPES } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

const snapSchema = new Schema(
  {
    shiftCode: String,
    shiftTypeId: { type: Schema.Types.ObjectId, default: null },
    segments: [new Schema({ start: String, end: String }, { _id: false })],
    note: { type: String, default: null },
  },
  { _id: false },
);

const changeSchema = new Schema(
  {
    trainerId: { type: Schema.Types.ObjectId, required: true },
    date: { type: String, required: true },
    before: { type: snapSchema, default: null },
    after: { type: snapSchema, default: null },
  },
  { _id: false },
);

const requestSchema = new Schema(
  {
    trainerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: REQUEST_TYPES, required: true },
    date: { type: String, required: true }, // IST calendar day
    swapWithId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reason: { type: String, required: true, maxlength: 280 },
    status: { type: String, enum: REQUEST_STATUSES, default: 'pending', required: true },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    decidedAt: { type: Date, default: null },
    decisionNote: { type: String, maxlength: 140, default: null },
    // Snapshot of what approval changed in the roster.
    appliedChanges: { type: [changeSchema], default: [] },
  },
  { collection: 'requests', timestamps: true },
);
requestSchema.index({ status: 1, createdAt: 1 });
requestSchema.index({ trainerId: 1, createdAt: -1 });
// One pending request per trainer per date.
requestSchema.index(
  { trainerId: 1, date: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' } },
);

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
requestSchema.plugin(gymScoped);

export const Request = model('Request', requestSchema);
