import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { AuditLog } from './models/audit-log';
import { User } from './models/user';
import {
  createUser,
  csrfToken,
  emailFor,
  login,
  loginAs,
  PHONES,
  type TestRole,
} from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';

const app = createApp({ env: testEnv() });
type Agent = Awaited<ReturnType<typeof loginAs>>;

beforeAll(async () => {
  await connectTestDb();
  await User.syncIndexes(); // the duplicate-phone test needs the unique index built, not building
});
afterAll(closeTestDb);
beforeEach(async () => {
  await User.deleteMany({});
  await AuditLog.deleteMany({});
  for (const role of ['owner', 'admin', 'trainer', 'member'] as const) await createUser(role);
});

async function post(agent: Agent, url: string, body: object = {}) {
  return agent
    .post(url)
    .set('X-CSRF-Token', await csrfToken(agent))
    .send(body);
}
let phoneSeq = 0;
const newUser = (role: string, email = 'new@boss.test') => ({
  email,
  firstName: 'Nia',
  role,
  phone: `+91980000${String(1000 + phoneSeq++)}`,
});
const idOf = async (role: TestRole) => (await User.findOne({ role }))!.id as string;

describe('GET /users', () => {
  it('lists users for owner and admin without hashes; phones follow who they manage', async () => {
    const phones = async (role: 'owner' | 'admin') => {
      const res = await (await loginAs(app, role)).get('/api/users');
      expect(res.status).toBe(200);
      expect(res.body.users).toHaveLength(4);
      expect(Object.keys(res.body.users[0]).sort()).toEqual(
        [
          'createdAt',
          'email',
          'firstName',
          'id',
          'memberDetails',
          'mustChangePassword',
          'phone',
          'role',
          'status',
        ].sort(),
      );
      return Object.fromEntries(
        res.body.users.map((u: { role: string; phone: string }) => [u.role, u.phone]),
      );
    };
    // Owner sees everyone; admin sees trainer, member and self, but not the owner.
    expect(await phones('owner')).toEqual(PHONES);
    expect(await phones('admin')).toEqual({ ...PHONES, owner: null });
    for (const role of ['owner', 'admin'] as const) {
      const res = await (await loginAs(app, role)).get('/api/users');
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2|tokenVersion/);
    }
  });

  it('trainer and member never read another user phone from any user endpoint', async () => {
    for (const role of ['trainer', 'member'] as const) {
      const agent = await loginAs(app, role);
      expect((await agent.get('/api/users')).status).toBe(403);
      const me = await agent.get('/api/auth/me');
      expect(JSON.stringify(me.body)).not.toMatch(/\+919000000001|\+919000000002/);
      const others = Object.entries(PHONES)
        .filter(([r]) => r !== role)
        .map(([, p]) => p);
      for (const p of others) expect(JSON.stringify(me.body)).not.toContain(p);
    }
  });

  it('403 for trainer and member, 401 when signed out', async () => {
    for (const role of ['trainer', 'member'] as const) {
      expect((await (await loginAs(app, role)).get('/api/users')).status).toBe(403);
    }
    expect((await request(app).get('/api/users')).status).toBe(401);
  });
});

describe('POST /users', () => {
  it('owner creates admin, trainer and member; admin creates trainer and member', async () => {
    const owner = await loginAs(app, 'owner');
    const admin = await loginAs(app, 'admin');
    let n = 0;
    for (const [agent, roles] of [
      [owner, ['admin', 'trainer', 'member']],
      [admin, ['trainer', 'member']],
    ] as const) {
      for (const role of roles) {
        const res = await post(agent, '/api/users', newUser(role, `u${n++}@boss.test`));
        expect(res.status).toBe(201);
        expect(res.body.user.role).toBe(role);
        expect(res.body.user.mustChangePassword).toBe(true);
      }
    }
  });

  it('admin cannot create an admin; nobody can create an owner; trainer and member get 403', async () => {
    const admin = await loginAs(app, 'admin');
    expect((await post(admin, '/api/users', newUser('admin'))).status).toBe(403);
    for (const role of ['owner', 'admin'] as const) {
      expect((await post(admin, '/api/users', newUser('owner'))).status).toBe(400);
      expect((await post(await loginAs(app, role), '/api/users', newUser('owner'))).status).toBe(
        400,
      );
    }
    for (const role of ['trainer', 'member'] as const) {
      const res = await post(await loginAs(app, role), '/api/users', newUser('member'));
      expect(res.status).toBe(403);
    }
    expect(await User.countDocuments({ email: 'new@boss.test' })).toBe(0);
  });

  it('returns a 14 char temporary password once; it is stored only as a hash and works once', async () => {
    const owner = await loginAs(app, 'owner');
    const res = await post(owner, '/api/users', newUser('member'));
    expect(res.status).toBe(201);
    const { temporaryPassword, user } = res.body;
    expect(temporaryPassword).toMatch(/^[A-Za-z0-9]{14}$/);
    expect(JSON.stringify(user)).not.toContain(temporaryPassword);

    const stored = (await User.findById(user.id).select('+passwordHash'))!;
    expect(stored.passwordHash).toMatch(/^\$argon2id\$/);
    expect(stored.passwordHash).not.toContain(temporaryPassword);
    expect(stored.mustChangePassword).toBe(true);

    // Never repeated by the list.
    const list = await owner.get('/api/users');
    expect(JSON.stringify(list.body)).not.toContain(temporaryPassword);

    // The new member signs in with it and is forced to change it.
    const agent = request.agent(app);
    const loggedIn = await login(agent, 'new@boss.test', temporaryPassword);
    expect(loggedIn.status).toBe(200);
    expect(loggedIn.body.mustChangePassword).toBe(true);
    const blocked = await agent.get('/api/_rbac/owner-only');
    expect(blocked.body.error.code).toBe('password_change_required');
  });

  it('rejects duplicate email with 409 and invalid input with 400', async () => {
    const owner = await loginAs(app, 'owner');
    expect((await post(owner, '/api/users', newUser('member', emailFor('member')))).status).toBe(
      409,
    );
    expect((await post(owner, '/api/users', { ...newUser('member'), email: 'bad' })).status).toBe(
      400,
    );
    expect((await post(owner, '/api/users', { ...newUser('member'), phone: '123' })).status).toBe(
      400,
    );
  });

  it('rejects a missing phone and a duplicate phone', async () => {
    const owner = await loginAs(app, 'owner');
    const { phone: _p, ...noPhone } = newUser('member');
    expect((await post(owner, '/api/users', noPhone)).status).toBe(400);
    const dup = { ...newUser('member', 'dup@boss.test'), phone: PHONES.member };
    expect((await post(owner, '/api/users', dup)).status).toBe(409);
  });

  it('requires a CSRF token', async () => {
    const owner = await loginAs(app, 'owner');
    expect((await owner.post('/api/users').send(newUser('member'))).status).toBe(403);
  });
});

