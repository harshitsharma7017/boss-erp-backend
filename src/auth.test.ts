import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import type { OtpSender } from './lib/otp-sender';
import { User } from './models/user';
import { Otp } from './models/otp';
import { assertNoPhone } from './test/assert-no-phone';
import { DEV_CODE, PHONES, createUser, csrfToken, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';

const sent: { phone: string; code: string }[] = [];
const otpSender: OtpSender = { send: async (phone, code) => void sent.push({ phone, code }) };
const app = createApp({ env: testEnv({ OTP_DEV_CODE: DEV_CODE }), otpSender });

beforeAll(connectTestDb);
afterAll(closeTestDb);
beforeEach(async () => {
  await User.deleteMany({});
  await Otp.deleteMany({});
  sent.length = 0;
});

describe('login and session cookie', () => {
  it('sets an httpOnly, SameSite=Lax, 7 day boss_session cookie', async () => {
    await createUser('member');
    const res = await request(app)
      .post('/api/auth/otp/verify')
      .send({ phone: PHONES.member, code: DEV_CODE });
    expect(res.status).toBe(200);
    const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('boss_session='),
    )!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Max-Age=604800/);
    expect(cookie).not.toMatch(/Secure/i);
    assertNoPhone(res.body);
  });

  it('marks the cookie Secure in production', async () => {
    await createUser('member');
    const prodApp = createApp({ env: testEnv({ NODE_ENV: 'production' }), otpSender });
    await request(prodApp).post('/api/auth/otp/request').send({ phone: PHONES.member });
    const res = await request(prodApp)
      .post('/api/auth/otp/verify')
      .send({ phone: PHONES.member, code: sent[0]!.code });
    expect((res.headers['set-cookie'] as unknown as string[])[0]).toMatch(/Secure/);
  });

  it('refuses the dev code in production and unknown phones everywhere', async () => {
    await createUser('member');
    const prodApp = createApp({ env: testEnv({ NODE_ENV: 'production' }), otpSender });
    const res = await request(prodApp)
      .post('/api/auth/otp/verify')
      .send({ phone: PHONES.member, code: DEV_CODE });
    expect(res.status).toBe(401);
    const unknown = await request(app)
      .post('/api/auth/otp/verify')
      .send({ phone: PHONES.owner, code: DEV_CODE });
    expect(unknown.status).toBe(401);
  });

  it('does not reveal whether a phone exists on otp/request', async () => {
    const res = await request(app).post('/api/auth/otp/request').send({ phone: PHONES.owner });
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(0);
  });

  it('rejects invalid phone format', async () => {
    const res = await request(app).post('/api/auth/otp/request').send({ phone: '123' });
    expect(res.status).toBe(400);
  });

  it('stores only a hash of the code', async () => {
    await createUser('member');
    await request(app).post('/api/auth/otp/request').send({ phone: PHONES.member });
    const otp = await Otp.findOne({ phone: PHONES.member });
    expect(otp!.codeHash).not.toContain(sent[0]!.code);
    expect(otp!.codeHash).toHaveLength(64);
  });

  it('locks out after 5 wrong codes: the 6th attempt fails even with the right code', async () => {
    await createUser('member');
    await request(app).post('/api/auth/otp/request').send({ phone: PHONES.member });
    const right = sent[0]!.code;
    const wrong = right === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      const res = await request(app)
        .post('/api/auth/otp/verify')
        .send({ phone: PHONES.member, code: wrong });
      expect(res.status).toBe(401);
    }
    const sixth = await request(app)
      .post('/api/auth/otp/verify')
      .send({ phone: PHONES.member, code: right });
    expect(sixth.status).toBe(401);
  });

  it('accepts the real code once and burns it', async () => {
    await createUser('member');
    await request(app).post('/api/auth/otp/request').send({ phone: PHONES.member });
    const code = sent[0]!.code;
    const ok = await request(app).post('/api/auth/otp/verify').send({ phone: PHONES.member, code });
    expect(ok.status).toBe(200);
    const again = await request(app)
      .post('/api/auth/otp/verify')
      .send({ phone: PHONES.member, code });
    expect(again.status).toBe(401);
  });
});

describe('/me and logout', () => {
  it('returns the public user only, with no phone', async () => {
    await createUser('member', { firstName: 'Asha' });
    const agent = await loginAs(app, 'member');
    const res = await agent.get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.user).sort()).toEqual(['firstName', 'id', 'role']);
    assertNoPhone(res.body);
  });

  it('401 without a cookie', async () => {
    expect((await request(app).get('/api/auth/me')).status).toBe(401);
  });

  it('logout clears the cookie', async () => {
    await createUser('member');
    const agent = await loginAs(app, 'member');
    const token = await csrfToken(agent);
    await agent.post('/api/auth/logout').set('X-CSRF-Token', token).expect(200);
    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });
});

describe('RBAC and suspension', () => {
  it('owner passes the owner-only probe; trainer, admin and member get 403', async () => {
    for (const role of ['owner', 'admin', 'trainer', 'member'] as const) await createUser(role);
    expect((await (await loginAs(app, 'owner')).get('/api/_rbac/owner-only')).status).toBe(200);
    for (const role of ['admin', 'trainer', 'member'] as const) {
      const res = await (await loginAs(app, role)).get('/api/_rbac/owner-only');
      expect(res.status).toBe(403);
    }
  });

  it('unauthenticated requests to the probe get 401', async () => {
    expect((await request(app).get('/api/_rbac/owner-only')).status).toBe(401);
  });

  it('rejects an already-issued session once the user is suspended, with a generic message', async () => {
    const user = await createUser('trainer');
    const agent = await loginAs(app, 'trainer');
    await agent.get('/api/auth/me').expect(200);
    await User.updateOne({ _id: user._id }, { status: 'suspended' });
    const res = await agent.get('/api/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error.message).toBe('Not authenticated');
  });

  it('suspended users cannot log in', async () => {
    await createUser('trainer', { status: 'suspended' });
    const res = await request(app)
      .post('/api/auth/otp/verify')
      .send({ phone: PHONES.trainer, code: DEV_CODE });
    expect(res.status).toBe(401);
  });

  it('never selects phone by default', async () => {
    await createUser('member');
    const user = await User.findOne({});
    expect(user!.phone).toBeUndefined();
    expect(JSON.stringify(user)).not.toContain('9000000004');
  });
});
