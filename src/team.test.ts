import { randomUUID } from 'node:crypto';
import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import {
  myWorkSchema,
  staffTargetsSchema,
  taskSchema,
  tasksResponseSchema,
  type StaffTarget,
  type Task,
} from './contract';
import { AuditLog } from './models/audit-log';
import { Inquiry } from './models/inquiry';
import { StaffTarget as StaffTargetModel } from './models/staff-target';
import { StaffTask } from './models/staff-task';
import { User } from './models/user';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import {
  FIN_NOW,
  clearFinance,
  insertMembership,
  insertPayment,
  newMember,
  syncFinanceIndexes,
} from './test/finance-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { seedInquiry, syncInquiryIndexes } from './test/inquiry-helpers';
import { createTrainer, send } from './test/roster-helpers';
import { clearTeam, syncTeamIndexes } from './test/team-helpers';

type Agent = ReturnType<typeof request.agent>;
let now = FIN_NOW; // 11:30 IST on 2026-12-17
const app = createApp({ env: testEnv(), clock: () => now });
let owner: Agent;
let admin: Agent; // Priya
let admin2: Agent; // Asha
let trainer: Agent; // Rahul
let trainer2: Agent;
let member: Agent;
let ids: Record<'owner' | 'admin' | 'admin2' | 'trainer' | 'trainer2' | 'member', string>;

beforeAll(async () => {
  await connectTestDb();
  await syncFinanceIndexes();
  await syncTeamIndexes();
  await syncInquiryIndexes();
  const o = await createUser('owner');
  const a = await createUser('admin', { firstName: 'Priya' });
  const a2 = await createUser('admin', { firstName: 'Asha', email: 'asha@boss.test', phone: null });
  const t = await createTrainer('Rahul');
  const t2 = await createTrainer('Neha');
  const m = await createUser('member');
  ids = {
    owner: String(o._id),
    admin: String(a._id),
    admin2: String(a2._id),
    trainer: String(t._id),
    trainer2: String(t2._id),
    member: String(m._id),
  };
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  admin2 = await loginAs(app, 'admin', 'asha@boss.test');
  trainer = await loginAs(app, 'trainer', 'rahul@boss.test');
  trainer2 = await loginAs(app, 'trainer', 'neha@boss.test');
  member = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  now = FIN_NOW;
  await User.updateMany({}, { status: 'active' }); // a test may suspend someone
  await Promise.all([clearFinance(), clearTeam(), Inquiry.deleteMany({}), AuditLog.deleteMany({})]);
});

const putTarget = (agent: Agent, over: Record<string, unknown> = {}) =>
  send(agent, 'put', '/api/admin/staff-targets', {
    staffId: ids.admin,
    month: '2026-12',
    metric: 'memberships_sold',
    target: 10,
    ...over,
  });
const targets = async (query = '') => {
  const res = await owner.get(`/api/admin/staff-targets${query}`);
  expect(res.status).toBe(200);
  expect(staffTargetsSchema.safeParse(res.body).success).toBe(true);
  return res.body.targets as StaffTarget[];
};
const find = (list: StaffTarget[], staffId: string, metric: string, label: string | null = null) =>
  list.find((t) => t.staff.id === staffId && t.metric === metric && t.label === label);

