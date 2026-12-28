import { Schema, model, type InferSchemaType } from 'mongoose';
import { KPI_KEYS } from '../contract';
import { gymScoped } from './plugins/gym-scoped';

/**
 * The owner's target for one KPI in one month. Clearing a target deletes the row. The value's bounds
 * depend on the KPI (`KPI_TARGET_BOUNDS`); the service checks them, the model only needs a number.
 */
const kpiTargetSchema = new Schema(
  {
    month: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    kpi: { type: String, enum: KPI_KEYS, required: true },
    value: { type: Number, required: true, min: 0 },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { collection: 'kpi_targets', versionKey: false, timestamps: true },
);
kpiTargetSchema.index({ gymId: 1, month: 1, kpi: 1 }, { unique: true });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
kpiTargetSchema.plugin(gymScoped);

export const KpiTarget = model('KpiTarget', kpiTargetSchema);
export type KpiTargetRow = InferSchemaType<typeof kpiTargetSchema>;
