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

  it('refuses OTP_DEV_CODE in production', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: 'production', OTP_DEV_CODE: '123456' })).toThrow(
      /OTP_DEV_CODE/,
    );
  });

  it('allows OTP_DEV_CODE in development and defaults the port', () => {
    const env = loadEnv({ ...base, NODE_ENV: 'development', OTP_DEV_CODE: '123456' });
    expect(env.PORT).toBe(4000);
    expect(env.OTP_DEV_CODE).toBe('123456');
  });

  it('requires a long JWT secret', () => {
    expect(() => loadEnv({ JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
  });
});