describe('staff targets: who may (ANA-14)', () => {
  it('is owner only to read, set and delete', async () => {
    const t = await putTarget(owner);
    for (const agent of [admin, trainer, member]) {
      expect((await agent.get('/api/admin/staff-targets')).status).toBe(403);
      expect((await putTarget(agent)).status).toBe(403);
      expect(
        (await send(agent, 'delete', `/api/admin/staff-targets/${t.body.target.id}`)).status,
      ).toBe(403);
    }
    expect(await StaffTargetModel.countDocuments()).toBe(1);
  });

  it('gives a target to an active admin or trainer only', async () => {
    for (const staffId of [ids.owner, ids.member, 'nope', '64f1a2b3c4d5e6f708192a3b']) {
      const res = await putTarget(owner, { staffId });
      expect([res.status, res.body.error.code], staffId).toEqual([400, 'staff_invalid']);
    }
    await User.updateOne({ _id: ids.admin2 }, { status: 'suspended' });
    expect((await putTarget(owner, { staffId: ids.admin2 })).body.error.code).toBe('staff_invalid');
    await User.updateOne({ _id: ids.admin2 }, { status: 'active' });
    expect((await putTarget(owner, { staffId: ids.admin2 })).status).toBe(200);
  });

  it('keeps each metric to the role that can have it (400 metric_not_for_role)', async () => {
    const cases: [string, string, number][] = [
      [ids.admin, 'active_clients', 5],
      [ids.trainer, 'memberships_sold', 5],
      [ids.trainer, 'renewals_sold', 5],
      [ids.trainer, 'leads_converted', 5],
      [ids.trainer, 'collections', 500000],
    ];
    for (const [staffId, metric, target] of cases) {
      const res = await putTarget(owner, { staffId, metric, target });
      expect([res.status, res.body.error.code], metric).toEqual([400, 'metric_not_for_role']);
    }
    expect(
      (await putTarget(owner, { staffId: ids.trainer, metric: 'active_clients' })).status,
    ).toBe(200);
    expect(
      (await putTarget(owner, { staffId: ids.admin, metric: 'collections', target: 15000000 }))
        .status,
    ).toBe(200);
    expect(await StaffTargetModel.countDocuments()).toBe(2);
  });

  it('needs a label for custom, and none for the rest', async () => {
    expect((await putTarget(owner, { metric: 'custom' })).status).toBe(400);
    expect((await putTarget(owner, { metric: 'memberships_sold', label: 'x' })).status).toBe(400);
    expect(
      (
        await putTarget(owner, {
          staffId: ids.trainer,
          metric: 'custom',
          label: 'PT upsells',
          target: 5,
        })
      ).status,
    ).toBe(200);
  });

  it('plans up to three months ahead, not four (IST month)', async () => {
    expect((await putTarget(owner, { month: '2027-03' })).status).toBe(200);
    const res = await putTarget(owner, { month: '2027-04' });
    expect([res.status, res.body.error.code]).toEqual([400, 'month_invalid']);
    now = new Date('2026-12-31T18:31:00Z'); // 1 January in IST
    expect((await putTarget(owner, { month: '2027-04' })).status).toBe(200);
  });

  it('replaces the same staff, month, metric and label instead of adding a row, keeping typed progress', async () => {
    const first = await putTarget(owner, {
      staffId: ids.trainer,
      metric: 'custom',
      label: 'PT upsells',
      target: 5,
    });
    expect(first.status).toBe(200);
    expect(
      (
        await send(trainer, 'patch', `/api/staff/me/targets/${first.body.target.id}/progress`, {
          manualProgress: 2,
        })
      ).status,
    ).toBe(200);
    const again = await putTarget(owner, {
      staffId: ids.trainer,
      metric: 'custom',
      label: 'pt UPSELLS',
      target: 8,
    });
    expect(again.body.target).toMatchObject({
      id: first.body.target.id,
      target: 8,
      actual: 2,
      label: 'pt UPSELLS',
    });
    // A second custom target in the same month is a separate row.
    await putTarget(owner, {
      staffId: ids.trainer,
      metric: 'custom',
      label: 'Referrals',
      target: 3,
    });
    expect(await StaffTargetModel.countDocuments()).toBe(2);
  });

  it('deletes a target, 404 for an unknown one, and audits ids and the metric only', async () => {
    const t = (
      await putTarget(owner, {
        staffId: ids.trainer,
        metric: 'custom',
        label: 'Secret goal',
        target: 5,
      })
    ).body.target;
    expect((await send(owner, 'delete', `/api/admin/staff-targets/${t.id}`)).status).toBe(204);
    expect((await send(owner, 'delete', `/api/admin/staff-targets/${t.id}`)).status).toBe(404);
    expect((await send(owner, 'delete', '/api/admin/staff-targets/nope')).body.error.code).toBe(
      'target_not_found',
    );
    const rows = await AuditLog.find({ action: /^staff_target\./ })
      .sort({ _id: 1 })
      .lean();
    expect(rows.map((r) => r.action)).toEqual(['staff_target.set', 'staff_target.delete']);
    for (const r of rows) {
      expect(r.after).toEqual({ staffId: ids.trainer, month: '2026-12', metric: 'custom' });
    }
    expect(JSON.stringify(rows)).not.toContain('Secret goal');
  });
});

