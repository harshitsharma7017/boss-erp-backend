import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { loadEnv } from './config/env';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';

describe('GET /api/health', () => {
  const app = createApp({ env: testEnv() });
  afterAll(closeTestDb);

  it('reports db down before connecting', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'down' });
  });

  it('reports db up once connected', async () => {
    await connectTestDb();
    const res = await request(app).get('/api/health');
    expect(res.body).toEqual({ status: 'ok', db: 'up' });
  });

  it('returns JSON 404 for unknown routes', async () => {
    const res = await request(app).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
  });
});

describe('env', () => {
  const base = { JWT_SECRET: 'x'.repeat(32) };

  it('defaults the port and leaves SEED_PASSWORD optional', () => {
    const env = loadEnv({ ...base, NODE_ENV: 'development' });
    expect(env.PORT).toBe(4000);
    expect(env.SEED_PASSWORD).toBeUndefined();
  });

  it('requires a long JWT secret', () => {
    expect(() => loadEnv({ JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
  });
});
