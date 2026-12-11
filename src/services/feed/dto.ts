import type { Media, Post, PublicUser, Story, StoryGroup } from '../../contract';
import type { Types } from 'mongoose';
import { Channel } from '../../models/channel';
import { PostLike } from '../../models/post-like';
import { SavedPost } from '../../models/saved-post';
import { User } from '../../models/user';

type Variant = { key: string; width: number; height: number };
interface MediaLike {
  width: number;
  height: number;
  blurhash: string;
  variants: { full: Variant; medium: Variant; thumb: Variant };
}

/** Only URLs leave the API: the storage key and the stored byte sizes never do. */
export function mediaDto(id: string, m: MediaLike, base: string): Media {
  const v = (x: Variant) => ({ url: `${base}/${x.key}`, width: x.width, height: x.height });
  return {
    id,
    width: m.width,
    height: m.height,
    blurhash: m.blurhash,
    variants: {
      full: v(m.variants.full),
      medium: v(m.variants.medium),
      thumb: v(m.variants.thumb),
    },
  };
}

/** Embedded post or story media (Mongoose nests it as optional paths). */
export function embeddedMediaDto(m: unknown, base: string): Media {
  const e = m as MediaLike & { mediaId: Types.ObjectId };
  return mediaDto(String(e.mediaId), e, base);
}

/** The only place a person is turned into JSON for the feed: id, firstName, role. Never phone or email. */
export async function loadAuthors(
  ids: Iterable<Types.ObjectId | string>,
): Promise<Map<string, PublicUser>> {
  const unique = [...new Set([...ids].map(String))];
  const users = await User.find({ _id: { $in: unique } }, { firstName: 1, role: 1 }).lean();
  return new Map(
    users.map((u) => [String(u._id), { id: String(u._id), firstName: u.firstName, role: u.role }]),
  );
}

export async function loadChannels() {
  const channels = await Channel.find({}).sort({ order: 1 }).lean();
  return {
    list: channels
      .filter((c) => c.active)
      .map((c) => ({ id: String(c._id), slug: c.slug, name: c.name })),
    byId: new Map(
      channels.map((c) => [String(c._id), { id: String(c._id), slug: c.slug, name: c.name }]),
    ),
  };
}

interface PostRow {
  _id: Types.ObjectId;
  authorId: Types.ObjectId;
  caption?: string | null;
  channelId: Types.ObjectId;
  tags?: string[] | null;
  media?: unknown[] | null;
  likeCount: number;
  commentCount: number;
  createdAt: Date;
}

/** Turns post rows into DTOs with one lookup per collection per page. Posts whose author or channel is gone are dropped. */
export async function postDtos(rows: PostRow[], meId: string, mediaBase: string): Promise<Post[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r._id);
  const [authors, channels, likes, saves] = await Promise.all([
    loadAuthors(rows.map((r) => r.authorId)),
    loadChannels(),
    PostLike.find({ userId: meId, postId: { $in: ids } }, { postId: 1 }).lean(),
    SavedPost.find({ userId: meId, postId: { $in: ids } }, { postId: 1 }).lean(),
  ]);
  const liked = new Set(likes.map((l) => String(l.postId)));
  const saved = new Set(saves.map((s) => String(s.postId)));
  return rows.flatMap((r) => {
    const author = authors.get(String(r.authorId));
    const channel = channels.byId.get(String(r.channelId));
    if (!author || !channel) return [];
    return [
      {
        id: String(r._id),
        author,
        mine: String(r.authorId) === meId,
        caption: r.caption ?? '',
        channel,
        tags: r.tags ?? [],
        media: (r.media ?? []).map((m) => embeddedMediaDto(m, mediaBase)),
        likeCount: r.likeCount,
        commentCount: r.commentCount,
        likedByMe: liked.has(String(r._id)),
        savedByMe: saved.has(String(r._id)),
        createdAt: r.createdAt.toISOString(),
      },
    ];
  });
}

interface StoryRow {
  _id: Types.ObjectId;
  authorId: Types.ObjectId | string;
  media: unknown;
  caption?: string | null;
  isChallenge: boolean;
  createdAt: Date;
  expiresAt: Date;
}

export function storyDto(s: StoryRow, meId: string, mediaBase: string, seen = false): Story {
  return {
    id: String(s._id),
    media: embeddedMediaDto(s.media, mediaBase),
    caption: s.caption ?? '',
    createdAt: s.createdAt.toISOString(),
    expiresAt: s.expiresAt.toISOString(),
    isChallenge: s.isChallenge,
    mine: String(s.authorId) === meId,
    seen,
  };
}

export type { StoryGroup };
