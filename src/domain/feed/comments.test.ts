import { describe, expect, it } from 'vitest';
import { canDeleteComment, commentRecipients, resolveParent, visibleThread } from './comments';

describe('resolveParent', () => {
  const root = { id: 'c1', postId: 'p1', parentId: null, status: 'published' };
  it('accepts a published top-level comment on the same post', () => {
    expect(resolveParent(root, 'p1')).toEqual({ ok: true, rootId: 'c1' });
  });
  it('rejects a reply to a reply (one level only)', () => {
    expect(resolveParent({ ...root, id: 'c2', parentId: 'c1' }, 'p1')).toEqual({
      ok: false,
      code: 'invalid_parent',
    });
  });
  it('rejects a parent on another post', () => {
    expect(resolveParent(root, 'p2')).toEqual({ ok: false, code: 'invalid_parent' });
  });
  it('treats a missing or unpublished parent as not found', () => {
    expect(resolveParent(null, 'p1')).toEqual({ ok: false, code: 'comment_not_found' });
    for (const status of ['removed', 'hidden', 'deleted']) {
      expect(resolveParent({ ...root, status }, 'p1')).toEqual({
        ok: false,
        code: 'comment_not_found',
      });
    }
  });
});

describe('visibleThread', () => {
  const rows = [
    { id: 'a', authorId: 'u1', parentId: null },
    { id: 'a1', authorId: 'u2', parentId: 'a' },
    { id: 'b', authorId: 'u2', parentId: null },
    { id: 'b1', authorId: 'u3', parentId: 'b' },
    { id: 'b2', authorId: 'u1', parentId: 'b' },
  ];
  const ids = (r: { id: string }[]) => r.map((x) => x.id);
  it('keeps everything when nothing is hidden or reported', () => {
    expect(ids(visibleThread(rows, new Set(), new Set()))).toEqual(['a', 'a1', 'b', 'b1', 'b2']);
  });
  it('drops comments by hidden authors', () => {
    expect(ids(visibleThread(rows, new Set(['u3']), new Set()))).toEqual(['a', 'a1', 'b', 'b2']);
  });
  it('drops the whole thread when the root author is hidden', () => {
    expect(ids(visibleThread(rows, new Set(['u1']), new Set()))).toEqual(['b', 'b1']);
  });
  it('drops comments the viewer reported, and the thread under a reported root', () => {
    expect(ids(visibleThread(rows, new Set(), new Set(['a1'])))).toEqual(['a', 'b', 'b1', 'b2']);
    expect(ids(visibleThread(rows, new Set(), new Set(['b'])))).toEqual(['a', 'a1']);
  });
});

describe('canDeleteComment', () => {
  it('lets the author and the post author delete', () => {
    expect(canDeleteComment({ meId: 'a', commentAuthorId: 'a', postAuthorId: 'p' })).toBe('own');
    expect(canDeleteComment({ meId: 'p', commentAuthorId: 'a', postAuthorId: 'p' })).toBe(
      'on_own_post',
    );
    expect(canDeleteComment({ meId: 'x', commentAuthorId: 'a', postAuthorId: 'p' })).toBe(false);
  });
  it('is own when I wrote a comment on my own post', () => {
    expect(canDeleteComment({ meId: 'p', commentAuthorId: 'p', postAuthorId: 'p' })).toBe('own');
  });
});

describe('commentRecipients', () => {
  const base = {
    commenterId: 'c',
    post: { authorId: 'p', authorRole: 'member' },
    parent: null,
    blockedPairs: [],
    inactiveIds: [],
  };
  it('tells the post author about a comment', () => {
    expect(commentRecipients(base)).toEqual([{ userId: 'p', kind: 'comment' }]);
  });
  it('tells the parent author about a reply, and the post author about a comment', () => {
    const out = commentRecipients({ ...base, parent: { authorId: 'q', authorRole: 'member' } });
    expect(out).toEqual([
      { userId: 'p', kind: 'comment' },
      { userId: 'q', kind: 'reply' },
    ]);
  });
  it('sends one reply when the post author wrote the parent', () => {
    const out = commentRecipients({ ...base, parent: { authorId: 'p', authorRole: 'member' } });
    expect(out).toEqual([{ userId: 'p', kind: 'reply' }]);
  });
  it('never notifies the commenter', () => {
    expect(commentRecipients({ ...base, commenterId: 'p' })).toEqual([]);
  });
  it('never notifies staff', () => {
    expect(commentRecipients({ ...base, post: { authorId: 'p', authorRole: 'owner' } })).toEqual(
      [],
    );
    expect(
      commentRecipients({ ...base, parent: { authorId: 'q', authorRole: 'admin' } }).map(
        (r) => r.userId,
      ),
    ).toEqual(['p']);
  });
  it('skips a pair blocked in either direction', () => {
    expect(
      commentRecipients({ ...base, blockedPairs: [{ blockerId: 'c', blockedId: 'p' }] }),
    ).toEqual([]);
    expect(
      commentRecipients({ ...base, blockedPairs: [{ blockerId: 'p', blockedId: 'c' }] }),
    ).toEqual([]);
  });
  it('ignores blocks that do not involve the commenter', () => {
    expect(
      commentRecipients({ ...base, blockedPairs: [{ blockerId: 'p', blockedId: 'z' }] }),
    ).toHaveLength(1);
  });
  it('skips suspended or restricted users', () => {
    expect(commentRecipients({ ...base, inactiveIds: ['p'] })).toEqual([]);
  });
});
