import { Schema, model, type InferSchemaType, type Types } from 'mongoose';
import { MONEY_MAX_PAISE, STAFF_LABEL_MAX, STAFF_METRICS } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

/**
 * A monthly target for one staff member (admin or trainer). `label` and `manualProgress` are for
 * `custom` only; `labelKey` (lower case, '' for the other metrics) makes the unique key work for
 * several custom targets in one month. `collections` targets are paise.
 */
const staffTargetSchema = new Schema(
  {
    staffId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    month: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    metric: { type: String, enum: STAFF_METRICS, required: true },
    label: { type: String, default: null, maxlength: STAFF_LABEL_MAX },
    labelKey: { type: String, default: '', maxlength: STAFF_LABEL_MAX },
    target: { type: Number, required: true, min: 1, max: MONEY_MAX_PAISE },
    manualProgress: { type: Number, default: 0, min: 0, max: MONEY_MAX_PAISE },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { collection: 'staff_targets', versionKey: false, timestamps: true },
);
staffTargetSchema.index({ staffId: 1, month: 1, metric: 1, labelKey: 1 }, { unique: true });
staffTargetSchema.index({ month: 1 });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
staffTargetSchema.plugin(gymScoped);

export const StaffTarget = model('StaffTarget', staffTargetSchema);
export type StaffTargetRow = InferSchemaType<typeof staffTargetSchema> & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};
