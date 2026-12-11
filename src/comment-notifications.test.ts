import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { notificationSchema } from './contract';
import { renderPushText } from './domain/notifications/render';
import { AuditLog } from './models/audit-log';
import { Block } from './models/block';
import { Comment } from './models/comment';
import { Media } from './models/media';
import { Notification } from './models/notification';
import { Post } from './models/post';
import { User } from './models/user';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, csrfToken } from './test/auth-helpers';
import {
  createComment,
  createPost,
  deleteComment,
  eligibleMember,
  feedApp,
  seedChannels,
} from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';
import { RecordingJobQueue } from './test/recording-queue';

const queue = new RecordingJobQueue();
let ctx: Awaited<ReturnType<typeof feedApp>>;

beforeAll(async () => {
  await connectTestDb();
  await Comment.syncIndexes();
  ctx = await feedApp({ queue });
});
afterAll(async () => {
  await ctx.cleanup();
  await closeTestDb();
});
beforeEach(async () => {
  queue.pushes.length = 0;
  await Promise.all([
    Post.deleteMany({}),
    Comment.deleteMany({}),
    Media.deleteMany({}),
    User.deleteMany({}),
    Block.deleteMany({}),
    AuditLog.deleteMany({}),
    Notification.deleteMany({}),
  ]);
  await seedChannels();
});

const notes = (userId: string) =>
  Notification.find({ userId, type: 'comment_on_post' }).sort({ _id: 1 });

async function setup() {
  const aarav = await eligibleMember(ctx.app, 'Aarav');
  const kabir = await eligibleMember(ctx.app, 'Kabir');
  const post = (await createPost(aarav.agent)).body.post.id as string;
  return { aarav, kabir, post };
}

describe('F-06: comment notifications', () => {
  it('tells the post owner about a comment and a reply, typed and parsed', async () => {
    const { aarav, kabir, post } = await setup();
    const c = await createComment(kabir.agent, post, { body: 'Great' });
    const r = await createComment(kabir.agent, post, { body: 'More', parentId: c.body.comment.id });
    const n = await notes(aarav.user.id);
    // A reply under the commenter's own comment: the post owner still hears about a comment.
    expect(n.map((x) => x.payload)).toEqual([
      {
        postId: post,
        commentId: c.body.comment.id,
        memberId: kabir.user.id,
        firstName: 'Kabir',
        kind: 'comment',
      },
      {
        postId: post,
        commentId: r.body.comment.id,
        memberId: kabir.user.id,
        firstName: 'Kabir',
        kind: 'comment',
      },
    ]);
    for (const x of n) {
      expect(
        notificationSchema.safeParse({
          id: x.id,
          type: x.type,
          payload: x.payload,
          readAt: null,
          createdAt: x.createdAt.toISOString(),
        }).success,
      ).toBe(true);
    }
    expect(queue.pushes).toEqual(n.map((x) => x.id));
    expect(await notes(kabir.user.id)).toHaveLength(0);
  });

  it('tells the parent author about a reply, and does not double up for the post owner', async () => {
    const { aarav, kabir, post } = await setup();
    const diya = await eligibleMember(ctx.app, 'Diya');
    const root = (await createComment(kabir.agent, post)).body.comment.id;
    await Notification.deleteMany({});
    queue.pushes.length = 0;

    const byDiya = await createComment(diya.agent, post, { parentId: root });
    expect((await notes(kabir.user.id)).map((x) => x.payload)).toMatchObject([
      { kind: 'reply', firstName: 'Diya', commentId: byDiya.body.comment.id },
    ]);
    expect((await notes(aarav.user.id)).map((x) => (x.payload as { kind: string }).kind)).toEqual([
      'comment',
    ]);

    await Notification.deleteMany({});
    // Aarav replies to Kabir under his own post: Kabir hears a reply, Aarav nothing.
    await createComment(aarav.agent, post, { parentId: root });
    expect(await notes(aarav.user.id)).toHaveLength(0);
    expect(await notes(kabir.user.id)).toHaveLength(1);

    // Kabir's comment on his own thread by the post owner: one reply, not two.
    await Notification.deleteMany({});
    const root2 = (await createComment(aarav.agent, post, { body: 'mine' })).body.comment.id;
    await Notification.deleteMany({});
    await createComment(kabir.agent, post, { parentId: root2 });
    const forAarav = await notes(aarav.user.id);
    expect(forAarav.map((x) => (x.payload as { kind: string }).kind)).toEqual(['reply']);
  });

  it('never notifies yourself', async () => {
    const { aarav, post } = await setup();
    await createComment(aarav.agent, post);
    expect(await Notification.countDocuments()).toBe(0);
    expect(queue.pushes).toEqual([]);
  });

  it('never notifies staff', async () => {
    const { kabir, post } = await setup();
    const owner = await createUser('owner');
    const staffPost = await Post.create({
      authorId: owner._id,
      authorRole: 'owner',
      channelId: (await Post.findById(post))!.channelId,
    });
    expect((await createComment(kabir.agent, String(staffPost._id))).status).toBe(201);
    expect(await Notification.countDocuments()).toBe(0);
  });

  it('creates nothing between a blocked pair, and not for suspended or restricted authors', async () => {
    const { aarav, kabir, post } = await setup();
    await Block.create({ blockerId: aarav.user.id, blockedId: kabir.user.id });
    // Kabir cannot even see Aarav's post, so there is nothing to comment on.
    expect((await createComment(kabir.agent, post)).status).toBe(404);
    await Block.deleteMany({});
    await User.updateOne({ _id: aarav.user.id }, { feedRestrictedAt: new Date() });
    expect((await createComment(kabir.agent, post)).status).toBe(404);
    expect(await Notification.countDocuments()).toBe(0);
  });

  it('skips a parent author who is blocked from the commenter', async () => {
    const { kabir, post } = await setup();
    const diya = await eligibleMember(ctx.app, 'Diya');
    const root = (await createComment(kabir.agent, post)).body.comment.id;
    await Notification.deleteMany({});
    await Block.create({ blockerId: kabir.user.id, blockedId: diya.user.id });
    // Diya cannot see Kabir's comment at all, so she cannot reply to it.
    expect((await createComment(diya.agent, post, { parentId: root })).status).toBe(404);
    expect(await Notification.countDocuments()).toBe(0);
  });

  it('renders push text with a deep link and a per-post tag', async () => {
    const { aarav, kabir, post } = await setup();
    const c = await createComment(kabir.agent, post);
    const n = (await notes(aarav.user.id))[0]!;
    expect(renderPushText('comment_on_post', n.payload)).toMatchObject({
      body: 'Kabir commented on your post',
      url: `/member/feed/posts/${post}?comments=1&focus=${c.body.comment.id}`,
      tag: `comment-${post}`,
    });
  });

  it('shows in the notifications list without personal data', async () => {
    const { aarav, kabir, post } = await setup();
    await createComment(kabir.agent, post);
    const res = await aarav.agent.get('/api/notifications');
    expect(res.status).toBe(200);
    expect(res.body.items[0]).toMatchObject({ type: 'comment_on_post' });
    assertNoPersonalData(res.body, { path: 'notifications' });
  });

  it('a replayed clientId does not notify twice', async () => {
    const { aarav, kabir, post } = await setup();
    const clientId = '3f2b8c1e-7d64-4a8e-9a55-0c1d2e3f4a5b';
    await createComment(kabir.agent, post, { clientId });
    await createComment(kabir.agent, post, { clientId });
    expect(await notes(aarav.user.id)).toHaveLength(1);
  });
});

