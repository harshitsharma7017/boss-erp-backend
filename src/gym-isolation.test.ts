import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Express } from 'express';
import { ALL_GYMS, GYM_HEADER } from './contract';
import { runAllGyms, runInGym, runSystem } from './lib/gym-context';
import { forEachGym } from './lib/gyms';
import { BuddyProfile } from './models/buddy-profile';
import { Gym } from './models/gym';
import { Mode } from './models/mode';
import { User } from './models/user';
import { TEST_PASSWORD, createUser, csrfToken, login } from './test/auth-helpers';
import { PROFILE, seedProfile } from './test/buddy-helpers';
import { createPost, feedApp, seedChannels } from './test/feed-helpers';
import { FIN_NOW, insertMembership, insertPayment } from './test/finance-helpers';
import { TEST_GYM_ID } from './test/gym-scope';
import { closeTestDb, connectTestDb } from './test/helpers';
import { seedInquiry } from './test/inquiry-helpers';

// docs/multi-gym-plan.md: MG-02, MG-03, MG-04, MG-07, MG-08, MG-09, MG-10, MG-13.
// Gym A is the tests' default gym; gym B is a second gym with its own staff, members and data.
const A = TEST_GYM_ID;
let B = '';
let app: Express;
let cleanup: () => Promise<void>;

