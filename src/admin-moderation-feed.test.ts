import { access } from 'node:fs/promises';
import path from 'node:path';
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
import { runMediaSweep } from './jobs/handlers/media-sweep';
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

async function setup() {
  const aarav = await eligibleMember(ctx.app, 'Aarav');
  const kabir = await eligibleMember(ctx.app, 'Kabir');
  const diya = await eligibleMember(ctx.app, 'Diya');
  await createUser('admin');
  const admin = await loginAs(ctx.app, 'admin');
  const post = (await createPost(aarav.agent, { caption: 'Buy my stuff' })).body.post.id as string;
  return { aarav, kabir, diya, admin, post };
}

const act = (admin: Awaited<ReturnType<typeof loginAs>>, id: string, body: object = {}) =>
  send(admin, 'post', `/api/admin/reports/${id}/action`, body);
const dismiss = (admin: Awaited<ReturnType<typeof loginAs>>, id: string) =>
  send(admin, 'post', `/api/admin/reports/${id}/dismiss`, {});
const DAY = 86_400_000;

describe('content moderation queue (F-08, F-09)', () => {
  it('lists content reports with the snapshot, status and no personal data', async () => {
    const { kabir, admin, post } = await setup();
    await reportContent(kabir.agent, 'post', post, { alsoBlock: false });
    const res = await admin.get('/api/admin/reports?status=open&type=content');
    expect(res.status).toBe(200);
    expect(res.body.reports).toHaveLength(1);
    expect(res.body.reports[0]).toMatchObject({
      targetType: 'post',
      target: { firstName: 'Aarav', role: 'member' },
      reporter: { firstName: 'Kabir' },
      context: 'feed',
      targetProfile: null,
      openReportsOnTarget: 1,
      targetContent: { kind: 'post', id: post, text: 'Buy my stuff', currentStatus: 'published' },
    });
    expect(res.body.reports[0].targetContent.media.variants.medium.url).toMatch(/^\/media\/u\//);
    assertNoPersonalData(res.body, { extraKeys: ['key', 'path', 'filename', 'exif', 'gps'] });
    const members = await admin.get('/api/admin/reports?type=member');
    expect(members.body.reports).toEqual([]);
    expect((await admin.get('/api/admin/reports/open-count')).body).toEqual({ count: 1 });
    expect((await admin.get('/api/admin/reports?type=bogus')).status).toBe(400);
  });

  it('hide: gone for everyone, siblings closed, author told, evidence released, audited', async () => {
    const { aarav, kabir, diya, admin, post } = await setup();
    const r1 = (await reportContent(kabir.agent, 'post', post, { alsoBlock: false })).body.reportId;
    const r2 = (await reportContent(diya.agent, 'post', post, { alsoBlock: false })).body.reportId;
    expect((await admin.get('/api/admin/reports?type=content')).body.reports[0]).toMatchObject({
      openReportsOnTarget: 2,
    });

    clock.set(new Date(START.getTime() + 1000));
    const res = await act(admin, r1, { contentAction: 'hide', note: 'spam' });
    expect(res.status).toBe(200);
    expect(res.body.report).toMatchObject({
      status: 'actioned',
      action: 'content_hidden',
      actions: ['content_hidden'],
      reviewNote: 'spam',
      targetContent: { currentStatus: 'hidden' },
    });
    const sibling = await Report.findById(r2);
    expect(sibling).toMatchObject({ status: 'actioned', action: 'content_hidden' });
    expect(sibling!.actions).toEqual(['content_hidden']);

    const doc = (await Post.findById(post))!;
    expect(doc.status).toBe('hidden');
    expect(String(doc.hiddenBy)).not.toBe('null');
    const other = await eligibleMember(ctx.app, 'Rohan');
    expect((await other.agent.get('/api/feed')).body.posts).toEqual([]);
    expect((await other.agent.get(`/api/posts/${post}`)).status).toBe(404);

    const notes = await Notification.find({ userId: aarav.user._id });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      type: 'content_moderated',
      payload: { targetType: 'post', targetId: post, postId: null, action: 'hidden' },
    });
    const media = (await Media.findOne({ 'attachedTo.id': post }))!;
    expect(media.evidenceHold).toBe(false);
    expect(media.retainUntil!.getTime()).toBe(START.getTime() + 1000 + 180 * DAY);
    expect(await AuditLog.countDocuments({ action: 'post.hide' })).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'report.action' })).toBe(1);
    const log = await AuditLog.findOne({ action: 'post.hide' });
    expect(JSON.stringify(log)).not.toContain('Buy my stuff');

    expect((await act(admin, r1, {})).body.error.code).toBe('report_not_open');
    const again = await act(admin, r2, {});
    expect(again.status).toBe(409);
  });

  it('delete plus pause Community: media retained, member locked out of the feed', async () => {
    const { aarav, kabir, admin, post } = await setup();
    const id = (await reportContent(kabir.agent, 'post', post, { alsoBlock: false })).body.reportId;
    const res = await act(admin, id, { contentAction: 'delete', restrictFeed: true });
    expect(res.status).toBe(200);
    expect(res.body.report).toMatchObject({
      action: 'content_deleted',
      actions: ['content_deleted', 'feed_restricted'],
      targetContent: { currentStatus: 'deleted' },
    });
    expect((await Post.findById(post))!.status).toBe('deleted');
    const media = (await Media.findOne({ 'attachedTo.id': post }))!;
    expect(media).toMatchObject({ status: 'deleted', evidenceHold: false });
    expect(media.retainUntil!.getTime()).toBe(START.getTime() + 180 * DAY);
    expect((await User.findById(aarav.user._id))!.feedRestrictedAt).toBeInstanceOf(Date);
    const feed = await aarav.agent.get('/api/feed');
    expect(feed.status).toBe(403);
    expect(feed.body.error).toMatchObject({
      code: 'feed_not_eligible',
      reason: 'restricted',
    });
    expect(await AuditLog.countDocuments({ action: 'feed.restrict' })).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'post.delete' })).toBe(1);
    const n = await Notification.findOne({ userId: aarav.user._id });
    expect(n!.payload).toMatchObject({ action: 'deleted' });
  });

  it('hiding deleted content is a 409 and changes nothing', async () => {
    const { kabir, admin, post } = await setup();
    const id = (await reportContent(kabir.agent, 'post', post, { alsoBlock: false })).body.reportId;
    await Post.updateOne({ _id: post }, { status: 'deleted' });
    const res = await act(admin, id, { contentAction: 'hide' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('content_deleted');
    expect((await Report.findById(id))!.status).toBe('open');
  });

  it('dismiss closes only this report and frees the files once no report is open', async () => {
    const { kabir, diya, admin, post } = await setup();
    const r1 = (await reportContent(kabir.agent, 'post', post, { alsoBlock: false })).body.reportId;
    const r2 = (await reportContent(diya.agent, 'post', post, { alsoBlock: false })).body.reportId;
    expect((await Media.findOne({ 'attachedTo.id': post }))!.evidenceHold).toBe(true);
    expect((await dismiss(admin, r1)).status).toBe(200);
    expect((await Report.findById(r2))!.status).toBe('open');
    expect((await Media.findOne({ 'attachedTo.id': post }))!.evidenceHold).toBe(true);
    expect((await dismiss(admin, r2)).status).toBe(200);
    const media = (await Media.findOne({ 'attachedTo.id': post }))!;
    expect(media).toMatchObject({ evidenceHold: false, retainUntil: null });
    expect((await Post.findById(post))!.status).toBe('published');
    expect(await Notification.countDocuments({ type: 'content_moderated' })).toBe(0);
  });

  it('rejects options that do not fit the report', async () => {
    const { aarav, kabir, admin, post } = await setup();
    const content = (await reportContent(kabir.agent, 'post', post, { alsoBlock: false })).body
      .reportId;
    const buddy = await act(admin, content, { restrictBuddy: true });
    expect(buddy.status).toBe(400);
    expect(buddy.body.error.code).toBe('validation_error');
    const member = await send(kabir.agent, 'post', '/api/reports', {
      targetType: 'member',
      targetId: aarav.user.id,
      reason: 'harassment',
      context: 'match',
      alsoBlock: false,
    });
    const bad = await act(admin, member.body.reportId, { contentAction: 'hide' });
    expect(bad.status).toBe(400);
    expect((await Report.findById(content))!.status).toBe('open');
  });

  it('a comment hide cascades to its replies, recounts and tells the author', async () => {
    const { aarav, kabir, diya, admin, post } = await setup();
    const root = (await createComment(diya.agent, post, { body: 'rude' })).body.comment.id;
    await createComment(aarav.agent, post, { body: 'reply', parentId: root });
    expect((await Post.findById(post))!.commentCount).toBe(2);
    const id = (await reportContent(kabir.agent, 'comment', root, { alsoBlock: false })).body
      .reportId;
    const res = await act(admin, id, { contentAction: 'hide' });
    expect(res.body.report).toMatchObject({
      targetType: 'comment',
      targetContent: { kind: 'comment', postId: post, text: 'rude', currentStatus: 'hidden' },
    });
    expect((await Post.findById(post))!.commentCount).toBe(0);
    const replies = await Comment.find({ parentId: root });
    expect(replies.map((r) => r.status)).toEqual(['hidden']);
    expect(String(replies[0]!.cascadedFrom)).toBe(root);
    const n = await Notification.findOne({ userId: diya.user._id, type: 'content_moderated' });
    expect(n!.payload).toMatchObject({ targetType: 'comment', targetId: root, postId: post });
    expect(await AuditLog.countDocuments({ action: 'comment.hide' })).toBe(1);
  });

  it('a story whose document expired still shows from the snapshot and can be actioned', async () => {
    const { aarav, kabir, admin } = await setup();
    const story = (await createStory(aarav.agent, { caption: 'evidence' })).body.story.id;
    const id = (await reportContent(kabir.agent, 'story', story, { alsoBlock: false })).body
      .reportId;
    clock.set(new Date(START.getTime() + 25 * 3_600_000));
    await Story.deleteMany({}); // the TTL monitor
    const list = await admin.get('/api/admin/reports?type=content');
    expect(list.body.reports[0].targetContent).toMatchObject({
      kind: 'story',
      text: 'evidence',
      currentStatus: 'expired',
    });
    expect(list.body.reports[0].targetContent.media.id).toEqual(expect.any(String));
    const media = (await Media.findOne({ 'attachedTo.id': story }))!;
    expect(media.evidenceHold).toBe(true);
    const res = await act(admin, id, { contentAction: 'delete' });
    expect(res.status).toBe(200);
    expect(res.body.report.targetContent.currentStatus).toBe('expired');
    expect(await Media.findById(media._id)).toMatchObject({
      evidenceHold: false,
      status: 'deleted',
    });
  });

  it('the sweep keeps a reported story file through expiry, the review and the retention period', async () => {
    const { aarav, kabir, admin } = await setup();
    const story = (await createStory(aarav.agent)).body.story.id;
    const id = (await reportContent(kabir.agent, 'story', story, { alsoBlock: false })).body
      .reportId;
    const keys = async () => {
      const m = (await Media.findOne({ 'attachedTo.id': story }))!;
      return m.variants!.medium!.key;
    };
    const key = await keys();
    const exists = () =>
      access(path.join(ctx.dir, key)).then(
        () => true,
        () => false,
      );
    const at = (ms: number) => new Date(START.getTime() + ms);
    const hour = 3_600_000;
    const day = 24 * hour;

    // Expired but still under an open report: kept.
    expect((await runMediaSweep(at(25 * hour), { store: ctx.store })).held).toBe(1);
    expect(await exists()).toBe(true);

    clock.set(at(26 * hour));
    expect((await act(admin, id, { contentAction: 'hide' })).status).toBe(200);
    // Actioned: kept for the retention period.
    expect((await runMediaSweep(at(30 * day), { store: ctx.store })).held).toBe(1);
    expect(await exists()).toBe(true);
    // After it, the sweep removes the file.
    expect(
      (await runMediaSweep(at(26 * hour + 181 * day), { store: ctx.store })).expiredStories,
    ).toBe(1);
    expect(await exists()).toBe(false);
  });

  it('trainers and members cannot use the queue', async () => {
    const { kabir } = await setup();
    expect((await kabir.agent.get('/api/admin/reports')).status).toBe(403);
    await createUser('trainer');
    const trainer = await loginAs(ctx.app, 'trainer');
    expect((await trainer.get('/api/admin/reports')).status).toBe(403);
  });
});
