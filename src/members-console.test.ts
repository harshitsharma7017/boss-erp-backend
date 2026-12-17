import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { AuditLog } from './models/audit-log';
import { Counter } from './models/counter';
import { Membership } from './models/membership';
import { Payment } from './models/payment';
import { TrainerAssignment } from './models/trainer-assignment';
import { User } from './models/user';
import { createUser, loginAs, login } from './test/auth-helpers';
import {
  FIN_NOW,
  FIN_TODAY,
  clearFinance,
  newMember,
  pay,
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
  await User.deleteMany({
    email: {
      $nin: ['owner@boss.test', 'admin@boss.test', 'trainer@boss.test', 'member@boss.test'],
    },
  });
  cat = await seedCatalog();
});

const id = (x: { _id: unknown }) => String(x._id);
const gym1 = () => id(cat.plans.gym1);
const names = (res: { body: { members: { member: { firstName: string } }[] } }) =>
  res.body.members.map((m) => m.member.firstName);

/** Seven members in every renewal state, and one with a balance. */
async function scenario() {
  const mk = async (name: string, over: Record<string, unknown> = {}, agent = admin) => {
    const m = await newMember(name);
    const res = await sell(agent, { memberId: id(m), planId: gym1(), ...over });
    expect(res.status, name).toBe(201);
    return { m, ms: res.body.membership as { id: string } };
  };
  const active = await mk('Aarav'); // ends 2027-01-16
  await pay(admin, active.ms.id, { amountPaise: 150000 });
  const due = await mk('Bhavna', { startDate: '2026-11-25', soldOn: '2026-11-25' }); // ends 2026-12-24
  const overdue = await mk('Chirag', { startDate: '2026-11-17', soldOn: '2026-11-17' }); // ends 2026-12-16
  const lapsed = await mk(
    'Divya',
    { source: 'migrated', startDate: '2026-10-01', soldOn: '2026-10-01', priorPaidPaise: 150000 },
    owner,
  ); // ends 2026-10-31
  const none = await newMember('Esha');
  return { active, due, overdue, lapsed, none };
}

