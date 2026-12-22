import { Schema, model } from 'mongoose';

/** One body measurement per member per IST day (a second entry for the day replaces it). Kept until deleted. */
const bodyMeasurementSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    /** IST calendar day, YYYY-MM-DD. */
    date: { type: String, required: true },
    weightKg: { type: Number, required: true, min: 20, max: 300 },
    bodyFatPct: { type: Number, default: null, min: 3, max: 70 },
    waistCm: { type: Number, default: null, min: 40, max: 200 },
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    /** `staff` entries were made at the desk by the owner or an admin; the member cannot delete them. */
    recordedByRole: { type: String, enum: ['member', 'staff'], required: true },
  },
  { collection: 'body_measurements', timestamps: true, versionKey: false },
);
bodyMeasurementSchema.index({ memberId: 1, date: 1 }, { unique: true });
bodyMeasurementSchema.index({ memberId: 1, date: -1 });

export const BodyMeasurement = model('BodyMeasurement', bodyMeasurementSchema);
