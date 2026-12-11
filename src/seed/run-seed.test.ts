import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import sharp from 'sharp';
import { Post } from '../models/post';
import { PostLike } from '../models/post-like';
import { Story } from '../models/story';
import { User } from '../models/user';
import { login } from '../test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from '../test/helpers';
import { LocalDiskMediaStore } from '../services/media/local-store';
import { tempMediaDir } from '../test/media-fixtures';
import { runSeed } from './run-seed';

let store: LocalDiskMediaStore;
let cleanup: () => Promise<void>;
beforeAll(async () => {
  await connectTestDb();
  const tmp = await tempMediaDir();
  cleanup = tmp.cleanup;
  store = new LocalDiskMediaStore(tmp.dir, '/media/u');
});
afterAll(async () => {
  await closeTestDb();
  await cleanup();
});

describe('runSeed', () => {
  it('inserts the QA data set and is repeatable', async () => {
    await runSeed(store);
    await runSeed(store);
    const db = mongoose.connection.db!;
    expect(await User.countDocuments()).toBe(13);
    expect(await db.collection('rosterEntries').countDocuments()).toBe(35);
    expect(await db.collection('shiftTypes').countDocuments()).toBe(4);
    expect(await db.collection('coverRules').countDocuments()).toBe(4);
    expect(await db.collection('settings').countDocuments()).toBe(1);
    const idx = await db.collection('rosterEntries').indexes();
    expect(idx.some((i) => i.unique && JSON.stringify(i.key) === '{"trainerId":1,"date":1}')).toBe(
      true,
    );
    expect(await db.collection('posts').countDocuments()).toBe(120);
    expect(await db.collection('stories').countDocuments()).toBe(10);
    expect(await db.collection('reports').countDocuments()).toBe(2);
    expect(await db.collection('channels').countDocuments()).toBe(4);
    expect(await db.collection('media').countDocuments()).toBe(130);
    expect(await db.collection('postLikes').countDocuments()).toBeGreaterThan(100);
    expect(await User.findOne({ role: 'owner' })).toMatchObject({ firstName: 'Boss' });
  });

  it('gives every user a boss.local email and the seed password', async () => {
    await runSeed(store, new Date(), 'Seed-Password-1');
    const emails = (await User.find({}).lean()).map((u) => u.email);
    expect(emails).toEqual(expect.arrayContaining(['owner@boss.local', 'rahul@boss.local']));
    for (const e of emails) expect(e).toMatch(/^[a-z]+@boss\.local$/);
    const app = createApp({ env: testEnv() });
    const res = await login(request.agent(app), 'rahul@boss.local', 'Seed-Password-1');
    expect(res.status).toBe(200);
    expect(res.body.mustChangePassword).toBe(false);
  });

  it('seeds posts and stories with real WebP variants, blurhash and unique files', async () => {
    await runSeed(store);
    const post = (await Post.findOne({}).sort({ createdAt: -1 }).lean())!;
    expect(post.media).toHaveLength(1);
    const m = post.media[0]!;
    expect(m.blurhash.length).toBeGreaterThan(10);
    for (const v of Object.values(m.variants!)) {
      const meta = await sharp(await store.get(v.key)).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.width).toBe(v.width);
    }
    expect(m.variants!.thumb!.key).not.toBe(m.variants!.full!.key);
    const keys = new Set((await Post.find({}).lean()).map((p) => p.media[0]!.variants!.full!.key));
    expect(keys.size).toBe(120);
    const likes = await PostLike.countDocuments();
    const sum = (await Post.find({}).lean()).reduce((a, p) => a + p.likeCount, 0);
    expect(likes).toBe(sum);
    const story = (await Story.findOne({ isChallenge: true }).lean())!;
    expect(story.media.width).toBeGreaterThan(0);
    expect(story.pinned).toBe(true);
    const indexes = await Story.collection.indexes();
    expect(indexes.some((i) => i.expireAfterSeconds === 0)).toBe(true);
  });

  it('serves seed images outside production', async () => {
    const app = createApp({ env: testEnv() });
    const res = await request(app).get('/media/seed/seed-01.svg');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/svg/);
    const prod = createApp({ env: testEnv({ NODE_ENV: 'production' }) });
    expect((await request(prod).get('/media/seed/seed-01.svg')).status).toBe(404);
  });
});