describe('GET /admin/members views (FIN-07)', () => {
  it('lists every member A to Z with their current membership', async () => {
    await scenario();
    const res = await admin.get('/api/admin/members');
    expect(res.status).toBe(200);
    // The matrix member from beforeAll has no membership either.
    expect(names(res)).toEqual(['Aarav', 'Bhavna', 'Chirag', 'Divya', 'Esha', 'member']);
    const aarav = res.body.members[0];
    expect(aarav).toMatchObject({
      member: { firstName: 'Aarav' },
      current: { state: 'active', plan: { name: 'Gym 1 month' }, paidPaise: 150000 },
      balancePaise: 0,
      suggestedStart: '2027-01-17',
    });
    const esha = res.body.members.find(
      (m: { member: { firstName: string } }) => m.member.firstName === 'Esha',
    );
    expect(esha).toMatchObject({ current: null, balancePaise: 0, suggestedStart: FIN_TODAY });
  });

  it('filters by renewal state, with no membership, and by dues', async () => {
    await scenario();
    const view = async (v: string) => names(await admin.get(`/api/admin/members?view=${v}`));
    expect(await view('active')).toEqual(['Aarav', 'Bhavna']);
    expect(await view('due')).toEqual(['Bhavna']);
    expect(await view('overdue')).toEqual(['Chirag']);
    expect(await view('lapsed')).toEqual(['Divya']);
    expect(await view('none')).toEqual(['Esha', 'member']);
    expect(await view('dues')).toEqual(['Bhavna', 'Chirag']);
  });

  it('counts an existing (migrated) membership as active and as dues, but only what is unpaid', async () => {
    const m = await newMember('Farhan');
    await sell(owner, {
      memberId: id(m),
      planId: id(cat.plans.gym3),
      source: 'migrated',
      startDate: '2026-12-01',
      soldOn: '2026-12-01',
      priorPaidPaise: 100000,
    });
    const active = await admin.get('/api/admin/members?view=active');
    expect(names(active)).toEqual(['Farhan']);
    expect(active.body.members[0].balancePaise).toBe(300000);
    expect(names(await admin.get('/api/admin/members?view=dues'))).toEqual(['Farhan']);
  });

  it('marks a renewed member as not due, even when the old membership ends soon', async () => {
    const m = await newMember('Gita');
    await sell(admin, {
      memberId: id(m),
      planId: gym1(),
      startDate: '2026-11-25',
      soldOn: '2026-11-25',
    });
    expect(names(await admin.get('/api/admin/members?view=due'))).toEqual(['Gita']);
    await sell(admin, { memberId: id(m), planId: gym1(), startDate: '2026-12-25' });
    expect(names(await admin.get('/api/admin/members?view=due'))).toEqual([]);
    const row = (await admin.get('/api/admin/members?view=active')).body.members[0];
    expect(row.current).toMatchObject({
      state: 'active',
      renewal: null,
      renewedById: expect.any(String),
    });
  });

  it('searches by name, email or phone, and filters by trainer', async () => {
    await scenario();
    expect(names(await admin.get('/api/admin/members?q=chir'))).toEqual(['Chirag']);
    expect(names(await admin.get('/api/admin/members?q=CHIRAG.'))).toEqual(['Chirag']); // email
    expect(names(await admin.get('/api/admin/members?q=%2B919000000004'))).toEqual(['member']); // phone
    expect(names(await admin.get('/api/admin/members?q=.*'))).toEqual([]); // literal, not a regex
    expect((await admin.get('/api/admin/members?q=a')).body.error.code).toBe('validation_error');
    const withTrainer = await newMember('Hari');
    await sell(admin, {
      memberId: id(withTrainer),
      planId: id(cat.plans.gym3),
      batchId: id(cat.batches.morning),
    });
    const t = await admin.get(`/api/admin/members?trainerId=${id(cat.rahul)}`);
    expect(names(t)).toEqual(['Hari']);
    expect(names(await admin.get(`/api/admin/members?trainerId=${id(cat.neha)}`))).toEqual([]);
  });

  it('pages 20 at a time with a cursor, without gaps or repeats', async () => {
    for (let i = 0; i < 24; i++) await newMember(`Person${String(i).padStart(2, '0')}`);
    const first = await admin.get('/api/admin/members');
    expect(first.body.members).toHaveLength(20);
    const second = await admin.get(`/api/admin/members?cursor=${first.body.nextCursor}`);
    expect(second.body.members).toHaveLength(5); // 24 + the matrix member
    expect(second.body.nextCursor).toBeNull();
    const all = [...names(first), ...names(second)];
    expect(new Set(all).size).toBe(25);
    expect([...all].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))).toEqual(all);
    expect((await admin.get('/api/admin/members?cursor=junk')).body.error.code).toBe(
      'invalid_cursor',
    );
  });

  it('is for owner and admin, and rejects an unknown view', async () => {
    expect((await owner.get('/api/admin/members')).status).toBe(200);
    expect((await trainer.get('/api/admin/members')).status).toBe(403);
    expect((await memberAgent.get('/api/admin/members')).status).toBe(403);
    expect((await admin.get('/api/admin/members?view=gone')).body.error.code).toBe(
      'validation_error',
    );
  });
});

