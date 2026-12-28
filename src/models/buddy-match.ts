import { Schema, model } from 'mongoose';
import { gymScoped } from './plugins/gym-scoped';

const buddyMatchSchema = new Schema(
  {
    aId: { type: Schema.Types.ObjectId, ref: 'User', required: true }, // sorted: aId < bId
    bId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    pairKey: { type: String, required: true },
    inviteId: { type: Schema.Types.ObjectId, ref: 'BuddyInvite', required: true },
    status: { type: String, enum: ['active', 'ended'], default: 'active', required: true },
    endedReason: {
      type: String,
      enum: ['blocked', 'opt_out', 'restricted', 'ineligible'],
      default: null,
    },
    endedAt: { type: Date, default: null },
    // Who has already seen the "It's a match" screen.
    celebratedBy: { type: [Schema.Types.ObjectId], default: [] },
  },
  { collection: 'buddyMatches', timestamps: true, versionKey: false },
);
buddyMatchSchema.index(
  { pairKey: 1 },
  { unique: true, partialFilterExpression: { status: 'active' } },
);
buddyMatchSchema.index({ aId: 1, status: 1 });
buddyMatchSchema.index({ bId: 1, status: 1 });

// Gym-wise (docs/multi-gym-plan.md): filtered to the request's gym, gymId filled on create.
buddyMatchSchema.plugin(gymScoped);

export const BuddyMatch = model('BuddyMatch', buddyMatchSchema);