describe('staff targets: actuals from the data (ANA-14)', () => {
  /** Priya sells and collects; Asha does the same, so the totals must be per person. */
  async function seedSales() {
    const m = await Promise.all(
      ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'].map((n) => newMember(`Act${n}`)),
    );
    const sold = (i: number, over: Record<string, unknown>) =>
      insertMembership(String(m[i]!._id), '2027-03-01', {
        source: 'sale',
        kind: 'new',
        soldBy: ids.admin,
        soldOn: '2026-12-05',
        startDate: '2026-12-05',
        ...over,
      });
    const a = await sold(0, {});
    await sold(1, { soldOn: '2026-12-31' });
    const r = await sold(2, { kind: 'renewal' });
    await sold(3, { voidedAt: new Date('2026-12-06T00:00:00Z') }); // void: out
    await sold(4, { source: 'migrated' }); // migrated: not a sale
    await sold(5, { soldOn: '2026-11-30' }); // November
    await sold(6, { soldBy: ids.admin2 }); // somebody else
    const pay = (ms: { _id: unknown }, who: string, over: Record<string, unknown>) =>
      insertPayment(String(ms._id), String(m[0]!._id), { recordedBy: who, ...over });
    await pay(a, ids.admin, { amountPaise: 100000, receivedOn: '2026-12-05' });
    await pay(r, ids.admin, { amountPaise: 250000, receivedOn: '2026-12-31' });
    await pay(a, ids.admin, { amountPaise: 90000, receivedOn: '2026-12-06', voidedAt: new Date() });
    await pay(a, ids.admin, { amountPaise: 70000, receivedOn: '2026-11-30' });
    await pay(a, ids.admin2, { amountPaise: 50000, receivedOn: '2026-12-07' });
    return m;
  }

  it('counts the memberships and renewals a person sold and the money they collected this month', async () => {
    await seedSales();
    for (const [metric, target] of [
      ['memberships_sold', 10],
      ['renewals_sold', 4],
      ['collections', 15000000],
    ] as const) {
      await putTarget(owner, { staffId: ids.admin, metric, target });
    }
    await putTarget(owner, { staffId: ids.admin2, metric: 'memberships_sold', target: 10 });
    const list = await targets();
    expect(find(list, ids.admin, 'memberships_sold')).toMatchObject({
      actual: 3,
      unit: 'count',
      target: 10,
    });
    expect(find(list, ids.admin, 'renewals_sold')!.actual).toBe(1);
    expect(find(list, ids.admin, 'collections')).toMatchObject({ actual: 350000, unit: 'paise' });
    expect(find(list, ids.admin2, 'memberships_sold')!.actual).toBe(1);
    // November's figures are separate.
    await putTarget(owner, { month: '2026-11', metric: 'memberships_sold' });
    await putTarget(owner, { month: '2026-11', metric: 'collections', target: 100000 });
    const nov = await targets('?month=2026-11');
    expect(find(nov, ids.admin, 'memberships_sold')!.actual).toBe(1);
    expect(find(nov, ids.admin, 'collections')!.actual).toBe(70000);
  });

  it('counts enrolments by who closed them, with the IST month edges', async () => {
    const enrolled = (closedAt: string, closedBy = ids.admin) =>
      seedInquiry({ status: 'enrolled', closedBy, closedAt: new Date(closedAt) });
    await enrolled('2026-12-31T18:29:59Z'); // 23:59:59 on 31 December IST: December
    await enrolled('2026-12-31T18:30:00Z'); // 1 January IST: January
    await enrolled('2026-11-30T18:30:00Z'); // 1 December IST: December
    await enrolled('2026-11-30T18:29:59Z'); // 30 November IST: November
    await enrolled('2026-12-10T05:00:00Z', ids.admin2);
    await seedInquiry({
      status: 'lost',
      closedBy: ids.admin,
      closedAt: new Date('2026-12-10T05:00:00Z'),
    });
    await putTarget(owner, { metric: 'leads_converted', target: 5 });
    await putTarget(owner, { metric: 'leads_converted', month: '2027-01', target: 5 });
    expect(find(await targets(), ids.admin, 'leads_converted')!.actual).toBe(2);
    expect(find(await targets('?month=2027-01'), ids.admin, 'leads_converted')!.actual).toBe(1);
  });

  it("counts a trainer's clients on the day: active memberships only, each member once", async () => {
    const [a, b, c, d, e] = await Promise.all(
      ['T1', 'T2', 'T3', 'T4', 'T5'].map((n) => newMember(`Cl${n}`)),
    );
    const mine = (
      m: { _id: unknown },
      start: string,
      end: string,
      over: Record<string, unknown> = {},
    ) =>
      insertMembership(String(m._id), end, { trainerId: ids.trainer, startDate: start, ...over });
    await mine(a!, '2026-11-01', '2027-01-30');
    await mine(a!, '2026-12-01', '2027-02-28'); // the same member again: one client
    await mine(b!, '2026-12-17', '2027-03-16'); // starts today
    await mine(c!, '2026-12-18', '2027-03-17'); // upcoming: not yet
    await mine(d!, '2026-09-01', '2026-12-16'); // ended yesterday
    await mine(e!, '2026-11-01', '2027-01-30', { voidedAt: new Date() }); // void
    await insertMembership(String(e!._id), '2027-01-30', {
      trainerId: ids.trainer2,
      startDate: '2026-11-01',
    });
    await putTarget(owner, { staffId: ids.trainer, metric: 'active_clients', target: 20 });
    await putTarget(owner, { staffId: ids.trainer2, metric: 'active_clients', target: 20 });
    await putTarget(owner, {
      staffId: ids.trainer,
      metric: 'active_clients',
      target: 20,
      month: '2026-11',
    });
    const list = await targets();
    expect(find(list, ids.trainer, 'active_clients')!.actual).toBe(2);
    expect(find(list, ids.trainer2, 'active_clients')!.actual).toBe(1);
    // November is measured on its last day (30th): the first member's first membership and the one that ended on 16 December.
    expect(find(await targets('?month=2026-11'), ids.trainer, 'active_clients')!.actual).toBe(2);
  });

  it('shows typed progress for custom targets and zero when nothing happened', async () => {
    await putTarget(owner, { metric: 'collections', target: 100000 });
    expect(find(await targets(), ids.admin, 'collections')!.actual).toBe(0);
    const c = await putTarget(owner, {
      staffId: ids.admin,
      metric: 'custom',
      label: 'Reviews',
      target: 4,
    });
    expect(c.body.target).toMatchObject({ actual: 0, unit: 'count', label: 'Reviews' });
  });

  it('lists a month for everyone by name, current month by default, and holds no contact data', async () => {
    await putTarget(owner, { staffId: ids.trainer, metric: 'active_clients', target: 20 });
    await putTarget(owner, { staffId: ids.admin, metric: 'memberships_sold' });
    await putTarget(owner, { staffId: ids.admin, metric: 'memberships_sold', month: '2027-01' });
    const res = await owner.get('/api/admin/staff-targets');
    expect(res.body.targets.map((t: StaffTarget) => t.staff.firstName)).toEqual(['Priya', 'Rahul']);
    assertNoPersonalData(res.body);
    expect((await owner.get('/api/admin/staff-targets?month=2027-01')).body.targets).toHaveLength(
      1,
    );
    expect((await owner.get('/api/admin/staff-targets?month=2026-13')).status).toBe(400);
  });
});

