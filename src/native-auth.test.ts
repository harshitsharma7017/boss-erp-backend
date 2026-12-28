import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { User } from './models/user';
import { TEST_PASSWORD, createUser, emailFor, loginAs } from './test/auth-helpers';
import { feedApp } from './test/feed-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';

let ctx: Awaited<ReturnType<typeof feedApp>>;
const env = testEnv();
const NATIVE = { 'X-Boss-Client': 'native' };

beforeAll(async () => {
  await connectTestDb();
  ctx = await feedApp();
});
afterAll(async () => {
  await ctx.cleanup();
  await closeTestDb();
});
beforeEach(async () => {
  await User.deleteMany({});
});

const nativeLogin = (email = emailFor('member'), password = TEST_PASSWORD) =>
  request(ctx.app).post('/api/auth/login').set(NATIVE).send({ email, password });
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('native sessions (NAT-01)', () => {
  it('returns the session token in the body and sets no cookie, with no CSRF step', async () => {
    await createUser('member', { firstName: 'Asha' });
    const res = await nativeLogin();
    expect(res.status).toBe(200);
    expect(res.body.token).toEqual(expect.any(String));
    expect(res.body.user.firstName).toBe('Asha');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('accepts the token as a bearer on authenticated routes', async () => {
    await createUser('member', { firstName: 'Asha' });
    const { token } = (await nativeLogin()).body;
    const me = await request(ctx.app).get('/api/auth/me').set(bearer(token));
    expect(me.status).toBe(200);
    expect(me.body.user.firstName).toBe('Asha');
    expect(me.body.token).toBeUndefined();
    expect((await request(ctx.app).get('/api/auth/me')).status).toBe(401);
    expect(
      (
        await request(ctx.app)
          .get('/api/auth/me')
          .set(bearer('x'.repeat(40)))
      ).status,
    ).toBe(401);
  });

  it('never gives the web app a token', async () => {
    await createUser('member');
    const agent = await loginAs(ctx.app, 'member');
    const me = await agent.get('/api/auth/me');
    expect(me.body.token).toBeUndefined();
  });

  it('stops working after a password change, and the change returns a new token', async () => {
    await createUser('member');
    const { token } = (await nativeLogin()).body;
    const changed = await request(ctx.app)
      .post('/api/auth/change-password')
      .set(NATIVE)
      .set(bearer(token))
      .send({ currentPassword: TEST_PASSWORD, newPassword: 'a-brand-new-passphrase-2027' });
    expect(changed.status).toBe(200);
    expect(changed.body.token).toEqual(expect.any(String));
    expect(changed.headers['set-cookie']).toBeUndefined();
    expect((await request(ctx.app).get('/api/auth/me').set(bearer(token))).status).toBe(401);
    expect(
      (await request(ctx.app).get('/api/auth/me').set(bearer(changed.body.token))).status,
    ).toBe(200);
  });

  it('stops working when the user is suspended', async () => {
    const user = await createUser('member');
    const { token } = (await nativeLogin()).body;
    await User.updateOne({ _id: user._id }, { status: 'suspended', $inc: { tokenVersion: 1 } });
    expect((await request(ctx.app).get('/api/auth/me').set(bearer(token))).status).toBe(401);
  });
});

describe('CSRF for native requests (NAT-02)', () => {
  it('lets a bearer write through without the CSRF header', async () => {
    await createUser('member');
    const { token } = (await nativeLogin()).body;
    const res = await request(ctx.app)
      .put('/api/push/devices')
      .set(bearer(token))
      .send({ platform: 'android', token: 'fcm-token-0123456789abcdef' });
    expect(res.status).toBe(200);
  });

  it('still refuses a cookie session without the CSRF header, even with the native header', async () => {
    await createUser('member');
    const agent = await loginAs(ctx.app, 'member');
    const res = await agent
      .put('/api/push/devices')
      .set(NATIVE)
      .send({ platform: 'android', token: 'fcm-token-0123456789abcdef' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('csrf');
  });

  it('still refuses a plain cross-site login without the CSRF token', async () => {
    await createUser('member');
    const res = await request(ctx.app)
      .post('/api/auth/login')
      .send({ email: emailFor('member'), password: TEST_PASSWORD });
    expect(res.status).toBe(403);
  });

  it('answers CORS preflights from the app origins with the bearer headers', async () => {
    for (const origin of ['capacitor://localhost', 'https://localhost']) {
      const res = await request(ctx.app)
        .options('/api/auth/login')
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'authorization,x-boss-client,content-type');
      expect(res.headers['access-control-allow-origin']).toBe(origin);
      expect(res.headers['access-control-allow-headers']).toMatch(/Authorization/);
      expect(res.headers['access-control-allow-headers']).toMatch(/X-Boss-Client/);
    }
    const other = await request(ctx.app)
      .options('/api/auth/login')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST');
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('media token (NAT-03)', () => {
  const file = 'post/native-test.webp';
  beforeAll(async () => {
    await mkdir(path.join(ctx.dir, 'post'), { recursive: true });
    await writeFile(path.join(ctx.dir, file), Buffer.from('RIFF0000WEBP'));
  });

  it('opens stored images with a media token, and nothing else', async () => {
    await createUser('member');
    const { token } = (await nativeLogin()).body;
    const mt = await request(ctx.app).get('/api/auth/media-token').set(bearer(token));
    expect(mt.status).toBe(200);
    expect(mt.headers['cache-control']).toBe('no-store');
    expect(Date.parse(mt.body.expiresAt) - Date.now()).toBeGreaterThan(23 * 3600 * 1000);

    const get = (q: string) => request(ctx.app).get(`/media/u/${file}${q}`);
    expect((await get(`?mt=${mt.body.token}`)).status).toBe(200);
    expect((await get('')).status).toBe(401);
    expect((await get('?mt=forged.token.value')).status).toBe(401);
    // a session token is not a media token, and a media token is not a session
    expect((await get(`?mt=${token}`)).status).toBe(401);
    expect((await request(ctx.app).get('/api/auth/me').set(bearer(mt.body.token))).status).toBe(
      401,
    );
  });

  it('refuses an expired media token', async () => {
    const user = await createUser('member');
    const expired = await new SignJWT({ typ: 'media' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(String(user._id))
      .setIssuedAt(Math.floor(Date.now() / 1000) - 7200)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(new TextEncoder().encode(env.JWT_SECRET));
    expect((await request(ctx.app).get(`/media/u/${file}?mt=${expired}`)).status).toBe(401);
  });

  it('needs a signed-in user to get one', async () => {
    expect((await request(ctx.app).get('/api/auth/media-token')).status).toBe(401);
  });
});