describe('GET /admin/members/:id (FIN-07)', () => {
  it('returns the chain, payments, trainer history and the phone for staff', async () => {
    const m = await newMember('Ishaan');
    await User.updateOne({ _id: m._id }, { phone: '+919000500001' });
    const first = await sell(admin, {
      memberId: id(m),
      planId: gym1(),
      batchId: id(cat.batches.morning),
      startDate: '2026-11-20',
      soldOn: '2026-11-20',
    });
    const amit = await createTrainer('Amit');
    await send(admin, 'patch', `/api/admin/memberships/${first.body.membership.id}`, {
      trainerId: id(amit),
    });
    const second = await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym3),
      startDate: '2026-12-20',
    });
    const p = await pay(admin, first.body.membership.id, {
      amountPaise: 150000,
      method: 'upi',
      reference: '8821',
    });
    await sell(admin, { memberId: id(m), planId: gym1(), startDate: '2027-12-01' }); // far, queued
    await send(
      owner,
      'post',
      `/api/admin/memberships/${(await Membership.findOne({ startDate: '2027-12-01' }))!.id}/void`,
      { reason: 'x' },
    );

    const res = await admin.get(`/api/admin/members/${id(m)}`);
    expect(res.status).toBe(200);
    expect(res.body.member).toEqual({
      id: id(m),
      firstName: 'Ishaan',
      email: m.email,
      phone: '+919000500001',
      status: 'active',
    });
    expect(
      res.body.memberships.map((x: { startDate: string; voided: boolean }) => [
        x.startDate,
        x.voided,
      ]),
    ).toEqual([
      ['2027-12-01', true],
      ['2026-12-20', false],
      ['2026-11-20', false],
    ]);
    expect(res.body.memberships[1]).toMatchObject({
      id: second.body.membership.id,
      kind: 'renewal',
      previousMembershipId: first.body.membership.id,
    });
    expect(res.body.memberships[2].renewedById).toBe(second.body.membership.id);
    expect(res.body.payments).toHaveLength(1);
    expect(res.body.payments[0]).toMatchObject({
      id: p.body.payment.id,
      receiptNo: 'BOSS/2026-27/000001',
    });
    const trainers = res.body.assignments.map(
      (a: { trainer: { firstName: string }; from: string; to: string | null; reason: string }) => [
        a.trainer.firstName,
        a.from,
        a.to,
        a.reason,
      ],
    );
    expect(trainers).toEqual([
      ['Amit', FIN_TODAY, null, 'reassigned'],
      ['Rahul', '2026-11-20', FIN_TODAY, 'membership_start'],
    ]);
    expect(res.body.suggestedStart).toBe('2027-03-20'); // the day after the latest live end
    expect((await owner.get(`/api/admin/members/${id(m)}`)).body.member.phone).toBe(
      '+919000500001',
    );
  });

  it('answers 404 for a missing id or a user who is not a member, and 403 for others', async () => {
    for (const bad of ['64b000000000000000000000', 'nope', id(cat.rahul)]) {
      const res = await admin.get(`/api/admin/members/${bad}`);
      expect([res.status, res.body.error.code], bad).toEqual([404, 'member_not_found']);
    }
    const m = await newMember();
    expect((await trainer.get(`/api/admin/members/${id(m)}`)).status).toBe(403);
    expect((await memberAgent.get(`/api/admin/members/${id(m)}`)).status).toBe(403);
  });

  it('shows an ended trainer stretch with the membership end date', async () => {
    const m = await newMember();
    await sell(admin, {
      memberId: id(m),
      planId: gym1(),
      batchId: id(cat.batches.morning),
      startDate: '2026-11-17',
      soldOn: '2026-11-17',
    }); // ended 2026-12-16
    const res = await admin.get(`/api/admin/members/${id(m)}`);
    expect(res.body.assignments[0]).toMatchObject({ from: '2026-11-17', to: '2026-12-16' });
  });
});