describe('typed progress on a custom target (ANA-14)', () => {
  const custom = async () =>
    (
      await putTarget(owner, {
        staffId: ids.trainer,
        metric: 'custom',
        label: 'PT upsells',
        target: 5,
      })
    ).body.target as StaffTarget;
  const progress = (agent: Agent, id: string, body: object) =>
    send(agent, 'patch', `/api/staff/me/targets/${id}/progress`, body);

  it('lets the staff member set their own progress', async () => {
    const t = await custom();
    const res = await progress(trainer, t.id, { manualProgress: 3 });
    expect(res.status).toBe(200);
    expect(res.body.target).toMatchObject({ id: t.id, actual: 3, target: 5 });
    expect((await progress(trainer, t.id, { manualProgress: 0 })).body.target.actual).toBe(0);
    // Progress may pass the target.
    expect((await progress(trainer, t.id, { manualProgress: 9 })).body.target.actual).toBe(9);
  });

  it("refuses a measured metric (409 not_custom), someone else's target (403) and an unknown one (404)", async () => {
    const t = await custom();
    const measured = (await putTarget(owner, { staffId: ids.trainer, metric: 'active_clients' }))
      .body.target;
    const res = await progress(trainer, measured.id, { manualProgress: 3 });
    expect([res.status, res.body.error.code]).toEqual([409, 'not_custom']);
    const other = await progress(trainer2, t.id, { manualProgress: 3 });
    expect([other.status, other.body.error.code]).toEqual([403, 'not_your_target']);
    expect(
      (await progress(trainer, '64f1a2b3c4d5e6f708192a3b', { manualProgress: 1 })).status,
    ).toBe(404);
    expect((await progress(trainer, t.id, { manualProgress: -1 })).status).toBe(400);
    expect((await progress(trainer, t.id, { manualProgress: 1.5 })).status).toBe(400);
    expect((await progress(owner, t.id, { manualProgress: 1 })).status).toBe(403);
    expect((await progress(member, t.id, { manualProgress: 1 })).status).toBe(403);
    expect((await StaffTargetModel.findById(t.id).lean())!.manualProgress).toBe(0);
  });
});

