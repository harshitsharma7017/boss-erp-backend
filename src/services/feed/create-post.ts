import mongoose from 'mongoose';
import { POST_CAPTION_MAX, type CreatePost } from '../../contract';
import { validateCaption } from '../../domain/feed/caption';
import { POSTS_PER_HOUR } from '../../domain/feed/constants';
import { extractTags } from '../../domain/feed/tags';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { Channel } from '../../models/channel';
import { Media } from '../../models/media';
import { Post } from '../../models/post';
import { claimMedia, embedMedia } from './attach';

const HOUR_MS = 3_600_000;

/** Creates the post once per clientId. Returns the row and whether it was newly created. */
export async function createPost(
  me: { id: string; role: 'member' | 'owner' | 'admin' },
  input: CreatePost,
  now: Date,
  opts: { limitPerHour?: number; auditAction?: 'post.create_staff' } = {},
): Promise<{ post: InstanceType<typeof Post>; created: boolean }> {
  const replay = await Post.findOne({ authorId: me.id, clientId: input.clientId });
  if (replay) return { post: replay, created: false };

  const channel = await Channel.findOne({ slug: input.channel, active: true }, { _id: 1 }).lean();
  if (!channel) throw new HttpError(400, 'Unknown channel', 'unknown_channel');
  const recent = await Post.countDocuments({
    authorId: me.id,
    createdAt: { $gt: new Date(now.getTime() - HOUR_MS) },
  });
  if (recent >= (opts.limitPerHour ?? POSTS_PER_HOUR)) {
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
      if (opts.auditAction) {
        await audit(
          { actorId: me.id, action: opts.auditAction, entity: 'post', entityId: doc!.id },
          { session },
        );
      }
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

/** Validates a post caption, with its own error codes before the generic schema check. */
export function checkedCaption(raw: unknown): string {
  const caption = validateCaption(typeof raw === 'string' ? raw : '', POST_CAPTION_MAX);
  if (!caption.ok) {
    throw new HttpError(
      400,
      caption.code === 'caption_too_long'
        ? 'Caption is too long'
        : 'Captions cannot contain contact details',
      caption.code,
    );
  }
  return caption.text;
}
