import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { GYM_HEADER } from './contract';
import {
  currentScope,
  runInGym,
  runSystem,
  setFallbackScope,
  type GymScope,
} from './lib/gym-context';
import { AuditLog } from './models/audit-log';
import { Gym } from './models/gym';
import { User } from './models/user';
import { migrateToGyms } from './services/gyms/migrate';
import { TEST_PASSWORD, createUser, csrfToken, emailFor, login } from './test/auth-helpers';
import { TEST_GYM_ID } from './test/gym-scope';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';

// docs/multi-gym-plan.md: MG-01, MG-04, MG-05, MG-06, MG-11 and the user part of MG-02.
const app = createApp({ env: testEnv() });
const FALLBACK: GymScope = { kind: 'gym', gymId: TEST_GYM_ID };

beforeAll(async () => {
  await connectTestDb();
  await Promise.all([User.syncIndexes(), Gym.syncIndexes()]);
});
afterAll(closeTestDb);
beforeEach(async () => {
  await runSystem(async () => {
    await User.deleteMany({}).exec();
    await Gym.deleteMany({}).exec();
    await AuditLog.deleteMany({}).exec();
  });
});
afterEach(() => setFallbackScope(FALLBACK));

/** Signs in and returns an agent whose writes carry the csrf header, plus an optional gym header. */
async function signIn(email: string, gym?: string) {
  const agent = request.agent(app);
  const res = await login(agent, email, TEST_PASSWORD);
  if (res.status !== 200) throw new Error(`login failed: ${res.status}`);
  const token = await csrfToken(agent);
  const h = (r: request.Test) => {
    r.set('X-CSRF-Token', token);
    return gym ? r.set(GYM_HEADER, gym) : r;
  };
  return {
    agent,
    get: (url: string) => h(agent.get(url)),
    post: (url: string, body: object) => h(agent.post(url)).send(body),
    patch: (url: string, body: object) => h(agent.patch(url)).send(body),
  };
}

/** Two gyms, each with an admin, trainer and member; one owner over both. */
async function twoGyms() {
  return runSystem(async () => {
    const a = await Gym.create({ name: 'BOSS Fitness', code: 'MAIN' });
    const b = await Gym.create({ name: 'BOSS Vadavalli', code: 'VDV' });
    const owner = await runInGym(a.id as string, () => createUser('owner'));
    const inA = await runInGym(a.id as string, async () => ({
      admin: await createUser('admin'),
      trainer: await createUser('trainer'),
      member: await createUser('member'),
    }));
    const inB = await runInGym(b.id as string, async () => ({
      admin: await createUser('admin', { email: 'b.admin@boss.test', phone: '+919100000002' }),
      trainer: await createUser('trainer', { email: 'b.trainer@boss.test', phone: null }),
      member: await createUser('member', { email: 'b.member@boss.test', phone: null }),
    }));
    return { a: a.id as string, b: b.id as string, owner, inA, inB };
  });
}

describe('gym-scoped plugin (MG-06)', () => {
  it('throws unscoped_query when a scoped query runs with no scope at all', async () => {
    setFallbackScope(undefined);
    expect(currentScope()).toBeUndefined();
    await expect(User.find({}).exec()).rejects.toMatchObject({ code: 'unscoped_query' });
    await expect(
      User.create({ role: 'member', firstName: 'x', email: 'x@boss.test' }),
    ).rejects.toMatchObject({ code: 'unscoped_query' });
    await expect(User.aggregate([{ $match: {} }]).exec()).rejects.toMatchObject({
      code: 'unscoped_query',
    });
    await expect(User.estimatedDocumentCount().exec()).rejects.toMatchObject({
      code: 'unscoped_query',
    });
  });

  it('filters reads, counts, updates, deletes and aggregations to the gym in scope', async () => {
    const { a, b } = await twoGyms();
    const emailsIn = (gym: string) =>
      runInGym(gym, async () => (await User.find({}).exec()).map((u) => u.email).sort());
    expect(await emailsIn(a)).toEqual([
      'admin@boss.test',
      'member@boss.test',
      'owner@boss.test',
      'trainer@boss.test',
    ]);
    expect(await emailsIn(b)).toEqual([
      'b.admin@boss.test',
      'b.member@boss.test',
      'b.trainer@boss.test',
      'owner@boss.test', // the owner is seen in every gym
    ]);
    const bMember = await runSystem(() => User.findOne({ email: 'b.member@boss.test' }).exec());
    await runInGym(a, async () => {
      expect(await User.findById(bMember!._id).exec()).toBeNull();
      expect(await User.countDocuments({ role: 'member' }).exec()).toBe(1);
      const agg = await User.aggregate([{ $group: { _id: null, n: { $sum: 1 } } }]).exec();
      expect(agg[0].n).toBe(4);
      const upd = await User.updateOne({ _id: bMember!._id }, { firstName: 'hacked' }).exec();
      expect(upd.matchedCount).toBe(0);
      const del = await User.deleteOne({ _id: bMember!._id }).exec();
      expect(del.deletedCount).toBe(0);
    });
    expect((await runSystem(() => User.findById(bMember!._id).exec()))!.firstName).toBe('member');
  });

  it('fills gymId on new documents and refuses moving one into another gym', async () => {
    const { a, b } = await twoGyms();
    const u = await runInGym(a, () =>
      User.create({ role: 'member', firstName: 'New', email: 'new@boss.test' }),
    );
    expect(String(u.gymId)).toBe(a);
    await expect(
      runInGym(a, () =>
        User.create({ role: 'member', firstName: 'X', email: 'x@boss.test', gymId: b }),
      ),
    ).rejects.toMatchObject({ code: 'wrong_gym' });
    await expect(
      runInGym(a, () => User.updateOne({ _id: u._id }, { $set: { gymId: b } }).exec()),
    ).rejects.toMatchObject({ code: 'wrong_gym' });
    // In a system scope a non-owner must name its gym (validation), the owner needs none.
    await expect(
      runSystem(() => User.create({ role: 'member', firstName: 'Y', email: 'y@boss.test' })),
    ).rejects.toThrow(/gymId/);
  });
});