describe('POST /admin/members (FIN-03)', () => {
  const user = (over: object = {}) => ({
    email: 'new.member@boss.test',
    firstName: 'Ananya',
    phone: '+919000600001',
    gender: 'female',
    dateOfBirth: '1996-04-12',
    ...over,
  });
  const membership = (over: object = {}) => ({
    clientId: randomUUID(),
    planId: id(cat.plans.pil1),
    batchId: id(cat.batches.seven),
    startDate: FIN_TODAY,
    ...over,
  });
  const payment = (over: object = {}) => ({
    clientId: randomUUID(),
    amountPaise: 100000,
    method: 'upi',
    reference: '412345678901',
    receivedOn: FIN_TODAY,
    ...over,
  });

  it('creates the user, the membership and the first payment in one step', async () => {
    const res = await send(admin, 'post', '/api/admin/members', {
      user: user(),
      membership: membership(),
      payment: payment(),
    });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({
      firstName: 'Ananya',
      role: 'member',
      mustChangePassword: true,
    });
    expect(res.body.temporaryPassword).toEqual(expect.any(String));
    expect(res.body.membership).toMatchObject({
      member: { id: res.body.user.id, firstName: 'Ananya' },
      plan: { name: 'Pilates 1 month' },
      trainer: { firstName: 'Neha' },
      pricePaise: 300000,
      paidPaise: 100000,
      balancePaise: 200000,
    });
    expect(res.body.payment).toMatchObject({
      receiptNo: 'BOSS/2026-27/000001',
      amountPaise: 100000,
    });
    expect(res.body.warnings).toEqual([]);
    const actions = (await AuditLog.find({}).lean()).map((a) => a.action).sort();
    expect(actions).toEqual(['membership.create', 'payment.record', 'user.create']);
    // The new member can sign in with the temporary password and must change it.
    const fresh = request.agent(app);
    const signIn = await login(fresh, 'new.member@boss.test', res.body.temporaryPassword);
    expect(signIn.status).toBe(200);
    expect(signIn.body.mustChangePassword).toBe(true);
  });

  it('works with a membership only, or a user only (the old path)', async () => {
    const withMs = await send(admin, 'post', '/api/admin/members', {
      user: user(),
      membership: membership(),
    });
    expect(withMs.body.payment).toBeNull();
    expect(withMs.body.membership.paidPaise).toBe(0);
    const bare = await send(admin, 'post', '/api/admin/members', {
      user: user({ email: 'bare@boss.test', phone: '+919000600002' }),
    });
    expect(bare.status).toBe(201);
    expect([bare.body.membership, bare.body.payment]).toEqual([null, null]);
  });

  it('leaves no user, membership or payment when the payment fails', async () => {
    const res = await send(admin, 'post', '/api/admin/members', {
      user: user(),
      membership: membership(),
      payment: payment({ amountPaise: 300001 }),
    });
    expect([res.status, res.body.error.code]).toEqual([409, 'overpayment']);
    expect(await User.countDocuments({ email: 'new.member@boss.test' })).toBe(0);
    expect(await Membership.countDocuments()).toBe(0);
    expect(await Payment.countDocuments()).toBe(0);
    expect(await TrainerAssignment.countDocuments()).toBe(0);
    expect(await AuditLog.countDocuments()).toBe(0);
    expect((await Counter.findOne({}).lean())!.seq).toBe(0);
  });

  it('leaves nothing behind when the membership fails', async () => {
    for (const [over, code] of [
      [{ planId: '64b000000000000000000000' }, 'plan_not_found'],
      [{ batchId: id(cat.batches.morning) }, 'mode_mismatch'],
      [{ offerId: id(cat.offers.monsoon) }, 'offer_not_applicable'],
    ] as const) {
      const res = await send(admin, 'post', '/api/admin/members', {
        user: user(),
        membership: membership(over),
      });
      expect(res.body.error.code).toBe(code);
      expect(await User.countDocuments({ email: 'new.member@boss.test' })).toBe(0);
    }
    expect(await AuditLog.countDocuments()).toBe(0);
  });

  it('reports a mobile or email already in use without naming anyone', async () => {
    const dupPhone = await send(admin, 'post', '/api/admin/members', {
      user: user({ phone: '+919000000004' }),
    });
    expect([dupPhone.status, dupPhone.body.error.code]).toEqual([409, 'contact_in_use']);
    const dupEmail = await send(admin, 'post', '/api/admin/members', {
      user: user({ email: 'Member@boss.test' }),
    });
    expect([dupEmail.status, dupEmail.body.error.code]).toEqual([409, 'contact_in_use']);
    expect(JSON.stringify(dupPhone.body)).not.toMatch(/member/i);
  });

  it('forces the role to member and rejects a payment without a membership', async () => {
    const res = await send(admin, 'post', '/api/admin/members', { user: user({ role: 'admin' }) });
    expect(res.body.user.role).toBe('member');
    const orphan = await send(admin, 'post', '/api/admin/members', {
      user: user({ email: 'o@boss.test', phone: '+919000600009' }),
      payment: payment(),
    });
    expect([orphan.status, orphan.body.error.code]).toEqual([400, 'validation_error']);
  });

  it('records an existing membership only for the owner (FIN-09)', async () => {
    const migrated = membership({
      source: 'migrated',
      startDate: '2026-10-01',
      soldOn: '2026-10-01',
      priorPaidPaise: 100000,
      batchId: undefined,
      planId: id(cat.plans.gym3),
    });
    const denied = await send(admin, 'post', '/api/admin/members', {
      user: user(),
      membership: migrated,
    });
    expect([denied.status, denied.body.error.code]).toEqual([403, 'owner_only']);
    expect(await User.countDocuments({ email: 'new.member@boss.test' })).toBe(0);
    const ok = await send(owner, 'post', '/api/admin/members', {
      user: user(),
      membership: migrated,
    });
    expect(ok.status).toBe(201);
    expect(ok.body.membership).toMatchObject({
      source: 'migrated',
      priorPaidPaise: 100000,
      balancePaise: 300000,
    });
  });

  it('is for owner and admin; trainers and members get 403 and create nothing', async () => {
    for (const agent of [trainer, memberAgent]) {
      expect((await send(agent, 'post', '/api/admin/members', { user: user() })).status).toBe(403);
    }
    expect(await User.countDocuments({ email: 'new.member@boss.test' })).toBe(0);
  });

  it('warns when the first membership puts the trainer over the limit', async () => {
    await (
      await import('./models/business-settings')
    ).BusinessSettings.create({ trainerClientLimit: 1 });
    await sell(admin, {
      memberId: id(await newMember()),
      planId: id(cat.plans.gym3),
      batchId: id(cat.batches.morning),
    });
    const res = await send(admin, 'post', '/api/admin/members', {
      user: user(),
      membership: membership({ planId: id(cat.plans.gym3), batchId: id(cat.batches.morning) }),
    });
    expect(res.body.warnings).toEqual(['trainer_over_limit']);
  });
});
