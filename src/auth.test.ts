import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { AuditLog } from './models/audit-log';
import { User } from './models/user';
import {
  PHONES,
  TEST_PASSWORD,
  createUser,
  csrfToken,
  emailFor,
  login,
  loginAs,
} from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';

const app = createApp({ env: testEnv() });
const GENERIC = 'Invalid email or password';

beforeAll(async () => {
  await connectTestDb();
  await User.syncIndexes(); // the duplicate-phone test needs the unique index built, not building
});
afterAll(closeTestDb);
beforeEach(async () => {
  await User.deleteMany({});
  await AuditLog.deleteMany({});
});

const cookieList = (res: request.Response) => res.headers['set-cookie'] as unknown as string[];

describe('login and session cookie', () => {
  it('sets an httpOnly, SameSite=Lax, 7 day boss_session cookie and returns the session', async () => {
    await createUser('member', { firstName: 'Asha' });
    const res = await login(request.agent(app), emailFor('member'));
    expect(res.status).toBe(200);
    const cookie = cookieList(res).find((c) => c.startsWith('boss_session='))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Max-Age=604800/);
    expect(cookie).not.toMatch(/Secure/i);
    expect(cookieList(res).some((c) => c.startsWith('csrf='))).toBe(true);
    expect(res.body).toEqual({
      user: {
        id: expect.any(String),
        firstName: 'Asha',
        email: 'member@boss.test',
        phone: '+919000000004',
        avatarUrl: null,
        gym: null,
        role: 'member',
      },
      mustChangePassword: false,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2/);
  });

  it('accepts the email in any case and with spaces', async () => {
    await createUser('member');
    const res = await login(request.agent(app), `  ${emailFor('member').toUpperCase()} `);
    expect(res.status).toBe(200);
  });

  it('marks the cookie Secure in production', async () => {
    await createUser('member');
    const prodApp = createApp({ env: testEnv({ NODE_ENV: 'production' }) });
    const res = await request(prodApp)
      .post('/api/auth/login')
      .set('Cookie', 'csrf=t')
      .set('X-CSRF-Token', 't')
      .send({ email: emailFor('member'), password: TEST_PASSWORD });
    expect(cookieList(res).find((c) => c.startsWith('boss_session='))).toMatch(/Secure/);
  });

  it('gives the same 401 for wrong password, unknown email and suspended user', async () => {
    await createUser('member');
    await createUser('trainer', { status: 'suspended' });
    const attempts = [
      [emailFor('member'), 'wrong-password-1'],
      ['nobody@boss.test', TEST_PASSWORD],
      [emailFor('trainer'), TEST_PASSWORD],
    ] as const;
    for (const [email, password] of attempts) {
      const res = await login(request.agent(app), email, password);
      expect(res.status).toBe(401);
      expect(res.body.error.message).toBe(GENERIC);
      expect(cookieList(res) ?? []).not.toEqual(
        expect.arrayContaining([expect.stringMatching(/^boss_session=/)]),
      );
    }
  });

  it('rejects malformed bodies with 400', async () => {
    const agent = request.agent(app);
    const token = await csrfToken(agent);
    const res = await agent.post('/api/auth/login').set('X-CSRF-Token', token).send({ email: 'x' });
    expect(res.status).toBe(400);
  });

  it('requires a CSRF token on login', async () => {
    await createUser('member');
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: emailFor('member'), password: TEST_PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('csrf');
  });

  it('rate limits to 10 failed attempts per IP and email, then 429', async () => {
    await createUser('member');
    const email = 'limited@boss.test';
    const agent = request.agent(app);
    for (let i = 0; i < 10; i++) {
      expect((await login(agent, email, 'wrong-password-1')).status).toBe(401);
    }
    const res = await login(agent, email, 'wrong-password-1');
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('rate_limited');
    // Another email from the same IP is unaffected.
    expect((await login(agent, emailFor('member'))).status).toBe(200);
  });
});