describe('gym routes (MG-01)', () => {
  it('lets the owner create, list, edit and archive gyms, with a unique code', async () => {
    await runSystem(() => createUser('owner'));
    const owner = await signIn(emailFor('owner'));
    const made = await owner.post('/api/gyms', { name: ' Vadavalli ', code: 'vdv', city: 'CBE' });
    expect(made.status).toBe(201);
    expect(made.body.gym).toMatchObject({ name: 'Vadavalli', code: 'VDV', active: true });
    expect((await owner.post('/api/gyms', { name: 'Dup', code: 'VDV' })).status).toBe(409);
    expect((await owner.post('/api/gyms', { name: 'Bad', code: 'V1' })).status).toBe(400);
    expect((await owner.post('/api/gyms', { name: 'Bad', code: 'TOOLONGX' })).status).toBe(400);

    const id = made.body.gym.id as string;
    const edit = await owner.patch(`/api/gyms/${id}`, { name: 'BOSS Vadavalli', active: false });
    expect(edit.status).toBe(200);
    expect(edit.body.gym).toMatchObject({ name: 'BOSS Vadavalli', active: false, code: 'VDV' });
    const list = await owner.get('/api/gyms');
    expect(list.body.gyms.map((g: { code: string }) => g.code)).toEqual(['VDV']);

    const rows = await runSystem(() => AuditLog.find({ entity: 'gym' }).lean().exec());
    expect(rows.map((r) => r.action).sort()).toEqual(['gym.create', 'gym.update']);
    expect(JSON.stringify(rows)).not.toContain('Vadavalli'); // ids and field names only
  });

  it('refuses gym writes to everyone but the owner, and shows them only their own gym', async () => {
    const { a, inA } = await twoGyms();
    for (const email of [inA.admin.email, inA.trainer.email, inA.member.email]) {
      const s = await signIn(email);
      expect((await s.post('/api/gyms', { name: 'X', code: 'XX' })).status).toBe(403);
      expect((await s.patch(`/api/gyms/${a}`, { name: 'X' })).status).toBe(403);
      const list = await s.get('/api/gyms');
      expect(list.status).toBe(200);
      expect(list.body.gyms.map((g: { id: string }) => g.id)).toEqual([a]);
    }
  });
});

