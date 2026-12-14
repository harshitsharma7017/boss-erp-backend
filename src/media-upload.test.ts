import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, csrfToken, loginAs } from './test/auth-helpers';
import { createMember } from './test/buddy-helpers';
import { eligibleMember, feedApp, makeJpeg, uploadImage } from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';
import {
  fakeHeic,
  fakeMp3,
  fakeMp4,
  fakePdf,
  fakeSvg,
  fakeWebm,
  makeAnimatedGif,
  makeAnimatedWebp,
  makeApng,
  makePng,
  makeStillGif,
  makeWebp,
  polyglotJpeg,
} from './test/media-fixtures';
import { Media } from './models/media';
import { User } from './models/user';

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
  await Media.deleteMany({});
  await User.deleteMany({});
});

const EXTRA_KEYS = [
  'exif',
  'gps',
  'latitude',
  'longitude',
  'originalName',
  'filename',
  'key',
  'path',
];

describe('POST /api/media/upload', () => {
  it('stores WebP variants, returns only URLs and dimensions, and strips EXIF/GPS', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const src = await makeJpeg({ w: 4000, h: 3000, noise: true, exifGps: true, quality: 20 });
    const res = await uploadImage(agent, src, 'post', { filename: 'IMG_secret_home.jpg' });
    expect(res.status).toBe(201);
    const m = res.body.media;
    expect(m.kind).toBe('post');
    expect(Math.max(m.variants.full.width, m.variants.full.height)).toBeLessThanOrEqual(1080);
    expect(m.variants.thumb).toMatchObject({ width: 400, height: 400 });
    expect(m.blurhash.length).toBeGreaterThan(10);
    expect(m.variants.full.url).toMatch(/^\/media\/u\/post\/\d{4}\/\d{2}\/[\w-]+\/full\.webp$/);
    assertNoPersonalData(res.body, { path: 'upload', extraKeys: EXTRA_KEYS });
    expect(JSON.stringify(res.body)).not.toContain('IMG_secret_home');
    const row = (await Media.findById(m.id).lean())!;
    expect(row.status).toBe('pending');
    expect(row.variants!.full!.bytes).toBeLessThanOrEqual(300 * 1024);
    for (const v of ['full', 'medium', 'thumb'] as const) {
      const buf = await readFile(path.join(ctx.dir, row.variants![v]!.key));
      const meta = await sharp(buf).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.exif).toBeUndefined();
      expect(buf.includes(Buffer.from('Secret-1'))).toBe(false);
    }
  });

  it('is idempotent on clientId: a replay gives 200, the same media and no new rows', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const clientId = randomUUID();
    const jpeg = await makeJpeg();
    const a = await uploadImage(agent, jpeg, 'post', { clientId });
    const b = await uploadImage(agent, jpeg, 'post', { clientId });
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.body.media.id).toBe(a.body.media.id);
    expect(await Media.countDocuments()).toBe(1);
  });

  it('accepts a PNG and a still WebP', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    expect(
      (await uploadImage(agent, await makePng(), 'post', { contentType: 'image/png' })).status,
    ).toBe(201);
    expect(
      (await uploadImage(agent, await makeWebp(), 'post', { contentType: 'image/webp' })).status,
    ).toBe(201);
  });

  const rejected: [string, () => Promise<Buffer> | Buffer, string][] = [
    ['mp4 renamed photo.jpg with an image/jpeg header', () => fakeMp4(), 'video'],
    ['webm', () => fakeWebm(), 'video'],
    ['mp3', () => fakeMp3(), 'audio'],
    ['still gif', () => makeStillGif(), 'gif'],
    ['animated gif', () => makeAnimatedGif(), 'gif'],
    ['animated webp', () => makeAnimatedWebp(), 'animated_webp'],
    ['apng', () => makeApng(), 'animated_png'],
    ['svg', () => fakeSvg(), 'svg'],
    ['heic', () => fakeHeic(), 'heic'],
    ['pdf', () => fakePdf(), 'unknown'],
    ['jpeg magic with garbage', () => polyglotJpeg(), 'corrupt'],
  ];
  it.each(rejected)('rejects %s with 415 and a reason', async (_n, make, reason) => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const res = await uploadImage(agent, await make(), 'post', {
      filename: 'photo.jpg',
      contentType: 'image/jpeg',
    });
    expect(res.status).toBe(415);
    expect(res.body.error).toMatchObject({ code: 'unsupported_image', reason });
    expect(await Media.countDocuments()).toBe(0);
  });

  it('413 above 8 MiB, 422 for small and for too many pixels, 400 without a file', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(9 * 1024 * 1024)]);
    const r413 = await uploadImage(agent, big);
    expect(r413.status).toBe(413);
    expect(r413.body.error.code).toBe('file_too_large');
    const small = await uploadImage(agent, await makeJpeg({ w: 200, h: 200 }));
    expect(small.status).toBe(422);
    expect(small.body.error.code).toBe('image_too_small');
    const huge = await sharp({
      create: { width: 8000, height: 6250, channels: 3, background: 'white' },
    })
      .jpeg({ quality: 1 })
      .toBuffer();
    const px = await uploadImage(agent, huge);
    expect(px.status).toBe(422);
    expect(px.body.error.code).toBe('image_too_large');
    const token = await csrfToken(agent);
    const none = await agent
      .post('/api/media/upload')
      .set('X-CSRF-Token', token)
      .field('kind', 'post')
      .field('clientId', randomUUID());
    expect(none.status).toBe(400);
    expect(none.body.error.code).toBe('missing_file');
    const badKind = await agent
      .post('/api/media/upload')
      .set('X-CSRF-Token', token)
      .field('kind', 'video')
      .field('clientId', randomUUID())
      .attach('file', await makeJpeg(), 'a.jpg');
    expect(badKind.status).toBe(400);
    // Event photos are staff-only (E-02).
    const event = await uploadImage(agent, await makeJpeg(), 'event');
    expect([event.status, event.body.error.code]).toEqual([400, 'validation_error']);
  });

  it('limits uploads to 30 per hour (429 on the 31st), counted in the database', async () => {
    const { agent, user } = await eligibleMember(ctx.app, 'Aarav');
    const now = new Date();
    await Media.insertMany(
      Array.from({ length: 30 }, () => ({
        ownerId: user._id,
        kind: 'post',
        clientId: randomUUID(),
        width: 1,
        height: 1,
        blurhash: 'x',
        variants: {
          full: { key: 'k', width: 1, height: 1, bytes: 1 },
          medium: { key: 'k', width: 1, height: 1, bytes: 1 },
          thumb: { key: 'k', width: 1, height: 1, bytes: 1 },
        },
        createdAt: now,
      })),
    );
    const res = await uploadImage(agent, await makeJpeg());
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('rate_limited');
  });

  it('does not count Diet meal photos toward the 30 per hour Community limit', async () => {
    const { agent, user } = await eligibleMember(ctx.app, 'Aarav');
    const now = new Date();
    await Media.insertMany(
      Array.from({ length: 30 }, () => ({
        ownerId: user._id,
        kind: 'meal',
        clientId: randomUUID(),
        width: 1,
        height: 1,
        blurhash: 'x',
        variants: {
          full: { key: 'k', width: 1, height: 1, bytes: 1 },
          medium: { key: 'k', width: 1, height: 1, bytes: 1 },
          thumb: { key: 'k', width: 1, height: 1, bytes: 1 },
        },
        createdAt: now,
      })),
    );
    expect((await uploadImage(agent, await makeJpeg())).status).toBe(201);
  });

  it('is member-only, needs CSRF and sign-in, and respects eligibility', async () => {
    await eligibleMember(ctx.app, 'Aarav');
    const jpeg = await makeJpeg();
    for (const role of ['owner', 'admin', 'trainer'] as const) {
      const a = await createUser(role, { phone: null }).then(() => loginAs(ctx.app, role));
      expect((await uploadImage(a, jpeg)).status).toBe(403);
    }
    const anon = request.agent(ctx.app);
    expect((await anon.post('/api/media/upload').attach('file', jpeg, 'a.jpg')).status).toBe(403); // csrf first
    const noCsrf = await loginAs(ctx.app, 'member', 'aarav@boss.test');
    expect(
      (await noCsrf.post('/api/media/upload').field('kind', 'post').attach('file', jpeg, 'a.jpg'))
        .status,
    ).toBe(403);
    await createMember('Minor', { dob: '2015-01-01' });
    await createMember('Nodob', { dob: null });
    const minor = await loginAs(ctx.app, 'member', 'minor@boss.test');
    const r = await uploadImage(minor, jpeg);
    expect(r.status).toBe(403);
    expect(r.body.error).toMatchObject({ code: 'feed_not_eligible', reason: 'under_18' });
    const nodob = await loginAs(ctx.app, 'member', 'nodob@boss.test');
    expect((await uploadImage(nodob, jpeg)).body.error.reason).toBe('age_unknown');
  });
});

describe('GET /media/u/*', () => {
  it('needs a signed-in session, then serves immutable nosniff WebP', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    const up = await uploadImage(agent, await makeJpeg());
    const url = up.body.media.variants.thumb.url as string;
    expect((await request(ctx.app).get(url)).status).toBe(401);
    const ok = await agent.get(url);
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toBe('image/webp');
    expect(ok.headers['x-content-type-options']).toBe('nosniff');
    expect(ok.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(ok.headers['content-disposition']).toBe('inline');
    // any signed-in role may fetch
    await createUser('owner', { phone: null });
    const owner = await loginAs(ctx.app, 'owner');
    expect((await owner.get(url)).status).toBe(200);
  });

  it('404s for missing files and directories, and never traverses', async () => {
    const { agent } = await eligibleMember(ctx.app, 'Aarav');
    expect((await agent.get('/media/u/post/nope.webp')).status).toBe(404);
    expect((await agent.get('/media/u/post/')).status).toBe(404);
    expect((await agent.get('/media/u/..%2f..%2fpackage.json')).status).not.toBe(200);
  });
});