describe('/me and logout', () => {
  it('returns the user with their own email and phone', async () => {
    await createUser('member', { firstName: 'Asha' });
    const agent = await loginAs(app, 'member');
    const res = await agent.get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.user).sort()).toEqual([
      'avatarUrl',
      'email',
      'firstName',
      'gym',
      'id',
      'phone',
      'role',
    ]);
    expect(res.body.user.email).toBe('member@boss.test');
    expect(res.body.user.phone).toBe('+919000000004'); // their own, nobody else's
    expect(res.body.mustChangePassword).toBe(false);
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2/);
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

describe('mustChangePassword gating and change-password', () => {
  const NEW = 'a-brand-new-passphrase';

  it('allows only me, change-password and logout until the password is changed', async () => {
    await createUser('owner');
    await createUser('member', { mustChangePassword: true });
    const agent = await loginAs(app, 'member');
    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.mustChangePassword).toBe(true);
    const blocked = await agent.get('/api/_rbac/owner-only');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('password_change_required');
  });

  it('changes the password, clears the flag, revokes the old session and issues a new one', async () => {
    const user = await createUser('member', { mustChangePassword: true });
    const oldAgent = await loginAs(app, 'member');
    const agent = await loginAs(app, 'member');
    const token = await csrfToken(agent);
    const res = await agent
      .post('/api/auth/change-password')
      .set('X-CSRF-Token', token)
      .send({ currentPassword: TEST_PASSWORD, newPassword: NEW });
    expect(res.status).toBe(200);
    expect(res.body.mustChangePassword).toBe(false);
    expect(cookieList(res).some((c) => c.startsWith('boss_session='))).toBe(true);

    // Fresh cookie works; the earlier session (older tokenVersion) is dead.
    expect((await agent.get('/api/auth/me')).body.mustChangePassword).toBe(false);
    expect((await oldAgent.get('/api/auth/me')).status).toBe(401);
    expect((await User.findById(user.id))!.tokenVersion).toBe(1);

    // Old password no longer works, new one does.
    expect((await login(request.agent(app), emailFor('member'))).status).toBe(401);
    expect((await login(request.agent(app), emailFor('member'), NEW)).status).toBe(200);

    const entries = await AuditLog.find({ action: 'user.change_password' }).lean();
    expect(entries).toHaveLength(1);
    expect(JSON.stringify(entries)).not.toContain(NEW);
    expect(JSON.stringify(entries)).not.toContain(TEST_PASSWORD);
  });

  it('rejects wrong current, short, same-as-current and email-as-password', async () => {
    await createUser('member');
    const agent = await loginAs(app, 'member');
    const token = await csrfToken(agent);
    const send = (body: object) =>
      agent.post('/api/auth/change-password').set('X-CSRF-Token', token).send(body);
    expect((await send({ currentPassword: 'nope-nope-nope', newPassword: NEW })).status).toBe(400);
    expect((await send({ currentPassword: TEST_PASSWORD, newPassword: 'short' })).status).toBe(400);
    expect(
      (await send({ currentPassword: TEST_PASSWORD, newPassword: TEST_PASSWORD })).status,
    ).toBe(400);
    expect(
      (await send({ currentPassword: TEST_PASSWORD, newPassword: emailFor('member') })).status,
    ).toBe(400);
    expect((await User.findOne({}))!.tokenVersion).toBe(0);
  });

  it('requires a session and a CSRF token', async () => {
    const res = await request(app)
      .post('/api/auth/change-password')
      .send({ currentPassword: 'x', newPassword: NEW });
    expect(res.status).toBe(403);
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

  it('rejects a session whose tokenVersion is stale', async () => {
    const user = await createUser('trainer');
    const agent = await loginAs(app, 'trainer');
    await User.updateOne({ _id: user._id }, { $inc: { tokenVersion: 1 } });
    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });

  it('never selects phone or passwordHash by default', async () => {
    await createUser('member');
    const user = await User.findOne({});
    expect(user!.phone).toBeUndefined();
    expect(user!.passwordHash).toBeUndefined();
    expect(JSON.stringify(user)).not.toContain('9000000004');
  });
});

describe('PATCH /auth/me (own phone)', () => {
  const patch = async (agent: Awaited<ReturnType<typeof loginAs>>, body: object) =>
    agent
      .patch('/api/auth/me')
      .set('X-CSRF-Token', await csrfToken(agent))
      .send(body);

  it('sets the phone, returns the session and audits it masked', async () => {
    await createUser('member', { phone: null });
    const agent = await loginAs(app, 'member');
    expect((await agent.get('/api/auth/me')).body.user.phone).toBeNull();
    const res = await patch(agent, { phone: '+919876543210' });
    expect(res.status).toBe(200);
    expect(res.body.user.phone).toBe('+919876543210');
    expect((await agent.get('/api/auth/me')).body.user.phone).toBe('+919876543210');
    const entry = await AuditLog.findOne({ action: 'user.update_phone' }).lean();
    expect(JSON.stringify(entry)).not.toContain('98765');
    expect(JSON.stringify(entry)).toContain('3210');
  });

  it('rejects invalid numbers with 400 and duplicates with 409', async () => {
    await createUser('member', { phone: null });
    await createUser('trainer'); // PHONES.trainer
    const agent = await loginAs(app, 'member');
    expect((await patch(agent, { phone: '12345' })).status).toBe(400);
    expect((await patch(agent, {})).status).toBe(400);
    const dup = await patch(agent, { phone: PHONES.trainer });
    expect(dup.status).toBe(409);
    expect(dup.body.error.message).toMatch(/already in use/);
  });

  it('needs a session and a CSRF token', async () => {
    await createUser('member');
    expect((await request(app).patch('/api/auth/me').send({ phone: '+919876543210' })).status).toBe(
      403,
    );
    const agent = await loginAs(app, 'member');
    expect((await agent.patch('/api/auth/me').send({ phone: '+919876543210' })).status).toBe(403);
  });
});
