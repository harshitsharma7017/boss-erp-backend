import { Schema, model } from 'mongoose';
import { BADGE_IDS } from '../contract';

/**
 * A badge a member has earned. Permanent: a later void or delete never removes it. The unique key
 * is the claim, so the hooks and the sweep can race and the member is still notified once.
 * The XP ledger reads this collection by name (memberId, badgeId, awardedAt): keep those fields.
 */
const badgeAwardSchema = new Schema(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    badgeId: { type: String, enum: BADGE_IDS, required: true },
    awardedAt: { type: Date, required: true },
    rulesVersion: { type: Number, required: true },
  },
  { collection: 'badge_awards', versionKey: false },
);
badgeAwardSchema.index({ memberId: 1, badgeId: 1 }, { unique: true });

export const BadgeAward = model('BadgeAward', badgeAwardSchema);
