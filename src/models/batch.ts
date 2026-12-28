import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { BATCH_CAPACITY_MAX, NAME_MAX_CATALOG } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

/** A time slot in a mode with a trainer and a capacity. */
const batchSchema = new Schema(
  {
    modeId: { type: Schema.Types.ObjectId, ref: 'Mode', required: true },
    name: { type: String, required: true, trim: true, maxlength: NAME_MAX_CATALOG },
    /** 1 = Monday .. 7 = Sunday. */
    days: { type: [Number], required: true },
    startTime: { type: String, required: true, match: /^([01]\d|2[0-3]):(00|30)$/ },
    endTime: { type: String, required: true, match: /^([01]\d|2[0-3]):(00|30)$/ },
    trainerId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    capacity: { type: Number, required: true, min: 1, max: BATCH_CAPACITY_MAX },
    active: { type: Boolean, default: true, required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientId: { type: String, required: true },
  },
  { collection: 'batches', versionKey: false, timestamps: true },
);
batchSchema.index({ modeId: 1, active: 1 });
batchSchema.index({ trainerId: 1 });
batchSchema.index({ createdBy: 1, clientId: 1 }, { unique: true });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
batchSchema.plugin(gymScoped);

export const Batch = model('Batch', batchSchema);
export type BatchRow = InferSchemaType<typeof batchSchema> & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};
