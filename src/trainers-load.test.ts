import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { AuditLog } from './models/audit-log';
import { BusinessSettings } from './models/business-settings';
import { User } from './models/user';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import {
  FIN_NOW,
  FIN_TODAY,
  clearFinance,
  newMember,
  seedCatalog,
  sell,
  syncFinanceIndexes,
  type SeededCatalog,
} from './test/finance-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { createTrainer, send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
const app = createApp({ env: testEnv(), clock: () => FIN_NOW });
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let memberAgent: Agent;
let cat: SeededCatalog;

beforeAll(async () => {
  await connectTestDb();
  await syncFinanceIndexes();
  for (const r of ['owner', 'admin', 'trainer', 'member'] as const) await createUser(r);
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  memberAgent = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  await clearFinance();
  await AuditLog.deleteMany({});
  cat = await seedCatalog();
});

const id = (x: { _id: unknown }) => String(x._id);
const load = async (agent: Agent = admin) => (await agent.get('/api/admin/trainers/load')).body;
const clientsOfRahul = (over: Record<string, unknown> = {}) =>
  newMember().then((m) =>
    sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym1),
      batchId: id(cat.batches.morning),
      ...over,
    }),
  );

describe('GET /admin/trainers/load (ANA-02)', () => {
  it('lists every active trainer with the clients active today', async () => {
    await clientsOfRahul();
    await clientsOfRahul();
    const body = await load();
    expect(body.limit).toBe(25);
    expect(body.anyOver).toBe(false);
    const row = (name: string) =>
      body.trainers.find((t: { trainer: { firstName: string } }) => t.trainer.firstName === name);
    expect(row('Rahul')).toMatchObject({
      clients: 2,
      over: false,
      trainer: { id: id(cat.rahul), role: 'trainer' },
    });
    expect(row('Neha')).toMatchObject({ clients: 0 });
    expect(row('trainer')).toMatchObject({ clients: 0 }); // the matrix trainer, no clients yet
    expect(body.trainers[0].trainer.firstName).toBe('Rahul'); // most clients first
  });

  it('leaves out upcoming, ended, voided memberships and suspended trainers, and counts a member once', async () => {
    await clientsOfRahul(); // counts
    await clientsOfRahul({ startDate: '2026-12-30' }); // upcoming
    await clientsOfRahul({ startDate: '2026-11-17', soldOn: '2026-11-17' }); // ended yesterday
    const gone = await clientsOfRahul();
    await send(owner, 'post', `/api/admin/memberships/${gone.body.membership.id}/void`, {
      reason: 'x',
    });
    expect((await load()).trainers[0].clients).toBe(1);
    // A second live membership for the same member cannot overlap, so one member is one client.
    const m = await newMember();
    await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym1),
      batchId: id(cat.batches.morning),
    });
    await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym1),
      batchId: id(cat.batches.morning),
      startDate: '2027-01-16',
    });
    expect((await load()).trainers[0].clients).toBe(2);
    await User.updateOne({ _id: cat.neha._id }, { status: 'suspended' });
    expect(
      (await load()).trainers.map((t: { trainer: { firstName: string } }) => t.trainer.firstName),
    ).not.toContain('Neha');
  });

  it('is over only above the limit, and the owner moves the limit', async () => {
    await clientsOfRahul();
    await clientsOfRahul();
    await send(owner, 'patch', '/api/admin/business-settings', { trainerClientLimit: 2 });
    expect((await load()).anyOver).toBe(false); // 2 clients, limit 2
    await send(owner, 'patch', '/api/admin/business-settings', { trainerClientLimit: 1 });
    const body = await load(owner);
    expect(body).toMatchObject({ limit: 1, anyOver: true });
    expect(body.trainers[0]).toMatchObject({ clients: 2, over: true });
    expect(body.trainers[1].over).toBe(false);
  });

  it('is for owner and admin', async () => {
    expect((await owner.get('/api/admin/trainers/load')).status).toBe(200);
    expect((await trainer.get('/api/admin/trainers/load')).status).toBe(403);
    expect((await memberAgent.get('/api/admin/trainers/load')).status).toBe(403);
  });
});