describe('request scope (MG-04, MG-05) and users across gyms (MG-02)', () => {
  it('signs in and works with no fallback scope at all, as in production', async () => {
    const { a } = await twoGyms();
    setFallbackScope(undefined);
    const admin = await signIn('b.admin@boss.test');
    const me = await admin.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.gym).toMatchObject({ code: 'VDV', name: 'BOSS Vadavalli' });
    const users = await admin.get('/api/users');
    expect(users.status).toBe(200);
    const emails = users.body.users.map((u: { email: string }) => u.email).sort();
    expect(emails).toEqual([
      'b.admin@boss.test',
      'b.member@boss.test',
      'b.trainer@boss.test',
      'owner@boss.test',
    ]);
    const owner = await signIn(emailFor('owner'), a);
    expect((await owner.get('/api/auth/me')).body.user.gym).toBeNull();
    expect((await owner.get('/api/users')).body.users).toHaveLength(4);
  });

  it("keeps staff out of another gym's users: lists, detail actions and the header", async () => {
    const { a, b, inB } = await twoGyms();
    const admin = await signIn(emailFor('admin'));
    const list = await admin.get('/api/users');
    expect(list.body.users.map((u: { email: string }) => u.email)).not.toContain(
      'b.member@boss.test',
    );
    const id = String(inB.member._id);
    expect((await admin.post(`/api/users/${id}/suspend`, {})).status).toBe(404);
    expect((await admin.post(`/api/users/${id}/reset-password`, {})).status).toBe(404);

    const wrong = await signIn(emailFor('admin'), b);
    const res = await wrong.get('/api/users');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('wrong_gym');
    expect((await (await signIn(emailFor('admin'), a)).get('/api/users')).status).toBe(200);
  });

  it("creates a user in the request's gym; the owner with several gyms must choose one", async () => {
    const { a, b } = await twoGyms();
    const body = { email: 'n@boss.test', firstName: 'N', role: 'member', phone: '+919555555555' };
    const none = await signIn(emailFor('owner'));
    const r0 = await none.post('/api/users', body);
    expect(r0.status).toBe(400);
    expect(r0.body.error.code).toBe('gym_required');
    const inB = await signIn(emailFor('owner'), b);
    expect((await inB.post('/api/users', body)).status).toBe(201);
    const made = await runSystem(() => User.findOne({ email: 'n@boss.test' }).exec());
    expect(String(made!.gymId)).toBe(b);

    const admin = await signIn(emailFor('admin'));
    const again = await admin.post('/api/users', {
      ...body,
      email: 'm@boss.test',
      phone: '+919555555556',
    });
    expect(again.status).toBe(201);
    const m = await runSystem(() => User.findOne({ email: 'm@boss.test' }).exec());
    expect(String(m!.gymId)).toBe(a);
  });

  it('answers 404 for an unknown gym and makes an archived gym read-only', async () => {
    const { b } = await twoGyms();
    const bad = await signIn(emailFor('owner'), '64b0000000000000000000ff');
    expect((await bad.get('/api/users')).status).toBe(404);
    await runSystem(() => Gym.updateOne({ _id: b }, { active: false }).exec());
    const owner = await signIn(emailFor('owner'), b);
    expect((await owner.get('/api/users')).status).toBe(200);
    const w = await owner.post('/api/users', {
      email: 'z@boss.test',
      firstName: 'Z',
      role: 'member',
      phone: '+919555555557',
    });
    expect(w.status).toBe(409);
    expect(w.body.error.code).toBe('gym_archived');
  });

  it('uses the only gym when the owner sends no header', async () => {
    const one = await runSystem(() => Gym.create({ name: 'Only', code: 'ONE' }));
    await runInGym(one.id as string, () => createUser('owner'));
    const owner = await signIn(emailFor('owner'));
    const made = await owner.post('/api/users', {
      email: 'k@boss.test',
      firstName: 'K',
      role: 'member',
      phone: '+919555555558',
    });
    expect(made.status).toBe(201);
    const k = await runSystem(() => User.findOne({ email: 'k@boss.test' }).exec());
    expect(String(k!.gymId)).toBe(one.id);
  });
});

describe('migration (MG-11)', () => {
  it('creates the first gym, fills gymId everywhere except owners, and is safe to rerun', async () => {
    // Users from before multiple gyms: written with the raw driver, no gymId.
    await User.collection.insertMany([
      { role: 'owner', firstName: 'O', email: 'o@boss.test' },
      { role: 'admin', firstName: 'A', email: 'a@boss.test' },
      { role: 'member', firstName: 'M', email: 'm@boss.test' },
    ]);
    const first = await migrateToGyms();
    expect(first.createdGym).toBe(true);
    expect(first.filled.users).toBe(2);
    const gym = await Gym.findById(first.gymId).lean();
    expect(gym).toMatchObject({ code: 'MAIN', name: 'BOSS Fitness', active: true });
    const rows = await User.collection.find({}).toArray();
    expect(rows.find((u) => u.role === 'owner')!.gymId).toBeUndefined();
    expect(rows.filter((u) => String(u.gymId) === first.gymId)).toHaveLength(2);

    const second = await migrateToGyms();
    expect(second).toEqual({ gymId: first.gymId, createdGym: false, filled: {} });
  });
});
