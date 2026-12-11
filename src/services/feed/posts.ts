import type { FeedPage } from '../../contract';
import { PAGE_SIZE } from '../../domain/feed/constants';
import { cursorFilter, decodeCursor, encodeCursor } from '../../domain/feed/cursor';
import { normalizeTag } from '../../domain/feed/tags';
import { HttpError } from '../../lib/http-error';
import { Channel } from '../../models/channel';
import { Post } from '../../models/post';
import { postDtos } from './dto';
import { reportedIds } from './reported';
import { hiddenAuthorsFor } from './visibility';

export interface FeedParams {
  cursor?: string;
  channel?: string;
  tag?: string;
  limit?: number;
}

export async function loadFeedPage(
  meId: string,
  p: FeedParams,
  mediaBase: string,
): Promise<FeedPage> {
  const limit = p.limit ?? PAGE_SIZE;
  const filter: Record<string, unknown> = { status: 'published' };
  if (p.cursor !== undefined) {
    const c = decodeCursor(p.cursor);
    if (!c) throw new HttpError(400, 'Invalid cursor', 'invalid_cursor');
    Object.assign(filter, cursorFilter(c));
  }
  if (p.channel !== undefined) {
    const ch = await Channel.findOne({ slug: p.channel, active: true }, { _id: 1 }).lean();
    if (!ch) throw new HttpError(400, 'Unknown channel', 'unknown_channel');
    filter.channelId = ch._id;
  }
  if (p.tag !== undefined) {
    const tag = normalizeTag(p.tag);
    if (!tag) throw new HttpError(400, 'Invalid tag', 'validation_error');
    filter.tags = tag;
  }
  const [hidden, reported] = await Promise.all([hiddenAuthorsFor(meId), reportedIds(meId, 'post')]);
  filter.authorId = { $nin: [...hidden] };
  filter._id = { $nin: [...reported] };

  const rows = await Post.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit + 1)
    .lean();
  const more = rows.length > limit;
  const page = more ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];
  return {
    posts: await postDtos(page, meId, mediaBase),
    nextCursor:
      more && last ? encodeCursor({ createdAt: last.createdAt, id: String(last._id) }) : null,
  };
}

/** Published post visible to this member, or null. Missing, removed, hidden-author and reported-by-me all look the same. */
export async function loadVisiblePost(meId: string, id: string) {
  if (!/^[0-9a-f]{24}$/i.test(id)) return null;
  const post = await Post.findOne({ _id: id, status: 'published' }).lean();
  if (!post) return null;
  const [hidden, reported] = await Promise.all([hiddenAuthorsFor(meId), reportedIds(meId, 'post')]);
  if (hidden.has(String(post.authorId)) || reported.has(String(post._id))) return null;
  return post;
}
