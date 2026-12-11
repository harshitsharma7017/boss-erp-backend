import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, csrfToken, loginAs } from './test/auth-helpers';
import {
  createPost,
  eligibleMember,
  feedApp,
  makeJpeg,
  seedChannels,
  uploadImage,
} from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';
import { AuditLog } from './models/audit-log';
import { Channel } from './models/channel';
import { Media } from './models/media';
import { Post } from './models/post';
import { User } from './models/user';

const EXTRA = ['exif', 'gps', 'latitude', 'longitude', 'originalName', 'filename', 'key', 'path'];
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
    AuditLog.deleteMany({}),
  ]);
  await seedChannels();
});

describe('POST /api/posts', () => {
  it('creates a post from an uploaded photo, with tags, and shows it first in the feed', async () => {
    const { agent, user } = await eligibleMember(ctx.app, 'Aarav');
    const res = await createPost(agent, {
      caption: 'Leg day #LegDay #gym #1',
      channel: 'nutrition',
    });
    expect(res.status).toBe(201);
    const p = res.body.post;
    expect(p).toMatchObject({
      caption: 'Leg day #LegDay #gym #1',
      tags: ['legday', 'gym'],
      mine: true,
      likeCount: 0,
      commentCount: 0,
      likedByMe: false,
      savedByMe: false,
      channel: { slug: 'nutrition' },
      author: { id: user.id, firstName: 'Aarav', role: 'member' },
    });
    expect(p.media).toHaveLength(1);
    assertNoPersonalData(res.body, { extraKeys: EXTRA, path: 'post' });
    const media = (await Media.findById(p.media[0].id).lean())!;
    expect(media.status).toBe('attached');
    expect(String(media.attachedTo!.id)).toBe(p.id);
    const feed = await agent.get('/api/feed');
    expect(feed.body.posts[0].id).toBe(p.id);
    const row = (await Post.findById(p.id).lean())!;
    expect(row.authorRole).toBe('member');
  });

  it('is idempotent on clientId', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const up = await uploadImage(agent, await makeJpeg());
    const clientId = randomUUID();
    const a = await createPost(agent, { mediaId: up.body.media.id, clientId });
    const b = await createPost(agent, { mediaId: up.body.media.id, clientId });
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.body.post.id).toBe(a.body.post.id);
    expect(await Post.countDocuments()).toBe(1);
  });

  it('survives two simultaneous submits of the same clientId', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const up = await uploadImage(agent, await makeJpeg());
    const clientId = randomUUID();
    const rs = await Promise.all([
      createPost(agent, { mediaId: up.body.media.id, clientId }),
      createPost(agent, { mediaId: up.body.media.id, clientId }),
    ]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(await Post.countDocuments()).toBe(1);
  });

  it('rejects contact details, long captions, unknown channels', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    for (const caption of ['call 9876543210', 'mail a@b.co', 'see https://x.io']) {
      const r = await createPost(agent, { caption });
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe('caption_contact_info');
    }
    const long = await createPost(agent, { caption: 'x'.repeat(501) });
    expect(long.status).toBe(400);
    expect(long.body.error.code).toBe('caption_too_long');
    const ch = await createPost(agent, { channel: 'nope' });
    expect(ch.body.error.code).toBe('unknown_channel');
    expect(await Post.countDocuments()).toBe(0);
  });

  it('404 for someone else’s, story-kind or unknown media; 409 for media already used', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const { agent: other } = await eligibleMember(ctx.app, 'Kabir');
    const theirs = await uploadImage(other, await makeJpeg());
    expect((await createPost(agent, { mediaId: theirs.body.media.id })).body.error.code).toBe(
      'media_not_found',
    );
    const story = await uploadImage(agent, await makeJpeg(), 'story');
    expect((await createPost(agent, { mediaId: story.body.media.id })).status).toBe(404);
    expect((await createPost(agent, { mediaId: 'nope' })).status).toBe(404);
    const mine = await uploadImage(agent, await makeJpeg());
    expect((await createPost(agent, { mediaId: mine.body.media.id })).status).toBe(201);
    const again = await createPost(agent, { mediaId: mine.body.media.id });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('media_already_used');
  });

  it('limits to 10 posts per hour (429 on the 11th)', async () => {
    const { agent, user } = await eligibleMember(ctx.app, 'Aarav');
    const up = await uploadImage(agent, await makeJpeg());
    const m = (await Media.findById(up.body.media.id).lean())!;
    const channel = (await Channel.findOne({}).lean())!;
    await Post.insertMany(
      Array.from({ length: 10 }, () => ({
        authorId: user._id,
        authorRole: 'member',
        channelId: channel._id,
        caption: '',
        media: [
          {
            mediaId: m._id,
            width: m.width,
            height: m.height,
            blurhash: m.blurhash,
            variants: m.variants,
          },
        ],
        clientId: randomUUID(),
      })),
    );
    const r = await createPost(agent, { mediaId: up.body.media.id });
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('rate_limited');
  });

  it('is member-only and needs CSRF', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const up = await uploadImage(agent, await makeJpeg());
    const body = { clientId: randomUUID(), mediaId: up.body.media.id, channel: 'general' };
    expect((await agent.post('/api/posts').send(body)).status).toBe(403);
    await createUser('trainer', { phone: null });
    const t = await loginAs(ctx.app, 'trainer');
    const token = await csrfToken(t);
    expect((await t.post('/api/posts').set('X-CSRF-Token', token).send(body)).status).toBe(403);
    expect((await request(ctx.app).post('/api/posts').send(body)).status).toBe(403);
  });
});

describe('DELETE /api/posts/:id', () => {
  it('removes own post, hides it everywhere, marks media for the sweep and audits ids only', async () => {
    const { agent, user } = await eligibleMember(ctx.app, 'Aarav');
    const { agent: other } = await eligibleMember(ctx.app, 'Kabir');
    const created = await createPost(agent, { caption: 'private words' });
    const id = created.body.post.id as string;
    const token = await csrfToken(agent);
    expect(
      (await other.delete(`/api/posts/${id}`).set('X-CSRF-Token', await csrfToken(other))).status,
    ).toBe(404);
    const del = await agent.delete(`/api/posts/${id}`).set('X-CSRF-Token', token);
    expect(del.status).toBe(204);
    expect((await agent.delete(`/api/posts/${id}`).set('X-CSRF-Token', token)).status).toBe(204);
    expect((await agent.get(`/api/posts/${id}`)).status).toBe(404);
    expect((await other.get('/api/feed')).body.posts).toHaveLength(0);
    const row = (await Post.findById(id).lean())!;
    expect(row.status).toBe('removed');
    expect(row.removedAt).toBeInstanceOf(Date);
    expect((await Media.findOne({ 'attachedTo.id': id }).lean())!.status).toBe('deleted');
    const logs = await AuditLog.find({ action: 'post.remove_own' }).lean();
    expect(logs).toHaveLength(1);
    expect(String(logs[0]!.actorId)).toBe(user.id);
    expect(JSON.stringify(logs[0])).not.toContain('private words');
    expect((await agent.delete('/api/posts/not-an-id').set('X-CSRF-Token', token)).status).toBe(
      404,
    );
  });
});
