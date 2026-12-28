import { Schema, model, type InferSchemaType } from 'mongoose';

/**
 * One gym (branch) of the business (docs/multi-gym-plan.md). Global: not gym-scoped itself.
 * Never deleted; an archived gym (`active: false`) is read-only and hidden from switchers.
 */
const gymSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    // 2 to 6 capital letters, unique; used in receipt numbers (BOSS/<code>/<FY>/<n>).
    code: { type: String, required: true, unique: true, trim: true, uppercase: true },
    city: { type: String, trim: true, default: '' },
    address: { type: String, trim: true, default: '' },
    active: { type: Boolean, default: true, required: true },
    // The location id signed into this gym's check-in codes (BOSS1, BOSS2, BOSS3 and member passes), so a
    // code from one gym never works at another. The first gym keeps SCAN_LOCATION_ID (printed wall
    // codes stay valid); a new gym gets its code in lower case.
    scanLocation: { type: String, trim: true },
  },
  { timestamps: true },
);

export type GymDoc = InferSchemaType<typeof gymSchema>;
export const Gym = model('Gym', gymSchema);
