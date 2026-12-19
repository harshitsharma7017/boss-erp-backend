import { Schema, model } from 'mongoose';

/** A member's XP total and level (a cache of the ledger), and the last level they were told about. */
const xpStatsSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    total: { type: Number, required: true, default: 0 },
    level: { type: Number, required: true, default: 1 },
    /** Claimed (compare and set) before a level-up notification is made; never lowered. */
    notifiedLevel: { type: Number, required: true, default: 1 },
    updatedAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'xp_stats', versionKey: false },
);
xpStatsSchema.index({ total: -1 }); // the all-time board

export const XpStats = model('XpStats', xpStatsSchema);
