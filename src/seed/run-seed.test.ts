import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { User } from '../models/user';
import { login } from '../test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from '../test/helpers';
import { runSeed } from './run-seed';

beforeAll(connectTestDb);
afterAll(closeTestDb);

describe('runSeed', () => {
  it('inserts the QA data set and is repeatable', async () => {
    await runSeed('http://localhost:4000/media/seed');
    await runSeed('http://localhost:4000/media/seed');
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
    expect(await User.findOne({ role: 'owner' })).toMatchObject({ firstName: 'Boss' });
  });

  it('gives every user a boss.local email and the seed password', async () => {
    await runSeed('http://localhost:4000/media/seed', new Date(), 'Seed-Password-1');
    const emails = (await User.find({}).lean()).map((u) => u.email);
    expect(emails).toEqual(expect.arrayContaining(['owner@boss.local', 'rahul@boss.local']));
    for (const e of emails) expect(e).toMatch(/^[a-z]+@boss\.local$/);
    const app = createApp({ env: testEnv() });
    const res = await login(request.agent(app), 'rahul@boss.local', 'Seed-Password-1');
    expect(res.status).toBe(200);
    expect(res.body.mustChangePassword).toBe(false);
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
