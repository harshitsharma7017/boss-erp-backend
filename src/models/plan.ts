import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { MONEY_MAX_PAISE, NAME_MAX_CATALOG, PLAN_DURATION_MAX } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

/** A sellable plan: a mode, a whole number of months and a fee in paise. Archived, never deleted. */
const planSchema = new Schema(
  {
    modeId: { type: Schema.Types.ObjectId, ref: 'Mode', required: true },
    name: { type: String, required: true, trim: true, maxlength: NAME_MAX_CATALOG },
    nameKey: { type: String, required: true },
    durationMonths: { type: Number, required: true, min: 1, max: PLAN_DURATION_MAX },
    feePaise: { type: Number, required: true, min: 0, max: MONEY_MAX_PAISE },
    active: { type: Boolean, default: true, required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientId: { type: String, required: true },
  },
  { collection: 'plans', versionKey: false, timestamps: true },
);
planSchema.index({ modeId: 1, nameKey: 1 }, { unique: true });
planSchema.index({ active: 1, modeId: 1 });
planSchema.index({ createdBy: 1, clientId: 1 }, { unique: true });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
planSchema.plugin(gymScoped);

export const Plan = model('Plan', planSchema);
export type PlanRow = InferSchemaType<typeof planSchema> & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};
