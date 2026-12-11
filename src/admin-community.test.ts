import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from './models/audit-log';
import { Block } from './models/block';
import { Comment } from './models/comment';
import { Media } from './models/media';
import { Notification } from './models/notification';
import { Post } from './models/post';
import { Report } from './models/report';
import { Story } from './models/story';
import { User } from './models/user';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import { testClock } from './test/buddy-helpers';
import {
  createComment,
  createPost,
  createStory,
  eligibleMember,
  feedApp,
  reportContent,
  seedChannels,
} from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';
import { send } from './test/roster-helpers';

const START = new Date('2026-12-11T10:00:00Z');
const clock = testClock(START);
let ctx: Awaited<ReturnType<typeof feedApp>>;

beforeAll(async () => {
  await connectTestDb();
  await Comment.syncIndexes();
  await Report.syncIndexes();
  ctx = await feedApp({ clock });
});
afterAll(async () => {
  await ctx.cleanup();
  await closeTestDb();
});
beforeEach(async () => {
  clock.set(START);
  await Promise.all([
    Post.deleteMany({}),
    Comment.deleteMany({}),
    Story.deleteMany({}),
    Media.deleteMany({}),
    User.deleteMany({}),
    Report.deleteMany({}),
    AuditLog.deleteMany({}),
    Block.deleteMany({}),
    Notification.deleteMany({}),
  ]);
  await seedChannels();
});

type Agent = Awaited<ReturnType<typeof loginAs>>;
async function setup() {
  const aarav = await eligibleMember(ctx.app, 'Aarav');
  const kabir = await eligibleMember(ctx.app, 'Kabir');
  await createUser('admin');
  const admin = await loginAs(ctx.app, 'admin');
  const post = (await createPost(aarav.agent, { caption: 'Leg day' })).body.post.id as string;
  return { aarav, kabir, admin, post };
}
const del = (a: Agent, url: string, body?: object) => send(a, 'delete', url, body);
const IDS = (rows: { id: string }[]) => rows.map((r) => r.id);