describe('reset, suspend, activate', () => {
  it('reset returns a new temporary password, forces a change and revokes sessions', async () => {
    const owner = await loginAs(app, 'owner');
    const memberAgent = await loginAs(app, 'member');
    const res = await post(owner, `/api/users/${await idOf('member')}/reset-password`);
    expect(res.status).toBe(200);
    expect(res.body.temporaryPassword).toMatch(/^[A-Za-z0-9]{14}$/);
    expect((await memberAgent.get('/api/auth/me')).status).toBe(401);
    const again = await login(request.agent(app), emailFor('member'), res.body.temporaryPassword);
    expect(again.status).toBe(200);
    expect(again.body.mustChangePassword).toBe(true);
  });

  it('suspend revokes the session and blocks login; activate restores login', async () => {
    const admin = await loginAs(app, 'admin');
    const trainerAgent = await loginAs(app, 'trainer');
    const id = await idOf('trainer');
    const res = await post(admin, `/api/users/${id}/suspend`);
    expect(res.status).toBe(200);
    expect(res.body.user.status).toBe('suspended');
    expect((await trainerAgent.get('/api/auth/me')).status).toBe(401);
    expect((await login(request.agent(app), emailFor('trainer'))).status).toBe(401);
    expect((await post(admin, `/api/users/${id}/activate`)).body.user.status).toBe('active');
    expect((await login(request.agent(app), emailFor('trainer'))).status).toBe(200);
  });

  it('role limits: admin cannot touch admin or owner; owner cannot touch owner; owner can reset admin', async () => {
    const owner = await loginAs(app, 'owner');
    const admin = await loginAs(app, 'admin');
    for (const action of ['reset-password', 'suspend', 'activate']) {
      expect((await post(admin, `/api/users/${await idOf('admin')}/${action}`)).status).toBe(403);
      expect((await post(admin, `/api/users/${await idOf('owner')}/${action}`)).status).toBe(403);
      expect((await post(owner, `/api/users/${await idOf('owner')}/${action}`)).status).toBe(403);
    }
    expect((await post(owner, `/api/users/${await idOf('admin')}/reset-password`)).status).toBe(
      200,
    );
  });

  it('trainer and member get 403; unknown or malformed ids give 404', async () => {
    const id = await idOf('member');
    for (const role of ['trainer', 'member'] as const) {
      const res = await post(await loginAs(app, role), `/api/users/${id}/suspend`);
      expect(res.status).toBe(403);
    }
    const owner = await loginAs(app, 'owner');
    expect((await post(owner, '/api/users/not-an-id/suspend')).status).toBe(404);
    expect((await post(owner, '/api/users/64b64b64b64b64b64b64b64b/suspend')).status).toBe(404);
  });
});

describe('audit log', () => {
  it('records create, reset, suspend and activate without any secret', async () => {
    const owner = await loginAs(app, 'owner');
    const created = await post(owner, '/api/users', newUser('member'));
    const reset = await post(owner, `/api/users/${created.body.user.id}/reset-password`);
    await post(owner, `/api/users/${created.body.user.id}/suspend`);
    await post(owner, `/api/users/${created.body.user.id}/activate`);

    const entries = await AuditLog.find({}).sort({ at: 1 }).lean();
    expect(entries.map((e) => e.action)).toEqual([
      'user.create',
      'user.reset_password',
      'user.suspend',
      'user.activate',
    ]);
    const text = JSON.stringify(entries);
    expect(text).not.toContain(created.body.temporaryPassword);
    expect(text).not.toContain(reset.body.temporaryPassword);
    expect(text).not.toMatch(/argon2|passwordHash|"password"/i);
    expect(String(entries[0]!.actorId)).toBe(await idOf('owner'));
  });
});
