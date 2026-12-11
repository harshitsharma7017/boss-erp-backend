import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, login, loginAs } from './test/auth-helpers';
import { createMember } from './test/buddy-helpers';
import { feedApp } from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';
import { runSeed } from './seed/run-seed';
import { KIND, oid } from './seed/fixtures/ids';
import { Post } from './models/post';
import { User } from './models/user';

const PW = 'Seed-Password-1';
const EXTRA = ['exif', 'gps', 'latitude', 'longitude', 'originalName', 'filename', 'key', 'path'];
type Agent = ReturnType<typeof request.agent>;
let ctx: Awaited<ReturnType<typeof feedApp>>;

async function seedAgent(name: string): Promise<Agent> {
  const agent = request.agent(ctx.app);
  const res = await login(agent, `${name}@boss.local`, PW);
  if (res.status !== 200) throw new Error(`login ${name}: ${res.status}`);
  return agent;
}
async function walk(agent: Agent, qs = '') {
  const all: { id: string; createdAt: string; author: { firstName: string } }[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const res: request.Response = await agent.get(
      `/api/feed?${qs}${cursor ? `&cursor=${cursor}` : ''}`,
    );
    expect(res.status).toBe(200);
    all.push(...res.body.posts);
    cursor = res.body.nextCursor;
    pages++;
  } while (cursor);
  return { all, pages };
}

beforeAll(async () => {
  await connectTestDb();
  ctx = await feedApp();
  await runSeed(ctx.store, new Date(), PW);
}, 120_000);
afterAll(async () => {
  await ctx.cleanup();
  await closeTestDb();
});

describe('GET /api/feed/me', () => {
  it('returns eligibility and the four channels', async () => {
    const a = await seedAgent('aarav');
    const res = await a.get('/api/feed/me');
    expect(res.status).toBe(200);
    expect(res.body.eligibility).toEqual({ ok: true, reason: null });
    expect(res.body.channels.map((c: { slug: string }) => c.slug)).toEqual([
      'general',
      'transformations',
      'nutrition',
      'challenges',
    ]);
  });

  it('gives the reason (not an error) for ineligible members, and 403 for other roles', async () => {
    await createMember('Nodob', { dob: null });
    await createMember('Minor', { dob: '2015-01-01' });
    const nodob = await loginAs(ctx.app, 'member', 'nodob@boss.test');
    const r = await nodob.get('/api/feed/me');
    expect(r.status).toBe(200);
    expect(r.body.eligibility).toEqual({ ok: false, reason: 'age_unknown' });
    expect(r.body.channels).toEqual([]);
    const minor = await loginAs(ctx.app, 'member', 'minor@boss.test');
    expect((await minor.get('/api/feed/me')).body.eligibility.reason).toBe('under_18');
    const restricted = await createMember('Held');
    await User.updateOne({ _id: restricted._id }, { feedRestrictedAt: new Date() });
    const held = await loginAs(ctx.app, 'member', 'held@boss.test');
    expect((await held.get('/api/feed/me')).body.eligibility.reason).toBe('restricted');
    const trainer = await seedAgent('rahul');
    expect((await trainer.get('/api/feed/me')).status).toBe(403);
    expect((await request(ctx.app).get('/api/feed/me')).status).toBe(401);
  });
});

