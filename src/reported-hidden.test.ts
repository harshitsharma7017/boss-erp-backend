import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from './models/audit-log';
import { Comment } from './models/comment';
import { Media } from './models/media';
import { Post } from './models/post';
import { Report } from './models/report';
import { Story } from './models/story';
import { StoryView } from './models/story-view';
import { User } from './models/user';
import { csrfToken } from './test/auth-helpers';
import {
  createComment,
  createPost,
  createStory,
  eligibleMember,
  feedApp,
  seedChannels,
} from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';

let ctx: Awaited<ReturnType<typeof feedApp>>;

beforeAll(async () => {
  await connectTestDb();
  await Comment.syncIndexes();
  ctx = await feedApp();
});
afterAll(async () => {
  await ctx.cleanup();
  await closeTestDb();
});
beforeEach(async () => {
  await Promise.all([
    Post.deleteMany({}),
    Comment.deleteMany({}),
    Story.deleteMany({}),
    StoryView.deleteMany({}),
    Media.deleteMany({}),
    User.deleteMany({}),
    Report.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
  await seedChannels();
});

const report = (
  reporterId: string,
  targetType: 'member' | 'post' | 'story' | 'comment',
  targetId: string,
  extra: object = {},
) => Report.create({ reporterId, targetType, targetId, reason: 'spam', context: 'feed', ...extra });

async function setup() {
  const aarav = await eligibleMember(ctx.app, 'Aarav');
  const kabir = await eligibleMember(ctx.app, 'Kabir');
  const diya = await eligibleMember(ctx.app, 'Diya');
  const post = (await createPost(aarav.agent)).body.post.id as string;
  return { aarav, kabir, diya, post };
}
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

describe('hide reported content from the reporter', () => {
  it('a reported post leaves feed, detail, saved, like and comments for the reporter only', async () => {
    const { aarav, kabir, diya, post } = await setup();
    const other = (await createPost(aarav.agent)).body.post.id as string;
    for (const who of [kabir, diya]) {
      const t = await csrfToken(who.agent);
      await who.agent.post(`/api/posts/${post}/save`).set('X-CSRF-Token', t);
    }
    expect(ids((await kabir.agent.get('/api/feed')).body.posts)).toEqual([other, post]);

    await report(kabir.user.id, 'post', post);

    expect(ids((await kabir.agent.get('/api/feed')).body.posts)).toEqual([other]);
    expect((await kabir.agent.get(`/api/posts/${post}`)).body.error.code).toBe('post_not_found');
    expect((await kabir.agent.get('/api/saved')).body.posts).toEqual([]);
    const t = await csrfToken(kabir.agent);
    expect((await kabir.agent.post(`/api/posts/${post}/like`).set('X-CSRF-Token', t)).status).toBe(
      404,
    );
    expect((await kabir.agent.get(`/api/posts/${post}/comments`)).status).toBe(404);
    expect((await createComment(kabir.agent, post)).status).toBe(404);

    // Everyone else, and the author, still see it.
    expect(ids((await diya.agent.get('/api/feed')).body.posts)).toEqual([other, post]);
    expect((await diya.agent.get('/api/saved')).body.posts).toHaveLength(1);
    expect((await aarav.agent.get(`/api/posts/${post}`)).status).toBe(200);
  });

  it('stays hidden after a dismissal (the reporter is never told the outcome)', async () => {
    const { kabir, post } = await setup();
    await report(kabir.user.id, 'post', post, { status: 'dismissed', action: null });
    expect((await kabir.agent.get(`/api/posts/${post}`)).status).toBe(404);
  });

  it('reporting a member does not hide that member posts', async () => {
    const { aarav, kabir, post } = await setup();
    await report(kabir.user.id, 'member', aarav.user.id, { context: 'match' });
    expect((await kabir.agent.get(`/api/posts/${post}`)).status).toBe(200);
  });

  it('paginates the feed around a reported post', async () => {
    const { aarav, kabir } = await setup();
    const all: string[] = [];
    for (let i = 0; i < 4; i++) all.push((await createPost(aarav.agent)).body.post.id);
    await report(kabir.user.id, 'post', all[2]!);
    const a = await kabir.agent.get('/api/feed?limit=2');
    const b = await kabir.agent.get(`/api/feed?limit=2&cursor=${a.body.nextCursor}`);
    const seenIds = [...ids(a.body.posts), ...ids(b.body.posts)];
    expect(seenIds).not.toContain(all[2]);
    expect(seenIds).toContain(all[3]);
    expect(seenIds).toContain(all[1]);
  });

  it('a reported story leaves the stories list and cannot be marked seen', async () => {
    const { aarav, kabir, diya } = await setup();
    const story = (await createStory(aarav.agent)).body.story.id as string;
    expect((await kabir.agent.get('/api/stories')).body.groups).toHaveLength(1);
    await report(kabir.user.id, 'story', story);
    expect((await kabir.agent.get('/api/stories')).body.groups).toEqual([]);
    const t = await csrfToken(kabir.agent);
    const res = await kabir.agent
      .post('/api/stories/seen')
      .set('X-CSRF-Token', t)
      .send({ storyIds: [story] });
    expect(res.status).toBe(204);
    expect(await StoryView.countDocuments()).toBe(0);
    expect((await diya.agent.get('/api/stories')).body.groups).toHaveLength(1);
  });

  it('a reported comment (and its thread) leaves the comment list for the reporter only', async () => {
    const { aarav, kabir, diya, post } = await setup();
    const root = (await createComment(diya.agent, post, { body: 'root' })).body.comment.id;
    const keep = (await createComment(diya.agent, post, { body: 'keep' })).body.comment.id;
    const r1 = (await createComment(aarav.agent, post, { body: 'r1', parentId: keep })).body.comment
      .id;
    await createComment(aarav.agent, post, { body: 'r2', parentId: keep });
    await createComment(aarav.agent, post, { body: 'under root', parentId: root });

    await report(kabir.user.id, 'comment', root);
    await report(kabir.user.id, 'comment', r1);

    const list = await kabir.agent.get(`/api/posts/${post}/comments`);
    expect(list.body.comments.map((c: { body: string }) => c.body)).toEqual(['keep']);
    // Reply count is the viewer's own: the reported reply no longer counts.
    expect(list.body.comments[0].replyCount).toBe(1);
    const replies = await kabir.agent.get(`/api/posts/${post}/comments/${keep}/replies`);
    expect(replies.body.comments.map((c: { body: string }) => c.body)).toEqual(['r2']);
    const gone = await kabir.agent.get(`/api/posts/${post}/comments/${root}/replies`);
    expect([gone.status, gone.body.error.code]).toEqual([404, 'comment_not_found']);
    const reply = await createComment(kabir.agent, post, { parentId: root });
    expect([reply.status, reply.body.error.code]).toEqual([404, 'comment_not_found']);

    const other = await diya.agent.get(`/api/posts/${post}/comments`);
    expect(other.body.comments).toHaveLength(2);
    expect(other.body.comments[1].replyCount).toBe(2);
  });

  it('ignores a report row from someone else and unknown ids', async () => {
    const { diya, kabir, post } = await setup();
    await report(diya.user.id, 'post', post);
    await report(kabir.user.id, 'post', new Types.ObjectId().toString());
    expect((await kabir.agent.get(`/api/posts/${post}`)).status).toBe(200);
  });
});