type Session = Awaited<ReturnType<typeof signIn>>;
async function signIn(email: string, gym?: string) {
  const agent = request.agent(app);
  const res = await login(agent, email, TEST_PASSWORD);
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status}`);
  const token = await csrfToken(agent);
  const h = (r: request.Test) => {
    r.set('X-CSRF-Token', token);
    return gym ? r.set(GYM_HEADER, gym) : r;
  };
  return {
    agent,
    get: (url: string) => h(agent.get(url)),
    post: (url: string, body: object = {}) => h(agent.post(url)).send(body),
  };
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

let data: {
  bInquiry: string;
  bMember: string;
  bMembership: string;
  bPayment: string;
  bMode: string;
  bPost: string;
  aMember: string;
};

beforeAll(async () => {
  await connectTestDb();
  ({ app, cleanup } = await feedApp({ clock: () => FIN_NOW }));
  vi.useFakeTimers({ toFake: ['Date'], now: FIN_NOW });
  await runSystem(async () => {
    await Gym.syncIndexes();
    await User.syncIndexes();
    await Gym.create({ _id: new Types.ObjectId(A), name: 'BOSS Fitness', code: 'MAIN' });
    B = String((await Gym.create({ name: 'BOSS Vadavalli', code: 'VDV' }))._id);
  });

  // Gym A (the default scope): the owner, an admin and two members with Buddy profiles.
  await createUser('owner');
  await createUser('admin');
  await seedChannels();
  const asha = await seedProfile('Asha', { ...PROFILE });
  await seedProfile('Arun', { ...PROFILE });

  // Gym B: its own admin, members, Buddy profile, inquiry, catalog, membership and payment.
  const b = await runInGym(B, async () => {
    await createUser('admin', { email: 'b.admin@boss.test', phone: '+919100000002' });
    await seedChannels();
    const bina = await seedProfile('Bina', { ...PROFILE });
    const inquiry = await seedInquiry();
    const mode = await Mode.create({
      name: 'Boxing',
      nameKey: 'boxing',
      sortOrder: 0,
      createdBy: new Types.ObjectId(),
      updatedBy: new Types.ObjectId(),
      clientId: 'b-mode',
    });
    const ms = await insertMembership(String(bina._id), '2027-01-31');
    const pay = await insertPayment(String(ms._id), String(bina._id));
    return { bina, inquiry, mode, ms, pay };
  });
  const binaAgent = await signIn('bina@boss.test');
  const post = await createPost(binaAgent.agent, { caption: 'Gym B only' });
  expect(post.status).toBe(201);

  data = {
    bInquiry: String(b.inquiry._id),
    bMember: String(b.bina._id),
    bMembership: String(b.ms._id),
    bPayment: String(b.pay._id),
    bMode: String(b.mode._id),
    bPost: post.body.post.id as string,
    aMember: String(asha._id),
  };
});
afterAll(async () => {
  vi.useRealTimers();
  await cleanup();
  await closeTestDb();
});

describe("staff never see or touch another gym's data (MG-02)", () => {
  let admin: Session;
  beforeEach(async () => {
    admin = await signIn('admin@boss.test');
  });

  it('lists hold only their gym', async () => {
    const users = await admin.get('/api/users');
    expect(ids(users.body.users)).not.toContain(data.bMember);
    expect(ids(users.body.users)).toContain(data.aMember);
    for (const view of ['due', 'open']) {
      const inq = await admin.get(`/api/admin/inquiries?view=${view}`);
      expect(inq.status).toBe(200);
      expect(ids(inq.body.inquiries)).not.toContain(data.bInquiry);
    }
    const members = await admin.get('/api/admin/members');
    expect(members.status).toBe(200);
    expect(JSON.stringify(members.body)).not.toContain(data.bMember);
    const payments = await admin.get('/api/admin/payments');
    expect(payments.status).toBe(200);
    expect(ids(payments.body.payments)).not.toContain(data.bPayment);
    expect(payments.body.totalPaise).toBe(0);
    const catalog = await admin.get('/api/admin/catalog');
    expect(ids(catalog.body.modes)).not.toContain(data.bMode);
  });

  it("another gym's ids are not found, for reads and writes", async () => {
    expect((await admin.get(`/api/admin/inquiries/${data.bInquiry}`)).status).toBe(404);
    expect((await admin.get(`/api/admin/members/${data.bMember}`)).status).toBe(404);
    expect((await admin.get(`/api/admin/payments/${data.bPayment}/receipt`)).status).toBe(404);
    expect((await admin.post(`/api/users/${data.bMember}/suspend`)).status).toBe(404);
    const pay = await admin.post(`/api/admin/memberships/${data.bMembership}/payments`, {
      clientId: randomUUID(),
      amountPaise: 100000,
      method: 'cash',
      receivedOn: '2026-12-17',
    });
    expect(pay.status).toBe(404);
    const stillB = await runSystem(() => User.findById(data.bMember).exec());
    expect(stillB!.status).toBe('active');
  });

  it('a header naming another gym is refused for staff (MG-05)', async () => {
    const wrong = await signIn('admin@boss.test', B);
    const res = await wrong.get('/api/admin/inquiries?view=open');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('wrong_gym');
  });
});

describe('members stay inside their gym (MG-03)', () => {
  it("never see another gym's posts or Buddy candidates", async () => {
    const asha = await signIn('asha@boss.test');
    const feed = await asha.get('/api/feed');
    expect(feed.status).toBe(200);
    expect(ids(feed.body.posts)).not.toContain(data.bPost);
    const top = await asha.get('/api/buddy/top-match');
    expect(top.status).toBe(200);
    expect(top.body.candidate?.member.firstName).toBe('Arun');
    expect(top.body.remaining).toBe(0); // Bina is in gym B

    const bina = await signIn('bina@boss.test');
    const bFeed = await bina.get('/api/feed');
    expect(ids(bFeed.body.posts)).toContain(data.bPost);
    const bTop = await bina.get('/api/buddy/top-match');
    expect(bTop.body.candidate).toBeNull();
  });

  it("cannot open another gym's post by id", async () => {
    const asha = await signIn('asha@boss.test');
    expect((await asha.get(`/api/posts/${data.bPost}`)).status).toBe(404);
  });
});

describe('check-in codes are per gym (MG-07)', () => {
  it("rejects gym B's desk code in gym A and accepts it in gym B", async () => {
    const bAdmin = await signIn('b.admin@boss.test');
    const qr = (await bAdmin.get('/api/check-ins/display-qr')).body.payload as string;
    expect(qr).toMatch(/^BOSS2\.vdv\./);
    const asha = await signIn('asha@boss.test');
    const there = await asha.post('/api/check-ins', { qr });
    expect(there.status).toBe(400);
    expect(there.body.error.code).toBe('invalid_qr');
    const bina = await signIn('bina@boss.test');
    expect((await bina.post('/api/check-ins', { qr })).status).toBeLessThan(300);
  });
});

describe('receipts are numbered per gym (MG-08)', () => {
  it('starts a series per gym code and financial year', async () => {
    const aMs = await insertMembership(data.aMember, '2027-02-28');
    const bMs = await runInGym(B, () => insertMembership(data.bMember, '2027-02-28'));
    const body = (clientId: string) => ({
      clientId,
      amountPaise: 50000,
      method: 'cash',
      receivedOn: '2026-12-17',
    });
    const a = await (
      await signIn('admin@boss.test')
    ).post(`/api/admin/memberships/${aMs._id}/payments`, body(randomUUID()));
    const b = await (
      await signIn('b.admin@boss.test')
    ).post(`/api/admin/memberships/${bMs._id}/payments`, body(randomUUID()));
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(JSON.stringify(a.body)).toContain('BOSS/MAIN/2026-27/000001');
    expect(JSON.stringify(b.body)).toContain('BOSS/VDV/2026-27/000001');
  });
});

describe('the owner: switcher, All gyms, moves and new gyms', () => {
  it('All gyms adds up the reports and lists every gym, and refuses writes (MG-04)', async () => {
    const report = async (gym: string) =>
      (
        await (
          await signIn('owner@boss.test', gym)
        ).get('/api/admin/analytics/finance?from=2026-12&to=2026-12')
      ).body.months[0].incomePaise as number;
    const [inA, inB, all] = [await report(A), await report(B), await report(ALL_GYMS)];
    expect(inB).toBeGreaterThan(0);
    expect(all).toBe(inA + inB);

    // Every read screen lists both gyms: people, inquiries, posts.
    const names = (res: { body: { users: { firstName: string }[] } }) =>
      res.body.users.map((u) => u.firstName);
    for (const owner of [
      await signIn('owner@boss.test', ALL_GYMS),
      await signIn('owner@boss.test'), // two gyms, no choice: the same as All gyms
    ]) {
      const users = await owner.get('/api/users');
      expect(users.status).toBe(200);
      expect(names(users)).toEqual(expect.arrayContaining(['Asha', 'Bina']));
      const inquiries = await owner.get('/api/admin/inquiries?view=open');
      expect(inquiries.status).toBe(200);
      expect(JSON.stringify(inquiries.body)).toContain(data.bInquiry);
      expect((await owner.get('/api/auth/me')).status).toBe(200);
    }
    // One gym still sees only itself.
    expect(names(await (await signIn('owner@boss.test', A)).get('/api/users'))).not.toContain(
      'Bina',
    );

    // A write needs one gym: which gym would the new record belong to?
    const owner = await signIn('owner@boss.test', ALL_GYMS);
    const made = await owner.post('/api/users', {
      email: 'nobody@boss.test',
      firstName: 'Nobody',
      role: 'member',
      phone: '+919555500001',
    });
    expect(made.status).toBe(400);
    expect(made.body.error.code).toBe('gym_required');
    expect(await runSystem(() => User.exists({ email: 'nobody@boss.test' }).exec())).toBeNull();
  });

  it('All gyms is read-only at the model level too (MG-04)', async () => {
    await runAllGyms(async () => {
      expect(await Mode.countDocuments({ nameKey: 'boxing' })).toBe(1); // reads see gym B
      const refused = { code: 'gym_required' };
      await expect(
        Mode.create({
          name: 'Yoga',
          nameKey: 'yoga',
          sortOrder: 1,
          createdBy: new Types.ObjectId(),
          updatedBy: new Types.ObjectId(),
          clientId: 'all-mode',
        }),
      ).rejects.toMatchObject(refused);
      await expect(Mode.updateMany({}, { $set: { sortOrder: 9 } }).exec()).rejects.toMatchObject(
        refused,
      );
      await expect(Mode.deleteOne({ nameKey: 'boxing' }).exec()).rejects.toMatchObject(refused);
    });
    expect(await runSystem(() => Mode.countDocuments({ sortOrder: 9 }).exec())).toBe(0);
  });

  it('moves a member to another gym and ends their Buddy profile there (MG-09)', async () => {
    const mover = await runInGym(B, () => seedProfile('Bala', { ...PROFILE }, { gender: 'male' }));
    const owner = await signIn('owner@boss.test', B);
    const res = await owner.post(`/api/users/${mover._id}/move-gym`, { gymId: A });
    expect(res.status).toBe(204);
    const moved = await runSystem(() => User.findById(mover._id).exec());
    expect(String(moved!.gymId)).toBe(A);
    expect(await runSystem(() => BuddyProfile.exists({ memberId: mover._id }).exec())).toBeNull();
    const aUsers = await (await signIn('admin@boss.test')).get('/api/users');
    expect(ids(aUsers.body.users)).toContain(String(mover._id));

    // Only the owner may move people, and only from the gym they are in.
    const admin = await signIn('admin@boss.test');
    expect((await admin.post(`/api/users/${mover._id}/move-gym`, { gymId: B })).status).toBe(403);
    const fromB = await signIn('owner@boss.test', B);
    expect((await fromB.post(`/api/users/${mover._id}/move-gym`, { gymId: A })).status).toBe(404);
  });

  it("a new gym can copy another gym's catalog but nothing else (MG-13)", async () => {
    const owner = await signIn('owner@boss.test', A);
    const made = await owner.post('/api/gyms', {
      name: 'BOSS Peelamedu',
      code: 'PLM',
      copyCatalogFrom: B,
    });
    expect(made.status).toBe(201);
    const c = made.body.gym.id as string;
    const inC = await signIn('owner@boss.test', c);
    const catalog = await inC.get('/api/admin/catalog');
    expect(catalog.body.modes.map((m: { name: string }) => m.name)).toEqual(['Boxing']);
    expect(ids(catalog.body.modes)).not.toContain(data.bMode); // new ids
    expect((await inC.get('/api/admin/members')).body.members).toEqual([]);
    expect((await inC.get('/api/admin/payments')).body.payments).toEqual([]);
    // The new gym starts with roster settings and its channels.
    expect((await inC.get('/api/settings')).status).toBe(200);
  });
});

describe('jobs run per gym (MG-10)', () => {
  it('runs once in each active gym and keeps going when one gym fails', async () => {
    const seen: (string | null)[] = [];
    const logger = { error: vi.fn() };
    await forEachGym(logger, async (gymId) => {
      seen.push(gymId);
      if (gymId === B) throw new Error('boom');
      return User.countDocuments({}).exec();
    });
    expect(seen).toContain(A);
    expect(seen).toContain(B);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
