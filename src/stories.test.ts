import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertNoPersonalData } from './test/assert-no-phone';
import { csrfToken } from './test/auth-helpers';
import {
  createStory,
  eligibleMember,
  feedApp,
  makeJpeg,
  seedChannels,
  uploadImage,
} from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';
import { runSeed } from './seed/run-seed';
import { AuditLog } from './models/audit-log';
import { Block } from './models/block';
import { Media } from './models/media';
import { Story } from './models/story';
import { User } from './models/user';

const EXTRA = ['exif', 'gps', 'latitude', 'longitude', 'originalName', 'filename', 'key', 'path'];
type Agent = ReturnType<typeof request.agent>;
let now = new Date('2026-12-11T10:00:00Z');
let ctx: Awaited<ReturnType<typeof feedApp>>;

beforeAll(async () => {
  await connectTestDb();
  ctx = await feedApp({ clock: () => now });
});
afterAll(async () => {
  await ctx.cleanup();
  await closeTestDb();
});
beforeEach(async () => {
  now = new Date('2026-12-11T10:00:00Z');
  await Promise.all([
    Story.deleteMany({}),
    Media.deleteMany({}),
    User.deleteMany({}),
    Block.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
  await seedChannels();
});

const del = async (a: Agent, id: string) =>
  a.delete(`/api/stories/${id}`).set('X-CSRF-Token', await csrfToken(a));

describe('POST /api/stories', () => {
  it('creates a story that expires 24 h later, and is idempotent on clientId', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const up = await uploadImage(agent, await makeJpeg({ w: 1080, h: 1920 }), 'story');
    const clientId = randomUUID();
    const a = await createStory(agent, { mediaId: up.body.media.id, clientId, caption: 'Hello' });
    expect(a.status).toBe(201);
    expect(a.body.story).toMatchObject({ caption: 'Hello', isChallenge: false, mine: true });
    expect(
      new Date(a.body.story.expiresAt).getTime() - new Date(a.body.story.createdAt).getTime(),
    ).toBe(24 * 3600_000);
    assertNoPersonalData(a.body, { extraKeys: EXTRA, path: 'story' });
    const b = await createStory(agent, { mediaId: up.body.media.id, clientId });
    expect(b.status).toBe(200);
    expect(b.body.story.id).toBe(a.body.story.id);
    expect(await Story.countDocuments()).toBe(1);
    const media = (await Media.findById(up.body.media.id).lean())!;
    expect(media.expiresAt!.getTime()).toBe(now.getTime() + 24 * 3600_000);
  });

  it('validates caption and media', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    expect((await createStory(agent, { caption: 'x'.repeat(141) })).body.error.code).toBe(
      'caption_too_long',
    );
    expect((await createStory(agent, { caption: 'call 9876543210' })).body.error.code).toBe(
      'caption_contact_info',
    );
    const postMedia = await uploadImage(agent, await makeJpeg(), 'post');
    expect((await createStory(agent, { mediaId: postMedia.body.media.id })).status).toBe(404);
    const ok = await uploadImage(agent, await makeJpeg(), 'story');
    expect((await createStory(agent, { mediaId: ok.body.media.id })).status).toBe(201);
    expect((await createStory(agent, { mediaId: ok.body.media.id })).status).toBe(409);
  });

  it('limits to 10 stories in 24 hours (429 on the 11th)', async () => {
    const { agent, user } = await eligibleMember(ctx.app, 'Aarav');
    const up = await uploadImage(agent, await makeJpeg(), 'story');
    const m = (await Media.findById(up.body.media.id).lean())!;
    await Story.insertMany(
      Array.from({ length: 10 }, () => ({
        authorId: user._id,
        authorRole: 'member',
        media: {
          mediaId: m._id,
          width: m.width,
          height: m.height,
          blurhash: m.blurhash,
          variants: m.variants,
        },
        clientId: randomUUID(),
        createdAt: now,
        expiresAt: new Date(now.getTime() + 24 * 3600_000),
      })),
    );
    const r = await createStory(agent, { mediaId: up.body.media.id });
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('rate_limited');
  });

  it('never lets a member create a challenge story', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const up = await uploadImage(agent, await makeJpeg(), 'story');
    const token = await csrfToken(agent);
    const r = await agent
      .post('/api/stories')
      .set('X-CSRF-Token', token)
      .send({ clientId: randomUUID(), mediaId: up.body.media.id, isChallenge: true, pinned: true });
    expect(r.status).toBe(201);
    expect(r.body.story.isChallenge).toBe(false);
    expect((await Story.findOne().lean())!.pinned).toBe(false);
  });
});

