import { Schema, model } from 'mongoose';

const savedPostSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    postId: { type: Schema.Types.ObjectId, ref: 'Post', required: true },
    createdAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'savedPosts', versionKey: false },
);
savedPostSchema.index({ userId: 1, postId: 1 }, { unique: true });
savedPostSchema.index({ userId: 1, createdAt: -1, _id: -1 });

export const SavedPost = model('SavedPost', savedPostSchema);