describe('GET /api/feed', () => {
  it('walks all 121 seeded posts (120 member, 1 staff) in 13 pages with no gaps or duplicates, newest first', async () => {
    const a = await seedAgent('aarav');
    const { all, pages } = await walk(a);
    expect(pages).toBe(13);
    expect(all).toHaveLength(121);
    expect(new Set(all.map((p) => p.id)).size).toBe(121);
    for (let i = 1; i < all.length; i++) {
      expect(all[i - 1]!.createdAt >= all[i]!.createdAt).toBe(true);
    }
  });

  it('pages stably when many posts share one timestamp', async () => {
    const a = await seedAgent('aarav');
    const same = new Date('2030-01-01T00:00:00Z');
    const tmpl = (await Post.findOne({}).lean())!;
    const { _id: _drop, ...rest } = tmpl;
    await Post.insertMany(
      Array.from({ length: 25 }, (_, i) => ({
        ...rest,
        caption: `tie ${i}`,
        clientId: undefined,
        createdAt: same,
      })),
    );
    const { all } = await walk(a, 'limit=7');
    expect(new Set(all.map((p) => p.id)).size).toBe(146);
    await Post.deleteMany({ createdAt: same });
  });

  it('validates limit and cursor', async () => {
    const a = await seedAgent('aarav');
    expect((await a.get('/api/feed?limit=21')).status).toBe(400);
    expect((await a.get('/api/feed?limit=20')).body.posts).toHaveLength(20);
    const bad = await a.get('/api/feed?cursor=garbage');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('invalid_cursor');
  });

  it('filters by channel and tag, and rejects unknown channels', async () => {
    const a = await seedAgent('aarav');
    const { all } = await walk(a, 'channel=nutrition');
    expect(all).toHaveLength(30);
    const res = await a.get('/api/feed?channel=nutrition');
    for (const p of res.body.posts) expect(p.channel.slug).toBe('nutrition');
    expect((await a.get('/api/feed?channel=nope')).body.error.code).toBe('unknown_channel');
    const tagged = await a.get('/api/feed?tag=GYM&limit=20');
    expect(tagged.body.posts.length).toBeGreaterThan(0);
    for (const p of tagged.body.posts) expect(p.tags).toContain('gym');
    expect((await a.get('/api/feed?tag=a')).status).toBe(400);
  });

  it('carries likedByMe, savedByMe and people only as id, firstName and role', async () => {
    const a = await seedAgent('aarav');
    const res = await a.get('/api/feed?limit=20');
    const p = res.body.posts[1]; // post 2 authored by Diya; Aarav is a liker via rotation or not
    expect(Object.keys(p.author).sort()).toEqual(['firstName', 'id', 'role']);
    expect(p.mine).toBe(false);
    expect(res.body.posts[0].mine).toBe(true); // post 1 is Aarav's
    assertNoPersonalData(res.body, { extraKeys: EXTRA, path: 'feed' });
    const m = p.media[0];
    expect(m.variants.full.url).toMatch(/^\/media\/u\/post\/seed\/\d+\/full\.webp$/);
    // the seeded file is really served
    expect((await a.get(m.variants.thumb.url)).status).toBe(200);
  });

  it('hides blocked pairs both ways: Rohan blocked Ishaan', async () => {
    const rohan = await seedAgent('rohan');
    const ishaan = await seedAgent('ishaan');
    const rohanSees = (await walk(rohan)).all;
    const ishaanSees = (await walk(ishaan)).all;
    expect(rohanSees.some((p) => p.author.firstName === 'Ishaan')).toBe(false);
    expect(ishaanSees.some((p) => p.author.firstName === 'Rohan')).toBe(false);
    expect(rohanSees).toHaveLength(101);
    expect(ishaanSees).toHaveLength(101);
    // direct fetch gives the same generic 404 as a missing post
    const rohanPost = oid(KIND.post, 5).toString(); // index 4 -> Rohan
    const ishaanPost = oid(KIND.post, 6).toString();
    const a = await ishaan.get(`/api/posts/${rohanPost}`);
    const b = await rohan.get(`/api/posts/${ishaanPost}`);
    const missing = await rohan.get('/api/posts/64b000000000000000000000');
    expect(a.status).toBe(404);
    expect(b.status).toBe(404);
    expect(a.body).toEqual(missing.body);
    expect(a.body.error.code).toBe('post_not_found');
  });

  it('hides suspended authors while they are suspended', async () => {
    const a = await seedAgent('aarav');
    const kabir = (await User.findOne({ email: 'kabir@boss.local' }))!;
    await User.updateOne({ _id: kabir._id }, { status: 'suspended' });
    expect((await walk(a)).all.some((p) => p.author.firstName === 'Kabir')).toBe(false);
    await User.updateOne({ _id: kabir._id }, { status: 'active' });
    expect((await walk(a)).all.some((p) => p.author.firstName === 'Kabir')).toBe(true);
  });

  it('is member-only, signed-in only, and gated by eligibility', async () => {
    expect((await request(ctx.app).get('/api/feed')).status).toBe(401);
    for (const who of ['rahul', 'owner', 'admin']) {
      expect((await (await seedAgent(who)).get('/api/feed')).status).toBe(403);
    }
    const nodob = await loginAs(ctx.app, 'member', 'nodob@boss.test');
    const r = await nodob.get('/api/feed');
    expect(r.status).toBe(403);
    expect(r.body.error).toMatchObject({ code: 'feed_not_eligible', reason: 'age_unknown' });
  });
});

describe('GET /api/posts/:id', () => {
  it('returns one visible post, and 404 for removed, malformed and unknown ids', async () => {
    const a = await seedAgent('aarav');
    const id = oid(KIND.post, 2).toString();
    const res = await a.get(`/api/posts/${id}`);
    expect(res.status).toBe(200);
    expect(res.body.post.id).toBe(id);
    assertNoPersonalData(res.body, { extraKeys: EXTRA, path: 'post' });
    await Post.updateOne({ _id: id }, { status: 'removed' });
    expect((await a.get(`/api/posts/${id}`)).status).toBe(404);
    await Post.updateOne({ _id: id }, { status: 'published' });
    expect((await a.get('/api/posts/not-an-id')).status).toBe(404);
    await createUser('owner', { phone: null });
  });
});
