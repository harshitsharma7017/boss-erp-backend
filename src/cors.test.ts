import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { User } from './models/user';
import { DEV_CODE, PHONES, createUser } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';

const ALLOWED = 'https://app.example.in';
const env = testEnv({
  OTP_DEV_CODE: DEV_CODE,
  WEB_ORIGINS: `${ALLOWED}, http://localhost:5173`,
  COOKIE_DOMAIN: '.example.in',
});
const app = createApp({ env });

beforeAll(async () => {
  await connectTestDb();
  await User.deleteMany({});
  await createUser('member');
});
afterAll(closeTestDb);

describe('CORS allowlist', () => {
  it('echoes a listed origin with credentials', async () => {
    const res = await request(app).get('/api/health').set('Origin', ALLOWED);
    expect(res.headers['access-control-allow-origin']).toBe(ALLOWED);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('answers a preflight with X-CSRF-Token allowed', async () => {
    const res = await request(app)
      .options('/api/auth/logout')
      .set('Origin', ALLOWED)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,x-csrf-token');
    expect(res.status).toBeLessThan(300);
    expect(res.headers['access-control-allow-origin']).toBe(ALLOWED);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers['access-control-allow-headers']?.toLowerCase()).toContain('x-csrf-token');
    expect(res.headers['access-control-allow-headers']?.toLowerCase()).toContain('content-type');
  });

  it('sends no CORS headers to an unlisted origin', async () => {
    const res = await request(app).get('/api/health').set('Origin', 'https://evil.example.com');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
    const pre = await request(app)
      .options('/api/auth/logout')
      .set('Origin', 'https://evil.example.com')
      .set('Access-Control-Request-Method', 'POST');
    expect(pre.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('cookie domain and secure flag', () => {
  const cookies = async (a: typeof app) => {
    const res = await request(a)
      .post('/api/auth/otp/verify')
      .send({ phone: PHONES.member, code: DEV_CODE });
    return res.headers['set-cookie'] as unknown as string[];
  };

  it('sets Domain on the session and csrf cookies when COOKIE_DOMAIN is configured', async () => {
    const list = await cookies(app);
    expect(list).toHaveLength(2);
    for (const c of list) expect(c).toMatch(/Domain=\.example\.in/i);
    expect(list.find((c) => c.startsWith('boss_session='))).toMatch(/HttpOnly/i);
    expect(list.find((c) => c.startsWith('csrf='))).not.toMatch(/HttpOnly/i);
    for (const c of list) expect(c).toMatch(/SameSite=Lax/i);
  });

  it('is host-only and not Secure by default outside production', async () => {
    const plain = createApp({ env: testEnv({ OTP_DEV_CODE: DEV_CODE }) });
    for (const c of await cookies(plain)) {
      expect(c).not.toMatch(/Domain=/i);
      expect(c).not.toMatch(/Secure/i);
    }
  });

  it('honours COOKIE_SECURE=true', async () => {
    const secure = createApp({ env: testEnv({ OTP_DEV_CODE: DEV_CODE, COOKIE_SECURE: 'true' }) });
    for (const c of await cookies(secure)) expect(c).toMatch(/Secure/i);
  });

  it('defaults COOKIE_SECURE to true in production', () => {
    expect(testEnv({ NODE_ENV: 'production' }).COOKIE_SECURE).toBe(true);
    expect(testEnv().COOKIE_SECURE).toBe(false);
  });
});
