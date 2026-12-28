import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { NAME_MAX_MODE } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

/** A membership mode (Gym, Pilates, ...). The defaults drive the add-member auto-fill. */
const modeSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: NAME_MAX_MODE },
    nameKey: { type: String, required: true },
    active: { type: Boolean, default: true, required: true },
    sortOrder: { type: Number, default: 0, required: true },
    defaultPlanId: { type: Schema.Types.ObjectId, ref: 'Plan', default: null },
    defaultBatchId: { type: Schema.Types.ObjectId, ref: 'Batch', default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientId: { type: String, required: true },
  },
  { collection: 'modes', versionKey: false, timestamps: true },
);
modeSchema.index({ gymId: 1, nameKey: 1 }, { unique: true });
modeSchema.index({ createdBy: 1, clientId: 1 }, { unique: true }); // idempotent create

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
modeSchema.plugin(gymScoped);

export const Mode = model('Mode', modeSchema);
export type ModeRow = InferSchemaType<typeof modeSchema> & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};
