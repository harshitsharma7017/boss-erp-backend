import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from './models/audit-log';
import { Comment } from './models/comment';
import { Media } from './models/media';
import { Post } from './models/post';
import { Report } from './models/report';
import { Story } from './models/story';
import { User } from './models/user';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import { testClock } from './test/buddy-helpers';
import {
  createStory,
  eligibleMember,
  feedApp,
  makeJpeg,
  seedChannels,
  uploadImage,
} from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';
import { fakeMp4, makeAnimatedGif } from './test/media-fixtures';
import { send } from './test/roster-helpers';

const START = new Date('2026-12-11T10:00:00Z');
const clock = testClock(START);
let ctx: Awaited<ReturnType<typeof feedApp>>;

beforeAll(async () => {
  await connectTestDb();
  await Comment.syncIndexes();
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
    Story.deleteMany({}),
    Media.deleteMany({}),
    User.deleteMany({}),
    Report.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
  await seedChannels();
});

const UPLOAD = '/api/admin/media/upload';
async function setup() {
  await createUser('owner');
  await createUser('admin');
  const owner = await loginAs(ctx.app, 'owner');
  const admin = await loginAs(ctx.app, 'admin');
  const aarav = await eligibleMember(ctx.app, 'Aarav');
  return { owner, admin, aarav };
}
type Agent = Awaited<ReturnType<typeof loginAs>>;

async function staffMedia(agent: Agent, kind: 'post' | 'story') {
  const res = await uploadImage(agent, await makeJpeg(), kind, { url: UPLOAD });
  expect(res.status).toBe(201);
  return res.body.media.id as string;
}
async function staffPost(agent: Agent, extra: Record<string, unknown> = {}) {
  return send(agent, 'post', '/api/admin/posts', {
    clientId: randomUUID(),
    mediaId: await staffMedia(agent, 'post'),
    caption: 'Gym closed on Sunday',
    channel: 'general',
    ...extra,
  });
}
async function challenge(agent: Agent, extra: Record<string, unknown> = {}) {
  return send(agent, 'post', '/api/admin/stories/challenge', {
    clientId: randomUUID(),
    mediaId: await staffMedia(agent, 'story'),
    caption: '30 day plank',
    ...extra,
  });
}

