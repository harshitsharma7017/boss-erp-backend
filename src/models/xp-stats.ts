import { Schema, model } from 'mongoose';
import { gymScoped } from './plugins/gym-scoped';

/** A member's XP total and level (a cache of the ledger), and the last level they were told about. */
const xpStatsSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true }, // unique per gym
    total: { type: Number, required: true, default: 0 },
    level: { type: Number, required: true, default: 1 },
    /** Claimed (compare and set) before a level-up notification is made; never lowered. */
    notifiedLevel: { type: Number, required: true, default: 1 },
    updatedAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'xp_stats', versionKey: false },
);
xpStatsSchema.index({ total: -1 }); // the all-time board

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
xpStatsSchema.plugin(gymScoped);
xpStatsSchema.index({ gymId: 1, memberId: 1 }, { unique: true });

export const XpStats = model('XpStats', xpStatsSchema);
