import { Schema, model } from 'mongoose';

/** Cache of computeStreakStats over a member's live check-in dates; rebuilt in full on every write. */
const checkInStatsSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    total: { type: Number, required: true },
    runDays: { type: Number, required: true },
    runStartDate: { type: String, default: null },
    runLastDate: { type: String, default: null },
    bestDays: { type: Number, required: true },
    bestEndDate: { type: String, default: null },
    updatedAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'check_in_stats', versionKey: false },
);

export const CheckInStats = model('CheckInStats', checkInStatsSchema);
