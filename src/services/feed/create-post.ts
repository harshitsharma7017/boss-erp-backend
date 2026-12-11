import mongoose from 'mongoose';
import type { CreatePost } from '../../contract';
import { POSTS_PER_HOUR } from '../../domain/feed/constants';
import { extractTags } from '../../domain/feed/tags';
import { HttpError } from '../../lib/http-error';
import { Channel } from '../../models/channel';
import { Media } from '../../models/media';
import { Post } from '../../models/post';
import { claimMedia, embedMedia } from './attach';

const HOUR_MS = 3_600_000;

/** Creates the post once per clientId. Returns the row and whether it was newly created. */
export async function createPost(
  me: { id: string; role: 'member' },
  input: CreatePost,
  now: Date,
): Promise<{ post: InstanceType<typeof Post>; created: boolean }> {
  const replay = await Post.findOne({ authorId: me.id, clientId: input.clientId });
  if (replay) return { post: replay, created: false };

  const channel = await Channel.findOne({ slug: input.channel, active: true }, { _id: 1 }).lean();
  if (!channel) throw new HttpError(400, 'Unknown channel', 'unknown_channel');
  const recent = await Post.countDocuments({
    authorId: me.id,
    createdAt: { $gt: new Date(now.getTime() - HOUR_MS) },
  });
  if (recent >= POSTS_PER_HOUR) {
    throw new HttpError(429, 'Too many posts, try again later', 'rate_limited');
  }

  const session = await mongoose.startSession();
  try {
    let post: InstanceType<typeof Post> | null = null;
    await session.withTransaction(async () => {
      const media = await claimMedia(input.mediaId, me.id, 'post', session);
      const [doc] = await Post.create(
        [
          {
            authorId: me.id,
            authorRole: me.role,
            caption: input.caption,
            channelId: channel._id,
            tags: extractTags(input.caption),
            media: [embedMedia(media)],
            clientId: input.clientId,
            createdAt: now,
            updatedAt: now,
          },
        ],
        { session },
      );
      await Media.updateOne(
        { _id: media._id },
        { attachedTo: { type: 'post', id: doc!._id } },
        { session },
      );
      post = doc!;
    });
    return { post: post!, created: true };
  } catch (e) {
    // Two taps with one clientId: the loser sees the winner's post.
    const winner = await Post.findOne({ authorId: me.id, clientId: input.clientId });
    if (winner) return { post: winner, created: false };
    throw e;
  } finally {
    await session.endSession();
  }
}
