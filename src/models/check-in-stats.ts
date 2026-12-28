import { Schema, model } from 'mongoose';
import { gymScoped } from './plugins/gym-scoped';

/** Cache of computeStreakStats over a member's live check-in dates; rebuilt in full on every write. */
const checkInStatsSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true }, // unique per gym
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

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
checkInStatsSchema.plugin(gymScoped);
checkInStatsSchema.index({ gymId: 1, memberId: 1 }, { unique: true });

export const CheckInStats = model('CheckInStats', checkInStatsSchema);
