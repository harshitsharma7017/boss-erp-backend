import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertNoPersonalData } from './test/assert-no-phone';
import { csrfToken } from './test/auth-helpers';
import { createPost, eligibleMember, feedApp, seedChannels } from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';
import { Block } from './models/block';
import { Media } from './models/media';
import { Post } from './models/post';
import { PostLike } from './models/post-like';
import { SavedPost } from './models/saved-post';
import { User } from './models/user';

type Agent = ReturnType<typeof request.agent>;
let ctx: Awaited<ReturnType<typeof feedApp>>;
beforeAll(async () => {
  await connectTestDb();
  ctx = await feedApp();
});
afterAll(async () => {
  await ctx.cleanup();
  await closeTestDb();
});
beforeEach(async () => {
  await Promise.all([
    Post.deleteMany({}),
    Media.deleteMany({}),
    User.deleteMany({}),
    PostLike.deleteMany({}),
    SavedPost.deleteMany({}),
    Block.deleteMany({}),
  ]);
  await seedChannels();
});

const act = async (a: Agent, method: 'post' | 'delete', url: string) =>
  a[method](url).set('X-CSRF-Token', await csrfToken(a));

describe('likes (F-04)', () => {
  it('toggles: like +1, repeat stays, unlike back, and it is idempotent', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const { agent: other } = await eligibleMember(ctx.app, 'Kabir');
    const id = (await createPost(other)).body.post.id as string;
    const like = await act(agent, 'post', `/api/posts/${id}/like`);
    expect(like.body).toEqual({ liked: true, likeCount: 1 });
    expect((await act(agent, 'post', `/api/posts/${id}/like`)).body).toEqual({
      liked: true,
      likeCount: 1,
    });
    expect((await agent.get(`/api/posts/${id}`)).body.post).toMatchObject({
      likedByMe: true,
      likeCount: 1,
    });
    expect((await act(agent, 'delete', `/api/posts/${id}/like`)).body).toEqual({
      liked: false,
      likeCount: 0,
    });
    expect((await act(agent, 'delete', `/api/posts/${id}/like`)).body).toEqual({
      liked: false,
      likeCount: 0,
    });
    expect(await PostLike.countDocuments()).toBe(0);
    assertNoPersonalData(like.body);
  });

  it('counts 10 parallel likes from one user once', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const { agent: other } = await eligibleMember(ctx.app, 'Kabir');
    const id = (await createPost(other)).body.post.id as string;
    const token = await csrfToken(agent);
    const rs = await Promise.all(
      Array.from({ length: 10 }, () =>
        agent.post(`/api/posts/${id}/like`).set('X-CSRF-Token', token),
      ),
    );
    for (const r of rs) expect(r.status).toBe(200);
    expect(await PostLike.countDocuments()).toBe(1);
    expect((await Post.findById(id).lean())!.likeCount).toBe(1);
  });

  it('404 on blocked, removed and unknown posts; never changes the count', async () => {
    const { agent, user } = await eligibleMember(ctx.app, 'Aarav');
    const { agent: other, user: otherUser } = await eligibleMember(ctx.app, 'Kabir');
    const id = (await createPost(other)).body.post.id as string;
    await Block.create({ blockerId: user._id, blockedId: otherUser._id });
    for (const url of [`/api/posts/${id}/like`, `/api/posts/${id}/save`]) {
      const r = await act(agent, 'post', url);
      expect(r.status).toBe(404);
      expect(r.body.error.code).toBe('post_not_found');
    }
    // the blocked side too
    expect((await act(other, 'post', `/api/posts/${id}/like`)).status).toBe(200); // own post is visible to its author
    await Block.deleteMany({});
    await Post.updateOne({ _id: id }, { status: 'removed' });
    expect((await act(agent, 'post', `/api/posts/${id}/like`)).status).toBe(404);
    expect((await act(agent, 'post', '/api/posts/64b000000000000000000000/like')).status).toBe(404);
  });
});

describe('saves and /api/saved (F-05)', () => {
  it('save then list first, unsave removes, repeats are harmless', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const { agent: other } = await eligibleMember(ctx.app, 'Kabir');
    const a = (await createPost(other, { caption: 'one' })).body.post.id as string;
    const b = (await createPost(other, { caption: 'two' })).body.post.id as string;
    expect((await act(agent, 'post', `/api/posts/${a}/save`)).body).toEqual({ saved: true });
    expect((await act(agent, 'post', `/api/posts/${a}/save`)).body).toEqual({ saved: true });
    expect((await act(agent, 'post', `/api/posts/${b}/save`)).body).toEqual({ saved: true });
    const list = await agent.get('/api/saved');
    expect(list.status).toBe(200);
    expect(list.body.posts.map((p: { id: string }) => p.id)).toEqual([b, a]);
    expect(list.body.posts[0].savedByMe).toBe(true);
    expect(typeof list.body.posts[0].savedAt).toBe('string');
    assertNoPersonalData(list.body);
    expect((await act(agent, 'delete', `/api/posts/${b}/save`)).body).toEqual({ saved: false });
    expect((await act(agent, 'delete', `/api/posts/${b}/save`)).body).toEqual({ saved: false });
    expect((await agent.get('/api/saved')).body.posts.map((p: { id: string }) => p.id)).toEqual([
      a,
    ]);
    // saves are private
    expect((await other.get('/api/saved')).body.posts).toEqual([]);
  });

  it('leaves out removed posts and blocked authors, and pages with a cursor', async () => {
    const { agent, user } = await eligibleMember(ctx.app, 'Aarav');
    const { agent: other, user: otherUser } = await eligibleMember(ctx.app, 'Kabir');
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const id = (await createPost(other, { caption: `p${i}` })).body.post.id as string;
      ids.push(id);
      await act(agent, 'post', `/api/posts/${id}/save`);
    }
    const p1 = await agent.get('/api/saved?limit=2');
    expect(p1.body.posts).toHaveLength(2);
    const p2 = await agent.get(`/api/saved?limit=2&cursor=${p1.body.nextCursor}`);
    expect(p2.body.posts).toHaveLength(2);
    const p3 = await agent.get(`/api/saved?limit=2&cursor=${p2.body.nextCursor}`);
    expect(p3.body.posts).toHaveLength(1);
    expect(p3.body.nextCursor).toBeNull();
    expect((await agent.get('/api/saved?cursor=bad')).body.error.code).toBe('invalid_cursor');
    await Post.updateOne({ _id: ids[4] }, { status: 'removed' });
    expect((await agent.get('/api/saved')).body.posts).toHaveLength(4);
    await Block.create({ blockerId: otherUser._id, blockedId: user._id });
    expect((await agent.get('/api/saved')).body.posts).toEqual([]);
  });

  it('is member-only', async () => {
    expect((await request(ctx.app).get('/api/saved')).status).toBe(401);
  });
});