describe('staff upload (S-02)', () => {
  it('runs staff photos through the same pipeline and rejects video, GIF and wrong kinds', async () => {
    const { owner } = await setup();
    const ok = await uploadImage(owner, await makeJpeg(), 'post', { url: UPLOAD });
    expect(ok.status).toBe(201);
    expect(ok.body.media.variants.medium.url).toMatch(/^\/media\/u\//);
    expect(
      await Media.countDocuments({ ownerId: (await User.findOne({ role: 'owner' }))!._id }),
    ).toBe(1);

    const video = await uploadImage(owner, fakeMp4(), 'post', { url: UPLOAD, filename: 'x.jpg' });
    expect(video.status).toBe(415);
    expect(video.body.error).toMatchObject({ code: 'unsupported_image', reason: 'video' });
    const gif = await uploadImage(owner, await makeAnimatedGif(), 'story', {
      url: UPLOAD,
      filename: 'x.gif',
      contentType: 'image/gif',
    });
    expect(gif.status).toBe(415);
    expect(await Media.countDocuments()).toBe(1);
  });

  it('accepts event photos and still rejects video for them (E-02)', async () => {
    const { admin } = await setup();
    const ok = await uploadImage(admin, await makeJpeg(), 'event', { url: UPLOAD });
    expect([ok.status, ok.body.media.kind]).toEqual([201, 'event']);
    const video = await uploadImage(admin, fakeMp4(), 'event', { url: UPLOAD, filename: 'x.jpg' });
    expect([video.status, video.body.error.reason]).toEqual([415, 'video']);
  });

  it('is closed to members', async () => {
    const { aarav } = await setup();
    const res = await uploadImage(aarav.agent, await makeJpeg(), 'post', { url: UPLOAD });
    expect(res.status).toBe(403);
  });
});

describe('staff posts', () => {
  it('creates a staff post that members see, once per clientId, with an audit row', async () => {
    const { owner, aarav } = await setup();
    const clientId = randomUUID();
    const mediaId = await staffMedia(owner, 'post');
    const body = { clientId, mediaId, caption: 'Gym closed on Sunday #notice', channel: 'general' };
    const res = await send(owner, 'post', '/api/admin/posts', body);
    expect(res.status).toBe(201);
    expect(res.body.post).toMatchObject({
      status: 'published',
      author: { firstName: 'owner', role: 'owner' },
      caption: 'Gym closed on Sunday #notice',
      tags: ['notice'],
      openReports: 0,
    });
    assertNoPersonalData(res.body, { extraKeys: ['key', 'path', 'filename'] });
    const doc = (await Post.findById(res.body.post.id))!;
    expect(doc.authorRole).toBe('owner');
    expect((await Media.findById(mediaId))!.status).toBe('attached');
    expect(await AuditLog.countDocuments({ action: 'post.create_staff' })).toBe(1);

    const replay = await send(owner, 'post', '/api/admin/posts', body);
    expect(replay.status).toBe(200);
    expect(replay.body.post.id).toBe(res.body.post.id);
    expect(await Post.countDocuments()).toBe(1);

    const feed = await aarav.agent.get('/api/feed');
    expect(feed.body.posts).toHaveLength(1);
    expect(feed.body.posts[0].author).toMatchObject({ role: 'owner' });
  });

  it('applies the caption filter, channel check and 20 per hour limit', async () => {
    const { admin } = await setup();
    const contact = await staffPost(admin, { caption: 'call 9876543210' });
    expect(contact.status).toBe(400);
    expect(contact.body.error.code).toBe('caption_contact_info');
    const long = await staffPost(admin, { caption: 'x'.repeat(501) });
    expect(long.body.error.code).toBe('caption_too_long');
    const channel = await staffPost(admin, { channel: 'nope' });
    expect(channel.body.error.code).toBe('unknown_channel');

    const adminUser = (await User.findOne({ role: 'admin' }))!;
    const ch = (await Post.findOne()) ?? null;
    expect(ch).toBeNull();
    const seedMedia = {
      mediaId: adminUser._id,
      width: 1,
      height: 1,
      blurhash: 'x',
      variants: {
        full: { key: 'a', width: 1, height: 1 },
        medium: { key: 'b', width: 1, height: 1 },
        thumb: { key: 'c', width: 1, height: 1 },
      },
    };
    const channelDoc = (await (await import('./models/channel')).Channel.findOne())!;
    await Post.insertMany(
      Array.from({ length: 20 }, () => ({
        authorId: adminUser._id,
        authorRole: 'admin',
        channelId: channelDoc._id,
        media: [seedMedia],
        createdAt: START,
        updatedAt: START,
      })),
    );
    const limited = await staffPost(admin);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('rate_limited');
  });

  it('is closed to members and trainers', async () => {
    const { aarav } = await setup();
    await createUser('trainer');
    const trainer = await loginAs(ctx.app, 'trainer');
    for (const agent of [aarav.agent, trainer]) {
      const res = await send(agent, 'post', '/api/admin/posts', {
        clientId: randomUUID(),
        mediaId: '64b000000000000000000000',
        channel: 'general',
      });
      expect(res.status).toBe(403);
      const c = await send(agent, 'post', '/api/admin/stories/challenge', {
        clientId: randomUUID(),
        mediaId: '64b000000000000000000000',
      });
      expect(c.status).toBe(403);
    }
  });
});

describe('challenge story (F-07)', () => {
  it('is pinned first for every member, replaces the earlier pin, and expires after 24 hours', async () => {
    const { owner, admin, aarav } = await setup();
    const kabir = await eligibleMember(ctx.app, 'Kabir');
    await createStory(aarav.agent, { caption: 'my day' });

    const first = await challenge(owner);
    expect(first.status).toBe(201);
    expect(first.body.story).toMatchObject({
      isChallenge: true,
      pinned: true,
      status: 'published',
      author: { role: 'owner' },
    });
    expect(first.body.story.expiresAt).toBe(
      new Date(START.getTime() + 24 * 3_600_000).toISOString(),
    );
    assertNoPersonalData(first.body, { extraKeys: ['key', 'path', 'filename'] });
    expect(await AuditLog.countDocuments({ action: 'story.create_challenge' })).toBe(1);

    for (const who of [aarav, kabir]) {
      const groups = (await who.agent.get('/api/stories')).body.groups;
      expect(groups[0].author.role).toBe('owner');
      expect(groups[0].isChallenge).toBe(true);
      expect(groups[0].stories[0].isChallenge).toBe(true);
    }

    const second = await challenge(admin);
    expect(second.status).toBe(201);
    expect(await Story.countDocuments({ pinned: true })).toBe(1);
    expect((await Story.findById(first.body.story.id))!.pinned).toBe(false);
    const groups = (await kabir.agent.get('/api/stories')).body.groups;
    expect(groups[0].author.role).toBe('admin');
    expect(groups.map((g: { author: { role: string } }) => g.author.role)).toContain('owner');

    clock.set(new Date(START.getTime() + 24 * 3_600_000));
    expect((await kabir.agent.get('/api/stories')).body.groups).toEqual([]);
  });

  it('replays by clientId and accepts only images', async () => {
    const { owner } = await setup();
    const clientId = randomUUID();
    const mediaId = await staffMedia(owner, 'story');
    const a = await send(owner, 'post', '/api/admin/stories/challenge', { clientId, mediaId });
    const b = await send(owner, 'post', '/api/admin/stories/challenge', { clientId, mediaId });
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.body.story.id).toBe(a.body.story.id);
    expect(await Story.countDocuments()).toBe(1);
    const bad = await send(owner, 'post', '/api/admin/stories/challenge', {
      clientId: randomUUID(),
      mediaId: '64b000000000000000000000',
    });
    expect(bad.status).toBe(404);
    expect(bad.body.error.code).toBe('media_not_found');
  });
});