describe('notification cleanup', () => {
  it('deleting a comment deletes its notifications (and a removed root takes its replies)', async () => {
    const { aarav, kabir, post } = await setup();
    const root = (await createComment(kabir.agent, post)).body.comment.id;
    await createComment(aarav.agent, post, { parentId: root });
    expect(await Notification.countDocuments({ type: 'comment_on_post' })).toBe(2);
    await deleteComment(kabir.agent, post, root);
    expect(await Notification.countDocuments({ type: 'comment_on_post' })).toBe(0);
  });

  it('the post owner removing a comment deletes its notification', async () => {
    const { aarav, kabir, post } = await setup();
    const id = (await createComment(kabir.agent, post)).body.comment.id;
    await deleteComment(aarav.agent, post, id);
    expect(await notes(aarav.user.id)).toHaveLength(0);
  });

  it('deleting the post deletes every comment notification for it', async () => {
    const { aarav, kabir, post } = await setup();
    const other = (await createPost(aarav.agent)).body.post.id as string;
    const root = (await createComment(kabir.agent, post)).body.comment.id;
    await createComment(aarav.agent, post, { parentId: root });
    await createComment(kabir.agent, other);
    const token = await csrfToken(aarav.agent);
    expect((await aarav.agent.delete(`/api/posts/${post}`).set('X-CSRF-Token', token)).status).toBe(
      204,
    );
    const left = await Notification.find({ type: 'comment_on_post' }).lean();
    expect(left.map((n) => (n.payload as { postId: string }).postId)).toEqual([other]);
  });

  it('a block created after a comment deletes the existing notifications between the pair', async () => {
    const { aarav, kabir, post } = await setup();
    const diya = await eligibleMember(ctx.app, 'Diya');
    await createComment(kabir.agent, post);
    await createComment(diya.agent, post);
    expect(await notes(aarav.user.id)).toHaveLength(2);
    const token = await csrfToken(aarav.agent);
    const res = await aarav.agent
      .post('/api/blocks')
      .set('X-CSRF-Token', token)
      .send({ userId: kabir.user.id });
    expect(res.status).toBe(201);
    const left = await notes(aarav.user.id);
    expect(left.map((n) => (n.payload as { memberId: string }).memberId)).toEqual([diya.user.id]);
    // The reverse direction too: Kabir had a reply notification from Diya.
    const root = (await Comment.findOne({ authorId: kabir.user.id }))!.id as string;
    await createComment(diya.agent, post, { parentId: root });
    expect(await notes(kabir.user.id)).toHaveLength(1);
    const t2 = await csrfToken(diya.agent);
    await diya.agent.post('/api/blocks').set('X-CSRF-Token', t2).send({ userId: kabir.user.id });
    expect(await notes(kabir.user.id)).toHaveLength(0);
  });
});
