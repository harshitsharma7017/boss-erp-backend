import { Schema, model, type InferSchemaType } from 'mongoose';
import { gymScoped } from './plugins/gym-scoped';

export const CHECK_IN_SOURCES = ['desk', 'pass'] as const;

/** A member's front-desk check-in: at most one live row per member and IST day. Never deleted; staff void it. */
const checkInSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    /** IST calendar date YYYY-MM-DD. */
    date: { type: String, required: true },
    at: { type: Date, required: true },
    voidedAt: { type: Date, default: null },
    voidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // How it was recorded: the member scanned the desk code, or staff scanned the member's pass.
    source: { type: String, enum: CHECK_IN_SOURCES, default: 'desk', required: true },
    // The staff member who scanned a pass (null for a desk check-in).
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    createdAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'check_ins', versionKey: false },
);
// A void frees the day, so a fresh scan after a void is allowed.
checkInSchema.index(
  { memberId: 1, date: 1 },
  { unique: true, partialFilterExpression: { voidedAt: { $type: 'null' } } },
);
checkInSchema.index({ date: 1, at: -1 });
checkInSchema.index({ memberId: 1, date: -1 });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
checkInSchema.plugin(gymScoped);

export const CheckIn = model('CheckIn', checkInSchema);
export type CheckInDoc = InferSchemaType<typeof checkInSchema> & { id: string };
