import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeTestDb, connectTestDb, testEnv } from '../test/helpers';
import { createMediaStore } from '../services/media/factory';
import { LocalDiskMediaStore } from '../services/media/local-store';
import { Comment } from './comment';
import { Media } from './media';
import { Post } from './post';
import { Report } from './report';
import { Story } from './story';
import { StoryView } from './story-view';

beforeAll(async () => {
  await connectTestDb();
  await Promise.all([Comment, StoryView, Report, Media, Post, Story].map((m) => m.syncIndexes()));
});
afterAll(closeTestDb);

const id = () => new Types.ObjectId();
const media = {
  mediaId: id(),
  width: 10,
  height: 10,
  blurhash: 'x',
  variants: {
    full: { key: 'a', width: 10, height: 10 },
    medium: { key: 'b', width: 10, height: 10 },
    thumb: { key: 'c', width: 10, height: 10 },
  },
};

describe('comments', () => {
  const base = () => ({ postId: id(), authorId: id(), authorRole: 'member' as const, body: 'hi' });
  it('defaults to a published top-level comment', async () => {
    const c = await Comment.create(base());
    expect(c).toMatchObject({ status: 'published', parentId: null, replyCount: 0 });
    expect(c.cascadedFrom).toBeNull();
  });
  it('keeps one comment per author and clientId, but allows many without one', async () => {
    const b = { ...base(), clientId: 'c-1' };
    await Comment.create(b);
    await expect(Comment.create({ ...b, postId: id() })).rejects.toMatchObject({ code: 11000 });
    await Comment.create(base());
    await expect(Comment.create(base())).resolves.toBeTruthy();
  });
  it('rejects empty and over-long bodies and unknown statuses', async () => {
    await expect(Comment.create({ ...base(), body: '' })).rejects.toThrow();
    await expect(Comment.create({ ...base(), body: 'x'.repeat(501) })).rejects.toThrow();
    await expect(Comment.create({ ...base(), status: 'gone' as never })).rejects.toThrow();
  });
  it('has the paging index', async () => {
    const keys = (await Comment.collection.indexes()).map((i) => Object.keys(i.key).join(','));
    expect(keys).toContain('postId,parentId,status,createdAt,_id');
  });
});

describe('story views', () => {
  it('is unique per story and viewer and expires by TTL', async () => {
    const v = { storyId: id(), viewerId: id(), expiresAt: new Date(Date.now() + 1000) };
    await StoryView.create(v);
    await expect(StoryView.create(v)).rejects.toMatchObject({ code: 11000 });
    const idx = await StoryView.collection.indexes();
    expect(idx.some((i) => i.expireAfterSeconds === 0 && i.key.expiresAt === 1)).toBe(true);
  });
});

describe('moderation fields', () => {
  it('posts and stories accept hidden and deleted and default the moderation fields to null', async () => {
    const post = await Post.create({
      authorId: id(),
      authorRole: 'member',
      channelId: id(),
      status: 'hidden',
    });
    expect(post).toMatchObject({ hiddenBy: null, hiddenAt: null, deletedBy: null });
    await Post.updateOne({ _id: post._id }, { status: 'deleted' }, { runValidators: true });
    await expect(
      Post.create({ authorId: id(), authorRole: 'member', channelId: id(), status: 'x' as never }),
    ).rejects.toThrow();
    const story = await Story.create({
      authorId: id(),
      authorRole: 'member',
      media,
      expiresAt: new Date(Date.now() + 1e6),
      status: 'deleted',
    });
    expect(story.deletedBy).toBeNull();
  });
  it('media is not held by default', async () => {
    const m = await Media.create({
      ownerId: id(),
      kind: 'post',
      clientId: 'k',
      width: 1,
      height: 1,
      blurhash: 'x',
      variants: {
        full: { key: 'a', width: 1, height: 1, bytes: 1 },
        medium: { key: 'b', width: 1, height: 1, bytes: 1 },
        thumb: { key: 'c', width: 1, height: 1, bytes: 1 },
      },
    });
    expect(m).toMatchObject({ evidenceHold: false, retainUntil: null });
  });
  it('reports take content targets, a snapshot and several actions', async () => {
    const r = await Report.create({
      reporterId: id(),
      targetType: 'story',
      targetId: id(),
      reason: 'spam',
      context: 'feed',
      action: 'content_deleted',
      actions: ['content_deleted', 'feed_restricted'],
      snapshot: {
        authorId: id(),
        authorRole: 'member',
        text: 'caption',
        media,
        contentCreatedAt: new Date(),
        expiresAt: new Date(),
      },
    });
    const back = await Report.findById(r._id).lean();
    expect(back?.snapshot?.text).toBe('caption');
    expect(back?.actions).toEqual(['content_deleted', 'feed_restricted']);
    await expect(
      Report.create({
        reporterId: id(),
        targetType: 'video' as never,
        targetId: id(),
        reason: 'spam',
      }),
    ).rejects.toThrow();
  });
  it('old member reports still load with no snapshot and no actions', async () => {
    const r = await Report.create({
      reporterId: id(),
      targetType: 'member',
      targetId: id(),
      reason: 'spam',
    });
    expect(r.snapshot).toBeNull();
    expect(r.actions).toEqual([]);
  });
});

describe('createMediaStore', () => {
  it('builds the local store and refuses anything else', () => {
    expect(createMediaStore(testEnv())).toBeInstanceOf(LocalDiskMediaStore);
    const bad = { ...testEnv(), MEDIA_STORE: 's3' } as never;
    expect(() => createMediaStore(bad)).toThrow(/MEDIA_STORE/);
  });
});
