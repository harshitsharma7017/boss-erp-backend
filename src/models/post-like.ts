import { Schema, model } from 'mongoose';

const postLikeSchema = new Schema(
  {
    postId: { type: Schema.Types.ObjectId, ref: 'Post', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    createdAt: { type: Date, default: Date.now, required: true },
  },
  { collection: 'postLikes', versionKey: false },
);
postLikeSchema.index({ postId: 1, userId: 1 }, { unique: true });
postLikeSchema.index({ userId: 1, createdAt: -1 });

export const PostLike = model('PostLike', postLikeSchema);