describe('GET /api/stories', () => {
  it('groups by author, mine before others, newest first, hides expired at the exact expiry', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const { agent: kabir } = await eligibleMember(ctx.app, 'Kabir');
    await createStory(kabir, { caption: 'k1' });
    now = new Date(now.getTime() + 60_000);
    await createStory(agent, { caption: 'a1' });
    now = new Date(now.getTime() + 60_000);
    await createStory(kabir, { caption: 'k2' });
    const res = await agent.get('/api/stories');
    expect(res.status).toBe(200);
    expect(
      res.body.groups.map((g: { author: { firstName: string } }) => g.author.firstName),
    ).toEqual(['Aarav', 'Kabir']);
    expect(res.body.groups[1].stories.map((s: { caption: string }) => s.caption)).toEqual([
      'k1',
      'k2',
    ]);
    assertNoPersonalData(res.body, { extraKeys: EXTRA, path: 'stories' });
    const k1 = (await Story.findOne({ caption: 'k1' }).lean())!;
    now = new Date(k1.expiresAt.getTime() - 1);
    expect((await agent.get('/api/stories')).body.groups).toHaveLength(2);
    now = new Date(k1.expiresAt.getTime());
    const after = await agent.get('/api/stories');
    expect(
      after.body.groups.find(
        (g: { author: { firstName: string } }) => g.author.firstName === 'Kabir',
      ).stories,
    ).toHaveLength(1);
  });

  it('hides blocked pairs in both directions', async () => {
    const { agent, user } = await eligibleMember(ctx.app, 'Aarav');
    const { agent: kabir, user: kUser } = await eligibleMember(ctx.app, 'Kabir');
    await createStory(kabir);
    await createStory(agent);
    await Block.create({ blockerId: user._id, blockedId: kUser._id });
    expect((await agent.get('/api/stories')).body.groups).toHaveLength(1);
    const k = await kabir.get('/api/stories');
    expect(k.body.groups).toHaveLength(1);
    expect(k.body.groups[0].author.firstName).toBe('Kabir');
  });

  it('puts the seeded challenge story first', async () => {
    await runSeed(ctx.store, now, 'Seed-Password-1');
    const a = request.agent(ctx.app);
    const token = (await a.get('/api/auth/csrf')).body.csrfToken as string;
    await a
      .post('/api/auth/login')
      .set('X-CSRF-Token', token)
      .send({ email: 'aarav@boss.local', password: 'Seed-Password-1' });
    const res = await a.get('/api/stories');
    expect(res.body.groups[0]).toMatchObject({
      isChallenge: true,
      author: { role: 'owner', firstName: 'Boss' },
    });
    assertNoPersonalData(res.body, { extraKeys: EXTRA, path: 'stories' });
  });
});

describe('DELETE /api/stories/:id', () => {
  it('lets the author remove it (idempotent, audited by id), others get 404', async () => {
    const { agent, user } = await eligibleMember(ctx.app, 'Aarav');
    const { agent: kabir } = await eligibleMember(ctx.app, 'Kabir');
    const id = (await createStory(agent, { caption: 'secret words' })).body.story.id as string;
    expect((await del(kabir, id)).status).toBe(404);
    expect((await del(agent, id)).status).toBe(204);
    expect((await del(agent, id)).status).toBe(204);
    expect((await agent.get('/api/stories')).body.groups).toEqual([]);
    expect((await Media.findOne({ 'attachedTo.id': id }).lean())!.status).toBe('deleted');
    const logs = await AuditLog.find({ action: 'story.remove_own' }).lean();
    expect(logs).toHaveLength(1);
    expect(String(logs[0]!.actorId)).toBe(user.id);
    expect(JSON.stringify(logs[0])).not.toContain('secret words');
    expect((await del(agent, 'nope')).status).toBe(404);
  });
});