const makeTask = (agent: Agent, over: Record<string, unknown> = {}) =>
  send(agent, 'post', '/api/admin/tasks', {
    clientId: randomUUID(),
    title: 'Call the lapsed members',
    assigneeId: ids.trainer,
    ...over,
  });

describe('tasks: create and list (ANA-15)', () => {
  it('is for owner and admin only', async () => {
    const t = (await makeTask(owner)).body.task as Task;
    for (const agent of [trainer, member]) {
      expect((await makeTask(agent)).status).toBe(403);
      expect((await agent.get('/api/admin/tasks')).status).toBe(403);
      expect((await send(agent, 'patch', `/api/admin/tasks/${t.id}`, { title: 'x' })).status).toBe(
        403,
      );
      expect((await send(agent, 'delete', `/api/admin/tasks/${t.id}`)).status).toBe(403);
    }
  });

  it('creates a task in Plan with public names only, and audits the assignee id', async () => {
    const res = await makeTask(owner, { note: 'Start with the overdue list', dueOn: '2026-12-20' });
    expect(res.status).toBe(201);
    expect(taskSchema.safeParse(res.body.task).success).toBe(true);
    expect(res.body.task).toMatchObject({
      title: 'Call the lapsed members',
      note: 'Start with the overdue list',
      status: 'plan',
      dueOn: '2026-12-20',
      doneAt: null,
      overdue: false,
      assignee: { id: ids.trainer, firstName: 'Rahul', role: 'trainer' },
      createdBy: { id: ids.owner, role: 'owner' },
    });
    assertNoPersonalData(res.body);
    const rows = await AuditLog.find({ action: 'task.create' }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toEqual({ assigneeId: ids.trainer });
    expect(JSON.stringify(rows)).not.toContain('lapsed');
  });

  it('is idempotent on the client id', async () => {
    const clientId = randomUUID();
    const first = await makeTask(owner, { clientId });
    const again = await makeTask(owner, { clientId, title: 'Changed' });
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.body.task.id).toBe(first.body.task.id);
    expect(again.body.task.title).toBe('Call the lapsed members');
    expect(await StaffTask.countDocuments()).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'task.create' })).toBe(1);
  });

  it('lets an admin assign to themself and trainers, never the owner or another admin', async () => {
    expect((await makeTask(admin, { assigneeId: ids.admin })).status).toBe(201);
    expect((await makeTask(admin, { assigneeId: ids.trainer2 })).status).toBe(201);
    for (const assigneeId of [ids.owner, ids.admin2]) {
      const res = await makeTask(admin, { assigneeId });
      expect([res.status, res.body.error.code]).toEqual([403, 'assignee_not_allowed']);
    }
    expect((await makeTask(admin, { assigneeId: ids.member })).body.error.code).toBe(
      'assignee_invalid',
    );
    expect((await makeTask(admin, { assigneeId: 'nope' })).body.error.code).toBe(
      'assignee_invalid',
    );
    // The owner may give a task to an admin, but not to a member or themself.
    expect((await makeTask(owner, { assigneeId: ids.admin2 })).status).toBe(201);
    expect((await makeTask(owner, { assigneeId: ids.member })).status).toBe(400);
    expect((await makeTask(owner, { assigneeId: ids.owner })).status).toBe(400);
    await User.updateOne({ _id: ids.trainer2 }, { status: 'suspended' });
    expect((await makeTask(owner, { assigneeId: ids.trainer2 })).body.error.code).toBe(
      'assignee_invalid',
    );
  });

  it('checks the title, note and date', async () => {
    expect((await makeTask(owner, { title: '   ' })).status).toBe(400);
    expect((await makeTask(owner, { title: 'x'.repeat(121) })).status).toBe(400);
    expect((await makeTask(owner, { title: 'x'.repeat(120) })).status).toBe(201);
    expect((await makeTask(owner, { note: 'x'.repeat(501) })).status).toBe(400);
    expect((await makeTask(owner, { dueOn: '2026-02-30' })).status).toBe(400);
    expect((await makeTask(owner, { clientId: 'nope' })).status).toBe(400);
  });

  it('filters by assignee and status, newest change first, and flags overdue on the IST day', async () => {
    const a = (await makeTask(owner, { title: 'A', dueOn: '2026-12-16' })).body.task as Task;
    const b = (await makeTask(owner, { title: 'B', dueOn: '2026-12-17', assigneeId: ids.admin }))
      .body.task as Task;
    await makeTask(owner, { title: 'C' });
    await send(owner, 'patch', `/api/admin/tasks/${b.id}`, { status: 'in_progress' });
    const all = await admin.get('/api/admin/tasks');
    expect(tasksResponseSchema.safeParse(all.body).success).toBe(true);
    expect(all.body.tasks.map((t: Task) => t.title)).toEqual(['B', 'C', 'A']);
    const by = (t: Task[], title: string) => t.find((x) => x.title === title)!;
    expect(by(all.body.tasks, 'A').overdue).toBe(true); // due yesterday
    expect(by(all.body.tasks, 'B').overdue).toBe(false); // due today
    const mine = await owner.get(`/api/admin/tasks?assigneeId=${ids.admin}`);
    expect(mine.body.tasks.map((t: Task) => t.title)).toEqual(['B']);
    expect((await owner.get('/api/admin/tasks?status=plan')).body.tasks).toHaveLength(2);
    expect((await owner.get('/api/admin/tasks?assigneeId=nope')).body.tasks).toEqual([]);
    expect((await owner.get('/api/admin/tasks?status=late')).status).toBe(400);
    // After 23:59 IST on the 17th, B (due the 17th) is overdue; a done task never is.
    now = new Date('2026-12-17T18:31:00Z');
    let later = (await owner.get('/api/admin/tasks')).body.tasks as Task[];
    expect(by(later, 'B').overdue).toBe(true);
    await send(owner, 'patch', `/api/admin/tasks/${a.id}`, { status: 'done' });
    later = (await owner.get('/api/admin/tasks')).body.tasks as Task[];
    expect(by(later, 'A')).toMatchObject({ status: 'done', overdue: false });
  });
});

