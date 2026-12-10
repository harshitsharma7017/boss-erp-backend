import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { User } from './models/user';
import { DEV_CODE, PHONES, createUser, csrfToken, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';

const app = createApp({ env: testEnv({ OTP_DEV_CODE: DEV_CODE }) });

beforeAll(async () => {
  await connectTestDb();
  await User.deleteMany({});
  await createUser('member');
});
afterAll(closeTestDb);

describe('CSRF double submit', () => {
  it('GET /api/auth/csrf sets a readable (non-HttpOnly) csrf cookie and returns the token', async () => {
    const res = await request(app).get('/api/auth/csrf');
    const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('csrf='),
    )!;
    expect(cookie).not.toMatch(/HttpOnly/i);
    expect(cookie).toContain(res.body.csrfToken);
  });

  it('login also sets the csrf cookie', async () => {
    const res = await request(app)
      .post('/api/auth/otp/verify')
      .send({ phone: PHONES.member, code: DEV_CODE });
    const names = (res.headers['set-cookie'] as unknown as string[]).map((c) => c.split('=')[0]);
    expect(names).toEqual(expect.arrayContaining(['boss_session', 'csrf']));
  });

  it('exempts otp/request and otp/verify (no session yet)', async () => {
    const res = await request(app).post('/api/auth/otp/request').send({ phone: PHONES.member });
    expect(res.status).toBe(200);
  });

  it('rejects state-changing requests without the header', async () => {
    const agent = await loginAs(app, 'member');
    const res = await agent.post('/api/auth/logout');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('csrf');
  });

  it('rejects a mismatched token', async () => {
    const agent = await loginAs(app, 'member');
    await csrfToken(agent);
    const res = await agent.post('/api/auth/logout').set('X-CSRF-Token', 'wrong');
    expect(res.status).toBe(403);
  });

  it('rejects a header with no cookie', async () => {
    const res = await request(app).post('/api/auth/logout').set('X-CSRF-Token', 'abc');
    expect(res.status).toBe(403);
  });

  it('accepts a matching token, and GET needs none', async () => {
    const agent = await loginAs(app, 'member');
    await agent.get('/api/auth/me').expect(200);
    const token = await csrfToken(agent);
    await agent.post('/api/auth/logout').set('X-CSRF-Token', token).expect(200);
  });
});
