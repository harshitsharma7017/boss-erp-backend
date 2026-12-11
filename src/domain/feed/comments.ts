import type { BlockPair } from './visibility';

export interface ParentComment {
  id: string;
  postId: string;
  parentId: string | null;
  status: string;
}

export type ParentResult =
  { ok: true; rootId: string | null } | { ok: false; code: 'invalid_parent' | 'comment_not_found' };

/** One level of replies only (FR-C5): the parent must be a published top-level comment on this post. */
export function resolveParent(parent: ParentComment | null, postId: string): ParentResult {
  if (!parent || parent.status !== 'published') return { ok: false, code: 'comment_not_found' };
  if (parent.postId !== postId || parent.parentId !== null) {
    return { ok: false, code: 'invalid_parent' };
  }
  return { ok: true, rootId: parent.id };
}

export interface ThreadRow {
  id: string;
  authorId: string;
  parentId: string | null;
}

/**
 * Drops comments by hidden authors and comments the viewer reported. A whole thread goes when its
 * root's author is hidden or the root was reported, so replies never show alone.
 */
export function visibleThread<T extends ThreadRow>(
  rows: readonly T[],
  hiddenAuthors: ReadonlySet<string>,
  reportedIds: ReadonlySet<string>,
): T[] {
  const gone = (r: ThreadRow) => hiddenAuthors.has(r.authorId) || reportedIds.has(r.id);
  const goneRoots = new Set(rows.filter((r) => r.parentId === null && gone(r)).map((r) => r.id));
  return rows.filter((r) => !gone(r) && !(r.parentId !== null && goneRoots.has(r.parentId)));
}

export function canDeleteComment(input: {
  meId: string;
  commentAuthorId: string;
  postAuthorId: string;
}): 'own' | 'on_own_post' | false {
  if (input.meId === input.commentAuthorId) return 'own';
  if (input.meId === input.postAuthorId) return 'on_own_post';
  return false;
}

export interface Recipient {
  userId: string;
  kind: 'comment' | 'reply';
}

const STAFF = new Set(['owner', 'admin']);

/**
 * Who is told about a new comment: the post author, and the parent comment's author for a reply.
 * Never the commenter, staff, inactive users or a pair blocked in either direction.
 */
export function commentRecipients(input: {
  commenterId: string;
  post: { authorId: string; authorRole: string };
  parent: { authorId: string; authorRole: string } | null;
  blockedPairs: readonly BlockPair[];
  inactiveIds: Iterable<string>;
}): Recipient[] {
  const inactive = new Set(input.inactiveIds);
  const blocked = new Set<string>();
  for (const b of input.blockedPairs) {
    if (b.blockerId === input.commenterId) blocked.add(b.blockedId);
    else if (b.blockedId === input.commenterId) blocked.add(b.blockerId);
  }
  const out = new Map<string, Recipient>();
  const add = (userId: string, role: string, kind: Recipient['kind']) => {
    if (userId === input.commenterId || STAFF.has(role)) return;
    if (inactive.has(userId) || blocked.has(userId) || out.has(userId)) return;
    out.set(userId, { userId, kind });
  };
  const { post, parent } = input;
  add(
    post.authorId,
    post.authorRole,
    parent && parent.authorId === post.authorId ? 'reply' : 'comment',
  );
  if (parent) add(parent.authorId, parent.authorRole, 'reply');
  return [...out.values()];
}
