import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { User } from '../models/user';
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
    expect(await db.collection('posts').countDocuments()).toBe(120);
    expect(await db.collection('stories').countDocuments()).toBe(10);
    expect(await db.collection('reports').countDocuments()).toBe(2);
    expect(await User.findOne({ role: 'owner' })).toMatchObject({ firstName: 'Boss' });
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
