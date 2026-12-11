import type { SavedPage } from '../../contract';
import { cursorFilter, decodeCursor, encodeCursor } from '../../domain/feed/cursor';
import { HttpError } from '../../lib/http-error';
import { Post } from '../../models/post';
import { SavedPost } from '../../models/saved-post';
import { postDtos } from './dto';
import { reportedIds } from './reported';
import { hiddenAuthorsFor } from './visibility';

/** Saved posts, newest save first. Removed posts and hidden authors are left out (and never reveal why). */
export async function loadSavedPage(
  meId: string,
  cursor: string | undefined,
  limit: number,
  mediaBase: string,
): Promise<SavedPage> {
  let c = cursor === undefined ? null : decodeCursor(cursor);
  if (cursor !== undefined && !c) throw new HttpError(400, 'Invalid cursor', 'invalid_cursor');
  const [hidden, reported] = await Promise.all([hiddenAuthorsFor(meId), reportedIds(meId, 'post')]);
  const out: SavedPage['posts'] = [];
  let next: string | null = null;

  for (let round = 0; round < 5 && out.length < limit; round++) {
    const rows = await SavedPost.find({ userId: meId, ...(c ? cursorFilter(c) : {}) })
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .lean();
    const more = rows.length > limit;
    const batch = more ? rows.slice(0, limit) : rows;
    const posts = await Post.find({
      _id: { $in: batch.map((r) => r.postId).filter((id) => !reported.has(String(id))) },
      status: 'published',
      authorId: { $nin: [...hidden] },
    }).lean();
    const dtos = new Map((await postDtos(posts, meId, mediaBase)).map((p) => [p.id, p]));
    for (const r of batch) {
      const dto = dtos.get(String(r.postId));
      if (dto && out.length < limit) out.push({ ...dto, savedAt: r.createdAt.toISOString() });
    }
    const last = batch[batch.length - 1];
    c = last ? { createdAt: last.createdAt, id: String(last._id) } : c;
    next = more && last ? encodeCursor(c!) : null;
    if (!more) break;
  }
  return { posts: out, nextCursor: next };
}