describe('/admin/business-settings (ANA-02)', () => {
  it('reads the default, sets a limit of 1 to 500 and audits the change with numbers only', async () => {
    expect((await owner.get('/api/admin/business-settings')).body).toEqual({
      trainerClientLimit: 25,
    });
    const set = await send(owner, 'patch', '/api/admin/business-settings', {
      trainerClientLimit: 30,
    });
    expect([set.status, set.body]).toEqual([200, { trainerClientLimit: 30 }]);
    expect((await owner.get('/api/admin/business-settings')).body.trainerClientLimit).toBe(30);
    expect(await BusinessSettings.countDocuments()).toBe(1);
    await send(owner, 'patch', '/api/admin/business-settings', { trainerClientLimit: 30 });
    const rows = await AuditLog.find({ action: 'business_settings.update' }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      before: { trainerClientLimit: 25 },
      after: { trainerClientLimit: 30 },
    });
  });

  it('refuses a bad limit and everyone but the owner', async () => {
    for (const v of [0, 501, 1.5, -1, '25']) {
      const res = await send(owner, 'patch', '/api/admin/business-settings', {
        trainerClientLimit: v,
      });
      expect([res.status, res.body.error.code], String(v)).toEqual([400, 'validation_error']);
    }
    for (const agent of [admin, trainer, memberAgent]) {
      expect((await agent.get('/api/admin/business-settings')).status).toBe(403);
      expect(
        (await send(agent, 'patch', '/api/admin/business-settings', { trainerClientLimit: 5 }))
          .status,
      ).toBe(403);
    }
  });
});

describe('GET /admin/trainers/:id/clients (ANA-01)', () => {
  it('lists the current clients, and past stretches traced from the history', async () => {
    const amit = await createTrainer('Amit');
    const stays = await clientsOfRahul();
    const moves = await clientsOfRahul();
    const voided = await clientsOfRahul();
    await clientsOfRahul({ startDate: '2026-11-17', soldOn: '2026-11-17' }); // ended 2026-12-16
    await send(admin, 'patch', `/api/admin/memberships/${moves.body.membership.id}`, {
      trainerId: id(amit),
    });
    await send(owner, 'post', `/api/admin/memberships/${voided.body.membership.id}/void`, {
      reason: 'x',
    });

    const rahul = await admin.get(`/api/admin/trainers/${id(cat.rahul)}/clients`);
    expect(rahul.status).toBe(200);
    expect(rahul.body.current).toHaveLength(1);
    expect(rahul.body.current[0]).toMatchObject({
      member: { id: stays.body.membership.member.id },
      plan: { name: 'Gym 1 month', modeName: 'Gym' },
      batchLabel: 'Morning floor 06:00–10:00',
      startDate: FIN_TODAY,
      state: 'active',
    });
    const past = rahul.body.past.map(
      (p: { from: string; to: string; reason: string; state: string }) => [
        p.from,
        p.to,
        p.reason,
        p.state,
      ],
    );
    expect(past).toEqual(
      expect.arrayContaining([
        [FIN_TODAY, FIN_TODAY, 'membership_start', 'active'], // moved to Amit
        [FIN_TODAY, FIN_TODAY, 'membership_void', 'void'],
        ['2026-11-17', '2026-12-16', 'membership_start', 'expired'],
      ]),
    );
    expect(past).toHaveLength(3);
    const toAmit = await owner.get(`/api/admin/trainers/${id(amit)}/clients`);
    expect(toAmit.body.current.map((c: { member: { id: string } }) => c.member.id)).toEqual([
      moves.body.membership.member.id,
    ]);
    expect(toAmit.body.past).toEqual([]);
  });

  it('is 404 for an unknown id or a user who is not a trainer, and 403 for trainers and members', async () => {
    for (const bad of ['64b000000000000000000000', 'nope', id(await newMember())]) {
      const res = await admin.get(`/api/admin/trainers/${bad}/clients`);
      expect([res.status, res.body.error.code], bad).toEqual([404, 'trainer_not_found']);
    }
    expect((await trainer.get(`/api/admin/trainers/${id(cat.rahul)}/clients`)).status).toBe(403);
    expect((await memberAgent.get(`/api/admin/trainers/${id(cat.rahul)}/clients`)).status).toBe(
      403,
    );
  });
});

describe('GET /trainer/clients (ANA-03)', () => {
  it('shows a trainer only their own clients, without money, phone or email', async () => {
    const rahulAgent = await loginAs(app, 'trainer', 'rahul@boss.test');
    const own = await clientsOfRahul();
    const m = await newMember();
    await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.pil1),
      batchId: id(cat.batches.seven),
    }); // Neha's
    const res = await rahulAgent.get('/api/trainer/clients');
    expect(res.status).toBe(200);
    expect(res.body.current).toHaveLength(1);
    expect(res.body.current[0].member.id).toBe(own.body.membership.member.id);
    // Keys only: an ObjectId's random hex can spell "fee".
    const text = JSON.stringify(res.body)
      .match(/"[^"]+"(?=:)/g)!
      .join(' ');
    expect(text).not.toMatch(/paise|price|fee|discount|balance|phone|email|offer|note/i);
    assertNoPersonalData(res.body);
    // The matrix trainer has no clients and sees none of Rahul's.
    expect((await trainer.get('/api/trainer/clients')).body).toEqual({ current: [], past: [] });
  });

  it('is for trainers only', async () => {
    for (const agent of [owner, admin, memberAgent]) {
      expect((await agent.get('/api/trainer/clients')).status).toBe(403);
    }
  });
});
