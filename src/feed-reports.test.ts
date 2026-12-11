import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from './models/audit-log';
import { Block } from './models/block';
import { Comment } from './models/comment';
import { Media } from './models/media';
import { Post } from './models/post';
import { Report } from './models/report';
import { Story } from './models/story';
import { User } from './models/user';
import { assertNoPersonalData } from './test/assert-no-phone';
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

let ctx: Awaited<ReturnType<typeof feedApp>>;

beforeAll(async () => {
  await connectTestDb();
  await Comment.syncIndexes();
  await Report.syncIndexes();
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
    Media.deleteMany({}),
    User.deleteMany({}),
    Report.deleteMany({}),
    AuditLog.deleteMany({}),
    Block.deleteMany({}),
  ]);
  await seedChannels();
});

async function setup() {
  const aarav = await eligibleMember(ctx.app, 'Aarav');
  const kabir = await eligibleMember(ctx.app, 'Kabir');
  const post = (await createPost(aarav.agent)).body.post.id as string;
  return { aarav, kabir, post };
}

describe('content reports (F-08)', () => {
  it('reports a post: snapshot, evidence hold, hidden for the reporter at once, author blocked', async () => {
    const { aarav, kabir, post } = await setup();
    await Post.updateOne({ _id: post }, { caption: 'Buy my stuff' });
    const res = await reportContent(kabir.agent, 'post', post, { note: 'spam post' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ reportId: expect.any(String), blocked: true });
    assertNoPersonalData(res.body);
    const doc = (await Report.findById(res.body.reportId))!;
    expect(doc).toMatchObject({ targetType: 'post', status: 'open', context: 'feed' });
    expect(doc.snapshot).toMatchObject({ text: 'Buy my stuff', authorRole: 'member' });
    expect(String(doc.snapshot!.authorId)).toBe(aarav.user.id);
    expect(doc.snapshot!.media?.variants?.medium?.key).toEqual(expect.any(String));
    const media = await Media.find({ 'attachedTo.id': post });
    expect(media.length).toBe(1);
    expect(media.every((m) => m.evidenceHold)).toBe(true);
    expect((await kabir.agent.get(`/api/posts/${post}`)).status).toBe(404);
    expect(await Block.countDocuments({ blockerId: kabir.user._id })).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'report.create' })).toBe(1);
  });

  it('alsoBlock false only files the report; a replay returns the same report', async () => {
    const { kabir, post } = await setup();
    const first = await reportContent(kabir.agent, 'post', post, { alsoBlock: false });
    expect(first.status).toBe(201);
    expect(first.body.blocked).toBe(false);
    // The post is already hidden from the reporter, yet the replay still resolves.
    const again = await reportContent(kabir.agent, 'post', post, { alsoBlock: false });
    expect(again.status).toBe(200);
    expect(again.body.reportId).toBe(first.body.reportId);
    expect(await Report.countDocuments()).toBe(1);
    expect(await Block.countDocuments()).toBe(0);
  });

  it('reports a story with its expiry and holds its media', async () => {
    const { aarav, kabir } = await setup();
    const story = (await createStory(aarav.agent, { caption: 'hello' })).body.story.id as string;
    const res = await reportContent(kabir.agent, 'story', story);
    expect(res.status).toBe(201);
    const doc = (await Report.findById(res.body.reportId))!;
    expect(doc.snapshot).toMatchObject({ text: 'hello' });
    expect(doc.snapshot!.expiresAt).toBeInstanceOf(Date);
    expect((await Media.findOne({ 'attachedTo.id': story }))!.evidenceHold).toBe(true);
    expect((await kabir.agent.get('/api/stories')).body.groups).toEqual([]);
  });

  it('reports a comment with its body and parent post', async () => {
    const { aarav, kabir, post } = await setup();
    const c = (await createComment(aarav.agent, post, { body: 'rude words' })).body.comment.id;
    const res = await reportContent(kabir.agent, 'comment', c, {
      reason: 'harassment',
      alsoBlock: false,
    });
    expect(res.status).toBe(201);
    const doc = (await Report.findById(res.body.reportId))!;
    expect(doc.snapshot).toMatchObject({ text: 'rude words', authorRole: 'member' });
    expect(String(doc.snapshot!.postId)).toBe(post);
    expect((await kabir.agent.get(`/api/posts/${post}/comments`)).body.comments).toEqual([]);
  });

  it('rejects self-reports, fake_profile, contact info and unknown ids', async () => {
    const { aarav, kabir, post } = await setup();
    const own = await reportContent(aarav.agent, 'post', post);
    expect(own.status).toBe(400);
    expect(own.body.error.code).toBe('report_self');
    const fake = await reportContent(kabir.agent, 'post', post, { reason: 'fake_profile' });
    expect(fake.status).toBe(400);
    expect(fake.body.error.code).toBe('validation_error');
    const note = await reportContent(kabir.agent, 'post', post, { note: 'call 9876543210' });
    expect(note.body.error.code).toBe('note_contact_info');
    for (const [type, code] of [
      ['post', 'post_not_found'],
      ['story', 'story_not_found'],
      ['comment', 'comment_not_found'],
    ] as const) {
      const res = await reportContent(kabir.agent, type, '64b000000000000000000000');
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe(code);
    }
    expect((await reportContent(kabir.agent, 'post', 'nope')).status).toBe(404);
    expect(await Report.countDocuments()).toBe(0);
  });

  it('gives the same 404 for removed content and for content by a blocked author', async () => {
    const { aarav, kabir, post } = await setup();
    await Post.updateOne({ _id: post }, { status: 'removed' });
    expect((await reportContent(kabir.agent, 'post', post)).status).toBe(404);
    await Post.updateOne({ _id: post }, { status: 'published' });
    await Block.create({ blockerId: aarav.user._id, blockedId: kabir.user._id });
    const res = await reportContent(kabir.agent, 'post', post);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('post_not_found');
  });

  it('staff-written content cannot be reported (generic 404)', async () => {
    const { aarav, kabir, post } = await setup();
    const c = (await createComment(aarav.agent, post)).body.comment.id as string;
    const story = (await createStory(aarav.agent)).body.story.id as string;
    await Post.updateOne({ _id: post }, { authorRole: 'admin' });
    await Comment.updateOne({ _id: c }, { authorRole: 'owner' });
    await Story.updateOne({ _id: story }, { authorRole: 'admin' });
    for (const [type, id] of [
      ['post', post],
      ['comment', c],
      ['story', story],
    ] as const) {
      const res = await reportContent(kabir.agent, type, id);
      expect(res.status).toBe(404);
    }
    expect(await Report.countDocuments()).toBe(0);
  });

  it('keeps the 5 per hour limit across target types', async () => {
    const { aarav, kabir } = await setup();
    for (let i = 0; i < 5; i++) {
      const p = (await createPost(aarav.agent)).body.post.id as string;
      expect((await reportContent(kabir.agent, 'post', p, { alsoBlock: false })).status).toBe(201);
    }
    const p = (await createPost(aarav.agent)).body.post.id as string;
    const res = await reportContent(kabir.agent, 'post', p);
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('rate_limited');
  });
});
