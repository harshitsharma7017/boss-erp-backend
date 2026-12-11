import { Schema, model } from 'mongoose';

/** Private seen state. Never read by anyone but the viewer; no counts or lists are exposed. */
const storyViewSchema = new Schema(
  {
    storyId: { type: Schema.Types.ObjectId, ref: 'Story', required: true },
    viewerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    seenAt: { type: Date, default: Date.now, required: true },
    /** Copied from the story so the view expires with it. */
    expiresAt: { type: Date, required: true },
  },
  { collection: 'storyViews', versionKey: false },
);
storyViewSchema.index({ storyId: 1, viewerId: 1 }, { unique: true });
storyViewSchema.index({ viewerId: 1, expiresAt: 1 });
storyViewSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const StoryView = model('StoryView', storyViewSchema);
