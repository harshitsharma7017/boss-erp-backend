import { Schema, model } from 'mongoose';

const buddySkipSchema = new Schema(
  {
    skipperId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    skippedId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    source: { type: String, enum: ['skip', 'decline'], default: 'skip', required: true },
    until: { type: Date, required: true },
    createdAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'buddySkips', versionKey: false },
);
buddySkipSchema.index({ skipperId: 1, skippedId: 1 }, { unique: true });
// TTL cleanup can lag by up to 60 s, so reads also filter until > now.
buddySkipSchema.index({ until: 1 }, { expireAfterSeconds: 0 });

export const BuddySkip = model('BuddySkip', buddySkipSchema);
