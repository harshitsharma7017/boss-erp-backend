import { Schema, model, type InferSchemaType } from 'mongoose';

/** A member's front-desk check-in: at most one live row per member and IST day. Never deleted; staff void it. */
const checkInSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    /** IST calendar date YYYY-MM-DD. */
    date: { type: String, required: true },
    at: { type: Date, required: true },
    voidedAt: { type: Date, default: null },
    voidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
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

export const CheckIn = model('CheckIn', checkInSchema);
export type CheckInDoc = InferSchemaType<typeof checkInSchema> & { id: string };
