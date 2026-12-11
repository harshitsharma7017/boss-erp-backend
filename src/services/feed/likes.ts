import mongoose from 'mongoose';
import { likeTransition } from '../../domain/feed/like';
import { Post } from '../../models/post';
import { PostLike } from '../../models/post-like';
import { SavedPost } from '../../models/saved-post';

/** Idempotent like/unlike. The counter moves only when a like row really changed, so parallel taps count once. */
export async function setLike(userId: string, postId: string, want: boolean, now: Date) {
  const session = await mongoose.startSession();
  try {
    let likeCount = 0;
    await session.withTransaction(async () => {
      const exists = Boolean(await PostLike.exists({ postId, userId }).session(session));
      const action = likeTransition(exists, want);
      let delta = 0;
      if (action === 'insert') {
        const r = await PostLike.updateOne(
          { postId, userId },
          { $setOnInsert: { createdAt: now } },
          { upsert: true, session },
        );
        delta = r.upsertedCount === 1 ? 1 : 0;
      } else if (action === 'delete') {
        const r = await PostLike.deleteOne({ postId, userId }, { session });
        delta = r.deletedCount === 1 ? -1 : 0;
      }
      const post = await Post.findOneAndUpdate(
        { _id: postId },
        delta === 0 ? {} : { $inc: { likeCount: delta } },
        { session, returnDocument: 'after', projection: { likeCount: 1 } },
      );
      likeCount = Math.max(0, post?.likeCount ?? 0);
    });
    return { liked: want, likeCount };
  } finally {
    await session.endSession();
  }
}

export async function setSaved(userId: string, postId: string, want: boolean, now: Date) {
  if (want) {
    await SavedPost.updateOne(
      { userId, postId },
      { $setOnInsert: { createdAt: now } },
      { upsert: true },
    ).catch((e: { code?: number }) => {
      if (e.code !== 11000) throw e; // a parallel save won
    });
  } else {
    await SavedPost.deleteOne({ userId, postId });
  }
  return { saved: want };
}
