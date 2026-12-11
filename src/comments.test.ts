import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import {
  createComment,
  createPost,
  deleteComment,
  eligibleMember,
  feedApp,
  seedChannels,
} from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';
import { AuditLog } from './models/audit-log';
import { Block } from './models/block';
import { Comment } from './models/comment';
import { Media } from './models/media';
import { Post } from './models/post';
import { User } from './models/user';

const EXTRA = ['exif', 'gps', 'key', 'path', 'filename'];
let now = new Date('2026-12-11T10:00:00Z');
let ctx: Awaited<ReturnType<typeof feedApp>>;

beforeAll(async () => {
  await connectTestDb();
  await Comment.syncIndexes();
  ctx = await feedApp({ clock: () => now });
});
afterAll(async () => {
  await ctx.cleanup();
  await closeTestDb();
});
beforeEach(async () => {
  now = new Date('2026-12-11T10:00:00Z');
  await Promise.all([
    Post.deleteMany({}),
    Comment.deleteMany({}),
    Media.deleteMany({}),
    User.deleteMany({}),
    Block.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
  await seedChannels();
});

const list = (agent: Awaited<ReturnType<typeof eligibleMember>>['agent'], postId: string, q = '') =>
  agent.get(`/api/posts/${postId}/comments${q}`);

async function setup() {
  const aarav = await eligibleMember(ctx.app, 'Aarav');
  const kabir = await eligibleMember(ctx.app, 'Kabir');
  const post = (await createPost(aarav.agent)).body.post.id as string;
  return { aarav, kabir, post };
}

describe('AC 20: comments and replies', () => {
  it('lists top-level comments oldest first with replies under the root, and counts', async () => {
    const { aarav, kabir, post } = await setup();
    const c1 = await createComment(kabir.agent, post, { body: 'First' });
    expect(c1.status).toBe(201);
    expect(c1.body.commentCount).toBe(1);
    now = new Date(now.getTime() + 1000);
    const reply = await createComment(aarav.agent, post, {
      body: 'Thanks!',
      parentId: c1.body.comment.id,
    });
    expect(reply.status).toBe(201);
    expect(reply.body.commentCount).toBe(2);
    expect(reply.body.comment).toMatchObject({ parentId: c1.body.comment.id, mine: true });
    now = new Date(now.getTime() + 1000);
    await createComment(kabir.agent, post, { body: 'Second' });

    const top = await list(aarav.agent, post);
    expect(top.status).toBe(200);
    expect(top.body.comments.map((c: { body: string }) => c.body)).toEqual(['First', 'Second']);
    expect(top.body.comments[0]).toMatchObject({
      replyCount: 1,
      mine: false,
      canDelete: true,
      parentId: null,
      author: { id: kabir.user.id, firstName: 'Kabir', role: 'member' },
    });
    expect(top.body.nextCursor).toBeNull();
    assertNoPersonalData(top.body, { extraKeys: EXTRA, path: 'comments' });

    const replies = await aarav.agent.get(
      `/api/posts/${post}/comments/${c1.body.comment.id}/replies`,
    );
    expect(replies.body.comments.map((c: { body: string }) => c.body)).toEqual(['Thanks!']);
    assertNoPersonalData(replies.body, { extraKeys: EXTRA, path: 'replies' });
    expect((await Post.findById(post))!.commentCount).toBe(3);
    expect((await Comment.findById(c1.body.comment.id))!.replyCount).toBe(1);
  });

  it('pages with a cursor, and rejects a bad one', async () => {
    const { aarav, kabir, post } = await setup();
    for (let i = 0; i < 3; i++) {
      now = new Date(now.getTime() + 1000);
      await createComment(kabir.agent, post, { body: `c${i}` });
    }
    const a = await list(aarav.agent, post, '?limit=2');
    expect(a.body.comments).toHaveLength(2);
    expect(a.body.nextCursor).toBeTruthy();
    const b = await list(aarav.agent, post, `?limit=2&cursor=${a.body.nextCursor}`);
    expect(b.body.comments.map((c: { body: string }) => c.body)).toEqual(['c2']);
    expect(b.body.nextCursor).toBeNull();
    expect((await list(aarav.agent, post, '?cursor=nope')).body.error.code).toBe('invalid_cursor');
    expect((await list(aarav.agent, post, '?limit=99')).status).toBe(400);
  });

  it('is idempotent on clientId', async () => {
    const { kabir, post } = await setup();
    const clientId = randomUUID();
    const a = await createComment(kabir.agent, post, { clientId });
    const b = await createComment(kabir.agent, post, { clientId });
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.body.comment.id).toBe(a.body.comment.id);
    expect(b.body.commentCount).toBe(1);
    expect(await Comment.countDocuments()).toBe(1);
  });

  it('validates the body with specific codes', async () => {
    const { kabir, post } = await setup();
    const code = async (body: string) =>
      (await createComment(kabir.agent, post, { body })).body.error.code;
    expect(await code('   ')).toBe('comment_empty');
    expect(await code('x'.repeat(501))).toBe('comment_too_long');
    for (const bad of ['call 9876543210', 'me@x.com', 'see https://x.io']) {
      expect(await code(bad)).toBe('comment_contact_info');
    }
    expect((await createComment(kabir.agent, post, { body: 'x'.repeat(500) })).status).toBe(201);
  });

  it('allows one level of replies only', async () => {
    const { aarav, kabir, post } = await setup();
    const root = (await createComment(kabir.agent, post)).body.comment.id;
    const reply = (await createComment(aarav.agent, post, { parentId: root })).body.comment.id;
    const deeper = await createComment(kabir.agent, post, { parentId: reply });
    expect(deeper.status).toBe(400);
    expect(deeper.body.error.code).toBe('invalid_parent');
    const other = (await createPost(aarav.agent)).body.post.id;
    expect((await createComment(kabir.agent, other, { parentId: root })).body.error.code).toBe(
      'invalid_parent',
    );
    for (const parentId of [new Types.ObjectId().toString(), 'nope']) {
      const r = await createComment(kabir.agent, post, { parentId });
      expect([r.status, r.body.error.code]).toEqual([404, 'comment_not_found']);
    }
  });

  it('404s for a missing, removed or unknown post', async () => {
    const { kabir, post } = await setup();
    for (const id of [new Types.ObjectId().toString(), 'nope']) {
      expect((await createComment(kabir.agent, id)).body.error.code).toBe('post_not_found');
      expect((await list(kabir.agent, id)).status).toBe(404);
    }
    await Post.updateOne({ _id: post }, { status: 'removed' });
    expect((await createComment(kabir.agent, post)).status).toBe(404);
    expect((await list(kabir.agent, post)).status).toBe(404);
  });

  it('keeps ineligible members out and needs auth and CSRF', async () => {
    const { kabir, post } = await setup();
    await createUser('trainer');
    const trainer = await loginAs(ctx.app, 'trainer');
    expect((await trainer.get(`/api/posts/${post}/comments`)).status).toBe(403);
    await User.updateOne({ _id: kabir.user.id }, { feedRestrictedAt: now });
    const r = await list(kabir.agent, post);
    expect([r.status, r.body.error.code]).toEqual([403, 'feed_not_eligible']);
    await User.updateOne({ _id: kabir.user.id }, { feedRestrictedAt: null });
    const noCsrf = await kabir.agent
      .post(`/api/posts/${post}/comments`)
      .send({ clientId: randomUUID(), body: 'x' });
    expect(noCsrf.status).toBe(403);
  });
});

describe('deleting comments', () => {
  it('lets the author remove their comment: recount, idempotent, audited', async () => {
    const { kabir, post } = await setup();
    const id = (await createComment(kabir.agent, post)).body.comment.id;
    expect((await deleteComment(kabir.agent, post, id)).status).toBe(204);
    expect((await deleteComment(kabir.agent, post, id)).status).toBe(204);
    expect((await Post.findById(post))!.commentCount).toBe(0);
    expect((await list(kabir.agent, post)).body.comments).toEqual([]);
    expect(await AuditLog.countDocuments({ action: 'comment.remove_own' })).toBe(1);
    expect((await Comment.findById(id))!).toMatchObject({ status: 'removed' });
  });

  it('lets the post author remove any comment on their post, and nobody else', async () => {
    const { aarav, kabir, post } = await setup();
    const diya = await eligibleMember(ctx.app, 'Diya');
    const id = (await createComment(kabir.agent, post)).body.comment.id;
    expect((await deleteComment(diya.agent, post, id)).status).toBe(404);
    expect((await Comment.findById(id))!.status).toBe('published');
    expect((await deleteComment(aarav.agent, post, id)).status).toBe(204);
    expect(await AuditLog.countDocuments({ action: 'comment.remove_on_own_post' })).toBe(1);
    expect((await deleteComment(aarav.agent, post, new Types.ObjectId().toString())).status).toBe(
      404,
    );
  });

  it('removing a root removes its replies and recounts', async () => {
    const { aarav, kabir, post } = await setup();
    const root = (await createComment(kabir.agent, post)).body.comment.id;
    await createComment(aarav.agent, post, { parentId: root });
    const keep = (await createComment(aarav.agent, post, { body: 'keep' })).body.comment.id;
    expect((await Post.findById(post))!.commentCount).toBe(3);
    await deleteComment(kabir.agent, post, root);
    expect((await Post.findById(post))!.commentCount).toBe(1);
    const reply = (await Comment.findOne({ parentId: root }))!;
    expect(reply).toMatchObject({ status: 'removed' });
    expect(String(reply.cascadedFrom)).toBe(root);
    expect((await Comment.findById(keep))!.status).toBe('published');
  });

  it('removing a reply recounts the root', async () => {
    const { aarav, kabir, post } = await setup();
    const root = (await createComment(kabir.agent, post)).body.comment.id;
    const reply = (await createComment(aarav.agent, post, { parentId: root })).body.comment.id;
    await deleteComment(aarav.agent, post, reply);
    expect((await Comment.findById(root))!.replyCount).toBe(0);
    expect((await list(kabir.agent, post)).body.comments[0].replyCount).toBe(0);
  });
});

describe('blocked pairs', () => {
  it('hides each other comments, threads and counts in both directions', async () => {
    const { aarav, kabir, post } = await setup();
    const rohan = await eligibleMember(ctx.app, 'Rohan');
    const ishaan = await eligibleMember(ctx.app, 'Ishaan');
    const rc = (await createComment(rohan.agent, post, { body: 'from rohan' })).body.comment.id;
    const kc = (await createComment(kabir.agent, post, { body: 'from kabir' })).body.comment.id;
    await createComment(ishaan.agent, post, { body: 'reply by ishaan', parentId: kc });
    await createComment(rohan.agent, post, { body: 'reply by rohan', parentId: kc });
    await Block.create({ blockerId: rohan.user.id, blockedId: ishaan.user.id });

    const bodies = async (a: typeof ishaan.agent) =>
      (await list(a, post)).body.comments.map((c: { body: string }) => c.body);
    expect(await bodies(ishaan.agent)).toEqual(['from kabir']);
    expect(await bodies(rohan.agent)).toEqual(['from rohan', 'from kabir']);
    expect(await bodies(aarav.agent)).toEqual(['from rohan', 'from kabir']);

    const ishReplies = await ishaan.agent.get(`/api/posts/${post}/comments/${kc}/replies`);
    expect(ishReplies.body.comments.map((c: { body: string }) => c.body)).toEqual([
      'reply by ishaan',
    ]);
    const rohReplies = await rohan.agent.get(`/api/posts/${post}/comments/${kc}/replies`);
    expect(rohReplies.body.comments.map((c: { body: string }) => c.body)).toEqual([
      'reply by rohan',
    ]);
    // The reply count is the viewer's own: it never reveals a hidden reply.
    const count = async (a: typeof ishaan.agent) =>
      (await list(a, post)).body.comments.find((c: { id: string }) => c.id === kc).replyCount;
    expect(await count(ishaan.agent)).toBe(1);
    expect(await count(rohan.agent)).toBe(1);
    expect(await count(aarav.agent)).toBe(2);

    // A thread under a hidden person's comment is gone, and replying to it looks like a missing comment.
    const gone = await ishaan.agent.get(`/api/posts/${post}/comments/${rc}/replies`);
    expect([gone.status, gone.body.error.code]).toEqual([404, 'comment_not_found']);
    const reply = await createComment(ishaan.agent, post, { parentId: rc });
    expect([reply.status, reply.body.error.code]).toEqual([404, 'comment_not_found']);
    expect((await createComment(rohan.agent, post, { parentId: rc })).status).toBe(201);
  });

  it('suspended and feed-restricted authors vanish too', async () => {
    const { aarav, kabir, post } = await setup();
    await createComment(kabir.agent, post);
    await User.updateOne({ _id: kabir.user.id }, { status: 'suspended' });
    expect((await list(aarav.agent, post)).body.comments).toEqual([]);
    await User.updateOne({ _id: kabir.user.id }, { status: 'active', feedRestrictedAt: now });
    expect((await list(aarav.agent, post)).body.comments).toEqual([]);
  });
});

describe('S-03: comment bursts', () => {
  it('gives 429 on the 6th comment in a minute', async () => {
    const { kabir, post } = await setup();
    for (let i = 0; i < 5; i++) {
      expect((await createComment(kabir.agent, post, { body: `n${i}` })).status).toBe(201);
    }
    const sixth = await createComment(kabir.agent, post);
    expect([sixth.status, sixth.body.error.code]).toEqual([429, 'rate_limited']);
    now = new Date(now.getTime() + 61_000);
    expect((await createComment(kabir.agent, post)).status).toBe(201);
  });

  it('gives 429 on the 61st comment in an hour', async () => {
    const { kabir, post } = await setup();
    const docs = Array.from({ length: 60 }, (_, i) => ({
      postId: post,
      authorId: kabir.user.id,
      authorRole: 'member',
      body: `old ${i}`,
      createdAt: new Date(now.getTime() - (i + 2) * 55_000),
    }));
    await Comment.insertMany(docs);
    const r = await createComment(kabir.agent, post);
    expect([r.status, r.body.error.code]).toEqual([429, 'rate_limited']);
    now = new Date(now.getTime() + 3_600_000);
    expect((await createComment(kabir.agent, post)).status).toBe(201);
  });

  it('counts removed comments toward the limit', async () => {
    const { kabir, post } = await setup();
    for (let i = 0; i < 5; i++) {
      const id = (await createComment(kabir.agent, post)).body.comment.id;
      await deleteComment(kabir.agent, post, id);
    }
    expect((await createComment(kabir.agent, post)).status).toBe(429);
  });
});