describe('staff community reads', () => {
  it('lists posts in every status, paged, filtered, with public people only', async () => {
    const { aarav, admin, post } = await setup();
    const p2 = (await createPost(aarav.agent)).body.post.id as string;
    const p3 = (await createPost(aarav.agent)).body.post.id as string;
    await Post.updateOne({ _id: p2 }, { status: 'hidden', hiddenAt: START });
    await Post.updateOne({ _id: p3 }, { status: 'removed', removedAt: START });

    const all = await admin.get('/api/admin/community/posts');
    expect(all.status).toBe(200);
    expect(IDS(all.body.posts)).toEqual([p3, p2, post]);
    expect(all.body.posts[0]).toMatchObject({
      status: 'removed',
      author: { firstName: 'Aarav', role: 'member' },
      openReports: 0,
      authorFeedRestrictedAt: null,
    });
    assertNoPersonalData(all.body, { extraKeys: ['key', 'path', 'filename'] });

    const hidden = await admin.get('/api/admin/community/posts?status=hidden');
    expect(IDS(hidden.body.posts)).toEqual([p2]);
    expect(hidden.body.posts[0].hiddenAt).toBe(START.toISOString());

    const a = await admin.get('/api/admin/community/posts?limit=2');
    const b = await admin.get(`/api/admin/community/posts?limit=2&cursor=${a.body.nextCursor}`);
    expect([...IDS(a.body.posts), ...IDS(b.body.posts)]).toEqual([p3, p2, post]);
    expect(b.body.nextCursor).toBeNull();
    expect((await admin.get('/api/admin/community/posts?cursor=zzz')).body.error.code).toBe(
      'invalid_cursor',
    );
    expect((await admin.get('/api/admin/community/posts?status=bogus')).status).toBe(400);
  });

  it('shows when the author was paused, as an ISO time only', async () => {
    const { aarav, admin, post } = await setup();
    await User.updateOne({ _id: aarav.user._id }, { feedRestrictedAt: START });
    const res = await admin.get(`/api/admin/posts/${post}`);
    expect(res.body.post.authorFeedRestrictedAt).toBe(START.toISOString());
    assertNoPersonalData(res.body, { extraKeys: ['key', 'path', 'filename'] });
  });

  it('ignores member blocks and shows a post in any status by id', async () => {
    const { aarav, kabir, admin, post } = await setup();
    await Block.create({ blockerId: kabir.user._id, blockedId: aarav.user._id });
    await Post.updateOne({ _id: post }, { status: 'deleted', deletedAt: START });
    const res = await admin.get(`/api/admin/posts/${post}`);
    expect(res.status).toBe(200);
    expect(res.body.post).toMatchObject({ id: post, status: 'deleted' });
    expect((await admin.get('/api/admin/posts/64b000000000000000000000')).status).toBe(404);
    expect((await admin.get('/api/admin/posts/nope')).body.error.code).toBe('post_not_found');
  });

  it('lists comments in every status and replies by parentId', async () => {
    const { aarav, kabir, admin, post } = await setup();
    const root = (await createComment(kabir.agent, post, { body: 'root' })).body.comment.id;
    const reply = (await createComment(aarav.agent, post, { body: 'reply', parentId: root })).body
      .comment.id;
    await Comment.updateOne({ _id: root }, { status: 'hidden' });
    await Report.create({
      reporterId: aarav.user._id,
      targetType: 'comment',
      targetId: root,
      reason: 'spam',
      context: 'feed',
    });
    const top = await admin.get(`/api/admin/posts/${post}/comments`);
    expect(top.body.comments).toHaveLength(1);
    expect(top.body.comments[0]).toMatchObject({
      id: root,
      status: 'hidden',
      openReports: 1,
      replyCount: 1,
    });
    const replies = await admin.get(`/api/admin/posts/${post}/comments?parentId=${root}`);
    expect(IDS(replies.body.comments)).toEqual([reply]);
    assertNoPersonalData(replies.body);
    expect((await admin.get(`/api/admin/posts/${post}/comments?cursor=bad`)).status).toBe(400);
  });

  it('lists active stories in any status plus expired ones that still have an open report', async () => {
    const { aarav, kabir, admin } = await setup();
    const live = (await createStory(aarav.agent)).body.story.id as string;
    const hid = (await createStory(kabir.agent)).body.story.id as string;
    await Story.updateOne({ _id: hid }, { status: 'hidden' });
    const old = (await createStory(aarav.agent)).body.story.id as string;
    const old2 = (await createStory(aarav.agent)).body.story.id as string;
    await Story.updateMany(
      { _id: { $in: [old, old2] } },
      { expiresAt: new Date(START.getTime() - 1) },
    );
    await Report.create({
      reporterId: kabir.user._id,
      targetType: 'story',
      targetId: old,
      reason: 'spam',
      context: 'feed',
    });
    const res = await admin.get('/api/admin/community/stories');
    expect(res.status).toBe(200);
    expect(new Set(IDS(res.body.stories))).toEqual(new Set([live, hid, old]));
    expect(res.body.stories.find((s: { id: string }) => s.id === old).openReports).toBe(1);
    expect(res.body.stories.find((s: { id: string }) => s.id === hid).status).toBe('hidden');
    assertNoPersonalData(res.body, { extraKeys: ['key', 'path', 'filename'] });
  });
});