describe('tasks: change, move and delete (ANA-15)', () => {
  it('moves between Plan, In progress and Done in any direction and records when it was done', async () => {
    const t = (await makeTask(owner)).body.task as Task;
    const move = (agent: Agent, status: string) =>
      send(agent, 'post', `/api/staff/me/tasks/${t.id}/status`, { status });
    const done = await move(trainer, 'done');
    expect(done.status).toBe(200);
    expect(done.body.task).toMatchObject({ status: 'done', doneAt: FIN_NOW.toISOString() });
    // A second "done" later keeps the first time.
    now = new Date('2026-12-18T06:00:00Z');
    expect((await move(trainer, 'done')).body.task.doneAt).toBe(FIN_NOW.toISOString());
    const back = await move(trainer, 'in_progress');
    expect(back.body.task).toMatchObject({ status: 'in_progress', doneAt: null });
    expect((await move(trainer, 'plan')).body.task.status).toBe('plan');
    expect((await move(trainer, 'done')).body.task.doneAt).toBe('2026-12-18T06:00:00.000Z');
    expect((await move(trainer, 'late')).status).toBe(400);
  });

  it('lets only the assignee use the staff route (403 for the creator, others, owner, member)', async () => {
    const t = (await makeTask(admin, { assigneeId: ids.trainer })).body.task as Task;
    const move = (agent: Agent) =>
      send(agent, 'post', `/api/staff/me/tasks/${t.id}/status`, { status: 'done' });
    for (const agent of [admin, admin2, trainer2]) {
      const res = await move(agent);
      expect([res.status, res.body.error.code]).toEqual([403, 'not_your_task']);
    }
    for (const agent of [owner, member]) expect((await move(agent)).status).toBe(403);
    expect(
      (
        await send(trainer, 'post', '/api/staff/me/tasks/64f1a2b3c4d5e6f708192a3b/status', {
          status: 'done',
        })
      ).status,
    ).toBe(404);
    expect((await StaffTask.findById(t.id).lean())!.status).toBe('plan');
    expect((await move(trainer)).status).toBe(200);
  });

  it('lets the owner, the creator and the assignee change a task on the admin route, nobody else', async () => {
    const t = (await makeTask(admin, { assigneeId: ids.trainer })).body.task as Task;
    const patch = (agent: Agent, body: object) =>
      send(agent, 'patch', `/api/admin/tasks/${t.id}`, body);
    expect((await patch(admin, { title: 'By creator' })).status).toBe(200);
    expect((await patch(owner, { note: 'By owner' })).status).toBe(200);
    const stranger = await patch(admin2, { title: 'Nope' });
    expect([stranger.status, stranger.body.error.code]).toEqual([403, 'task_forbidden']);
    // An admin who is the assignee may change it, though they did not create it.
    const own = (await makeTask(owner, { assigneeId: ids.admin2 })).body.task as Task;
    expect(
      (await send(admin2, 'patch', `/api/admin/tasks/${own.id}`, { status: 'in_progress' })).status,
    ).toBe(200);
    expect(await StaffTask.findById(t.id).lean()).toMatchObject({
      title: 'By creator',
      note: 'By owner',
    });
    expect((await patch(owner, {})).status).toBe(400);
    expect(
      (await send(owner, 'patch', '/api/admin/tasks/64f1a2b3c4d5e6f708192a3b', { title: 'x' }))
        .status,
    ).toBe(404);
  });

  it('re-assigns under the same rules, clears the due date, and audits field names only', async () => {
    const t = (await makeTask(admin, { dueOn: '2026-12-20', title: 'Private title' })).body
      .task as Task;
    const patch = (agent: Agent, body: object) =>
      send(agent, 'patch', `/api/admin/tasks/${t.id}`, body);
    expect((await patch(admin, { assigneeId: ids.admin2 })).body.error.code).toBe(
      'assignee_not_allowed',
    );
    const moved = await patch(admin, { assigneeId: ids.trainer2, dueOn: null, status: 'done' });
    expect(moved.status).toBe(200);
    expect(moved.body.task).toMatchObject({
      assignee: { id: ids.trainer2 },
      dueOn: null,
      status: 'done',
      doneAt: FIN_NOW.toISOString(),
    });
    const rows = await AuditLog.find({ action: 'task.update' }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toEqual({ changed: ['assigneeId', 'dueOn', 'status'] });
    expect(JSON.stringify(rows)).not.toContain('Private');
  });

  it('deletes for the creator and the owner only', async () => {
    const t = (await makeTask(admin)).body.task as Task;
    const del = (agent: Agent, id = t.id) => send(agent, 'delete', `/api/admin/tasks/${id}`);
    expect((await del(admin2)).body.error.code).toBe('task_forbidden');
    expect((await del(admin)).status).toBe(204);
    expect((await del(admin)).status).toBe(404);
    const owned = (await makeTask(admin)).body.task as Task;
    expect((await del(owner, owned.id)).status).toBe(204);
    expect(await StaffTask.countDocuments()).toBe(0);
    const rows = await AuditLog.find({ action: 'task.delete' }).lean();
    expect(rows).toHaveLength(2);
    expect(rows[0]!.after).toEqual({ assigneeId: ids.trainer });
  });
});

describe('GET /staff/me/work and the open count (ANA-16)', () => {
  it('is for admins and trainers only', async () => {
    for (const agent of [owner, member]) {
      expect((await agent.get('/api/staff/me/work')).status).toBe(403);
      expect((await agent.get('/api/staff/me/tasks/open-count')).status).toBe(403);
    }
    expect((await admin.get('/api/staff/me/work')).status).toBe(200);
    expect((await trainer.get('/api/staff/me/work')).status).toBe(200);
  });

  it('shows only my own targets and tasks, with actuals, for this month by default', async () => {
    await putTarget(owner, { staffId: ids.trainer, metric: 'active_clients', target: 20 });
    await putTarget(owner, {
      staffId: ids.trainer,
      metric: 'active_clients',
      target: 9,
      month: '2027-01',
    });
    await putTarget(owner, { staffId: ids.trainer2, metric: 'active_clients', target: 20 });
    await putTarget(owner, { staffId: ids.admin, metric: 'collections', target: 100000 });
    await makeTask(owner, { title: 'Mine', assigneeId: ids.trainer });
    await makeTask(owner, { title: 'Hers', assigneeId: ids.trainer2 });
    await makeTask(admin, { title: 'Made by admin for Rahul', assigneeId: ids.trainer });
    const res = await trainer.get('/api/staff/me/work');
    expect(res.status).toBe(200);
    expect(myWorkSchema.safeParse(res.body).success).toBe(true);
    expect(res.body.month).toBe('2026-12');
    expect(res.body.targets).toHaveLength(1);
    expect(res.body.targets[0]).toMatchObject({
      staff: { id: ids.trainer },
      metric: 'active_clients',
      target: 20,
    });
    expect(res.body.tasks.map((t: Task) => t.title).sort()).toEqual([
      'Made by admin for Rahul',
      'Mine',
    ]);
    assertNoPersonalData(res.body);
    const jan = await trainer.get('/api/staff/me/work?month=2027-01');
    expect(jan.body.targets).toHaveLength(1);
    expect(jan.body.targets[0].target).toBe(9);
    const mineAdmin = await admin.get('/api/staff/me/work');
    expect(mineAdmin.body.targets.map((t: StaffTarget) => t.metric)).toEqual(['collections']);
    expect(mineAdmin.body.tasks).toEqual([]);
    expect((await trainer.get('/api/staff/me/work?month=bad')).status).toBe(400);
  });

  it("counts my tasks that are not done, and nobody else's", async () => {
    const count = async (agent: Agent) =>
      (await agent.get('/api/staff/me/tasks/open-count')).body.count;
    expect(await count(trainer)).toBe(0);
    const a = (await makeTask(owner)).body.task as Task;
    await makeTask(owner);
    await makeTask(owner, { assigneeId: ids.trainer2 });
    expect(await count(trainer)).toBe(2);
    expect(await count(trainer2)).toBe(1);
    await send(trainer, 'post', `/api/staff/me/tasks/${a.id}/status`, { status: 'done' });
    expect(await count(trainer)).toBe(1);
    await send(trainer, 'post', `/api/staff/me/tasks/${a.id}/status`, { status: 'in_progress' });
    expect(await count(trainer)).toBe(2);
  });
});