describe('staff direct moderation', () => {
  it('hides and unhides a post: gone for members, notice given and taken back, audited', async () => {
    const { aarav, kabir, admin, post } = await setup();
    const res = await send(admin, 'post', `/api/admin/posts/${post}/hide`, { note: 'off topic' });
    expect(res.status).toBe(200);
    expect(res.body.post).toMatchObject({ status: 'hidden', moderatedBy: { role: 'admin' } });
    expect((await kabir.agent.get(`/api/posts/${post}`)).status).toBe(404);
    expect((await kabir.agent.get('/api/feed')).body.posts).toEqual([]);
    const n = await Notification.find({ userId: aarav.user._id, type: 'content_moderated' });
    expect(n).toHaveLength(1);
    expect(n[0]!.payload).toMatchObject({ targetType: 'post', targetId: post, action: 'hidden' });
    const log = await AuditLog.findOne({ action: 'post.hide' });
    expect(log).toMatchObject({ entity: 'post', after: { note: 'off topic' } });
    expect(JSON.stringify(log)).not.toContain('Leg day');

    const again = await send(admin, 'post', `/api/admin/posts/${post}/hide`, {});
    expect(again.status).toBe(200);
    expect(await Notification.countDocuments({ type: 'content_moderated' })).toBe(1);

    const back = await send(admin, 'post', `/api/admin/posts/${post}/unhide`, {});
    expect(back.body.post.status).toBe('published');
    expect((await kabir.agent.get(`/api/posts/${post}`)).status).toBe(200);
    expect(await Notification.countDocuments({ type: 'content_moderated' })).toBe(0);
    expect(await AuditLog.countDocuments({ action: 'post.unhide' })).toBe(1);
  });

  it('deletes a post for good: media kept 180 days, comment notices removed, open reports closed', async () => {
    const { aarav, kabir, admin, post } = await setup();
    await createComment(kabir.agent, post);
    expect(await Notification.countDocuments({ type: 'comment_on_post' })).toBe(1);
    const id = (await reportContent(kabir.agent, 'post', post, { alsoBlock: false })).body.reportId;
    const res = await del(admin, `/api/admin/posts/${post}`);
    expect(res.status).toBe(200);
    expect(res.body.post.status).toBe('deleted');
    expect(await Notification.countDocuments({ type: 'comment_on_post' })).toBe(0);
    const media = (await Media.findOne({ 'attachedTo.id': post }))!;
    expect(media).toMatchObject({ status: 'deleted', evidenceHold: false });
    expect(media.retainUntil!.getTime()).toBe(START.getTime() + 180 * 86_400_000);
    expect(await Report.findById(id)).toMatchObject({
      status: 'actioned',
      action: 'content_deleted',
    });
    const n = await Notification.findOne({ userId: aarav.user._id, type: 'content_moderated' });
    expect(n!.payload).toMatchObject({ action: 'deleted' });

    const unhide = await send(admin, 'post', `/api/admin/posts/${post}/unhide`, {});
    expect(unhide.status).toBe(409);
    expect(unhide.body.error.code).toBe('content_deleted');
    expect((await del(admin, `/api/admin/posts/${post}`)).status).toBe(200);
    expect((await del(admin, '/api/admin/posts/64b000000000000000000000')).status).toBe(404);
  });

  it('hides and deletes a story', async () => {
    const { aarav, kabir, admin } = await setup();
    const story = (await createStory(aarav.agent)).body.story.id as string;
    const res = await send(admin, 'post', `/api/admin/stories/${story}/hide`, {});
    expect(res.body.story).toMatchObject({
      id: story,
      status: 'hidden',
      author: { id: aarav.user.id },
    });
    expect((await kabir.agent.get('/api/stories')).body.groups).toEqual([]);
    const gone = await del(admin, `/api/admin/stories/${story}`);
    expect(gone.body.story.status).toBe('deleted');
    expect((await Media.findOne({ 'attachedTo.id': story }))!.status).toBe('deleted');
    expect(await AuditLog.countDocuments({ action: { $in: ['story.hide', 'story.delete'] } })).toBe(
      2,
    );
    expect(
      (await send(admin, 'post', '/api/admin/stories/64b000000000000000000000/hide', {})).status,
    ).toBe(404);
  });

  it('hides a comment with its replies, unhides exactly those, and recounts', async () => {
    const { aarav, kabir, admin, post } = await setup();
    const root = (await createComment(kabir.agent, post, { body: 'root' })).body.comment.id;
    const r1 = (await createComment(aarav.agent, post, { body: 'r1', parentId: root })).body.comment
      .id;
    const r2 = (await createComment(aarav.agent, post, { body: 'r2', parentId: root })).body.comment
      .id;
    await Comment.updateOne({ _id: r2 }, { status: 'removed' });
    expect((await Post.findById(post))!.commentCount).toBe(3); // not recounted yet

    const hid = await send(admin, 'post', `/api/admin/comments/${root}/hide`, {});
    expect(hid.body.comment).toMatchObject({ id: root, status: 'hidden' });
    expect((await Post.findById(post))!.commentCount).toBe(0);
    expect((await Comment.findById(r1))!.status).toBe('hidden');
    expect((await Comment.findById(r2))!.status).toBe('removed');
    expect((await aarav.agent.get(`/api/posts/${post}/comments`)).body.comments).toEqual([]);
    expect(
      await Notification.countDocuments({
        type: 'comment_on_post',
        'payload.commentId': { $in: [root, r1] },
      }),
    ).toBe(0);

    const back = await send(admin, 'post', `/api/admin/comments/${root}/unhide`, {});
    expect(back.body.comment.status).toBe('published');
    expect((await Comment.findById(r1))!).toMatchObject({
      status: 'published',
      cascadedFrom: null,
    });
    expect((await Comment.findById(r2))!.status).toBe('removed');
    expect((await Post.findById(post))!.commentCount).toBe(2);
    expect((await Comment.findById(root))!.replyCount).toBe(1);

    const gone = await del(admin, `/api/admin/comments/${r1}`);
    expect(gone.body.comment.status).toBe('deleted');
    expect((await Post.findById(post))!.commentCount).toBe(1);
    expect((await send(admin, 'post', `/api/admin/comments/${r1}/hide`, {})).status).toBe(409);
    expect(await AuditLog.countDocuments({ action: { $regex: '^comment\\.' } })).toBe(3);
  });

  it('pauses and resumes Community access for a member only', async () => {
    const { aarav, kabir, admin, post } = await setup();
    const url = `/api/admin/feed/${aarav.user.id}`;
    expect((await send(admin, 'post', `${url}/restrict`, {})).status).toBe(204);
    expect((await User.findById(aarav.user._id))!.feedRestrictedAt).toBeInstanceOf(Date);
    const blocked = await aarav.agent.get('/api/feed');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.reason).toBe('restricted');
    expect((await kabir.agent.get(`/api/posts/${post}`)).status).toBe(404);

    expect((await send(admin, 'post', `${url}/unrestrict`, {})).status).toBe(204);
    expect((await aarav.agent.get('/api/feed')).status).toBe(200);
    expect((await kabir.agent.get(`/api/posts/${post}`)).status).toBe(200);
    expect(
      await AuditLog.countDocuments({ action: { $in: ['feed.restrict', 'feed.unrestrict'] } }),
    ).toBe(2);

    const staff = await User.findOne({ role: 'admin' });
    const notMember = await send(admin, 'post', `/api/admin/feed/${staff!.id}/restrict`, {});
    expect(notMember.status).toBe(400);
    expect(notMember.body.error.code).toBe('not_a_member');
    expect(
      (await send(admin, 'post', '/api/admin/feed/64b000000000000000000000/restrict', {})).status,
    ).toBe(404);
  });

  it('is closed to members and trainers', async () => {
    const { kabir, post } = await setup();
    await createUser('trainer');
    const trainer = await loginAs(ctx.app, 'trainer');
    for (const agent of [kabir.agent, trainer]) {
      expect((await agent.get('/api/admin/community/posts')).status).toBe(403);
      expect((await send(agent, 'post', `/api/admin/posts/${post}/hide`, {})).status).toBe(403);
      expect(
        (await send(agent, 'post', `/api/admin/feed/${kabir.user.id}/restrict`, {})).status,
      ).toBe(403);
    }
  });
});
