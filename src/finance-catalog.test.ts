import { randomUUID } from 'node:crypto';
import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { AuditLog } from './models/audit-log';
import { Mode } from './models/mode';
import { createUser, loginAs } from './test/auth-helpers';
import {
  FIN_NOW,
  clearFinance,
  seedCatalog,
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
let member: Agent;
let cat: SeededCatalog;

beforeAll(async () => {
  await connectTestDb();
  await syncFinanceIndexes();
  for (const r of ['owner', 'admin', 'trainer', 'member'] as const) await createUser(r);
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  member = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  await clearFinance();
  await AuditLog.deleteMany({});
  cat = await seedCatalog();
});

const id = (x: { _id: unknown }) => String(x._id);

describe('GET /admin/catalog (FIN-01, FIN-02)', () => {
  it('returns modes with presets, plans, batches with enrolment, and offers', async () => {
    const res = await admin.get('/api/admin/catalog');
    expect(res.status).toBe(200);
    const { modes, plans, batches, offers } = res.body;
    expect(modes.map((m: { name: string }) => m.name)).toEqual(['Gym', 'Pilates']);
    expect(modes[0].preset).toEqual({
      planId: id(cat.plans.gym3),
      batchId: id(cat.batches.morning),
      trainerId: id(cat.rahul),
      feePaise: 400000,
    });
    expect(modes[1].preset).toMatchObject({ planId: id(cat.plans.pil1), feePaise: 300000 });
    expect(plans).toHaveLength(6);
    expect(plans[0]).toMatchObject({ durationMonths: 1, feePaise: 150000, active: true });
    expect(batches.find((b: { name: string }) => b.name === 'Morning floor')).toMatchObject({
      days: [1, 2, 3, 4, 5, 6],
      startTime: '06:00',
      endTime: '10:00',
      capacity: 60,
      enrolled: 0,
      trainer: { id: id(cat.rahul), firstName: 'Rahul', role: 'trainer' },
    });
    expect(offers).toHaveLength(3);
  });

  it('has no preset for a mode without an active default plan', async () => {
    await send(owner, 'patch', `/api/admin/plans/${id(cat.plans.gym3)}`, { active: false });
    const { modes } = (await owner.get('/api/admin/catalog')).body;
    expect(modes[0].preset).toBeNull();
    expect(modes[0].defaultPlanId).toBe(id(cat.plans.gym3));
  });

  it('is for owner and admin only', async () => {
    expect((await owner.get('/api/admin/catalog')).status).toBe(200);
    expect((await trainer.get('/api/admin/catalog')).status).toBe(403);
    expect((await member.get('/api/admin/catalog')).status).toBe(403);
  });
});

describe('modes', () => {
  it('creates once per clientId and keeps names unique ignoring case', async () => {
    const clientId = randomUUID();
    const a = await send(owner, 'post', '/api/admin/modes', { clientId, name: 'Zumba' });
    expect(a.status).toBe(201);
    expect(a.body.mode).toMatchObject({ name: 'Zumba', active: true, preset: null });
    const replay = await send(owner, 'post', '/api/admin/modes', { clientId, name: 'Zumba' });
    expect([replay.status, replay.body.mode.id]).toEqual([200, a.body.mode.id]);
    const dup = await send(owner, 'post', '/api/admin/modes', {
      clientId: randomUUID(),
      name: ' zumba ',
    });
    expect([dup.status, dup.body.error.code]).toEqual([409, 'name_taken']);
  });

  it('renames, archives and sets defaults of its own mode only', async () => {
    const m = id(cat.gym);
    const ok = await send(owner, 'patch', `/api/admin/modes/${m}`, {
      name: 'Gym floor',
      defaultPlanId: id(cat.plans.gym12),
      defaultBatchId: id(cat.batches.evening),
    });
    expect(ok.status).toBe(200);
    expect(ok.body.mode).toMatchObject({
      name: 'Gym floor',
      preset: { planId: id(cat.plans.gym12), batchId: id(cat.batches.evening), trainerId: null },
    });
    const wrongPlan = await send(owner, 'patch', `/api/admin/modes/${m}`, {
      defaultPlanId: id(cat.plans.pil1),
    });
    expect([wrongPlan.status, wrongPlan.body.error.code]).toEqual([400, 'mode_mismatch']);
    const wrongBatch = await send(owner, 'patch', `/api/admin/modes/${m}`, {
      defaultBatchId: id(cat.batches.seven),
    });
    expect([wrongBatch.status, wrongBatch.body.error.code]).toEqual([400, 'mode_mismatch']);
    const clear = await send(owner, 'patch', `/api/admin/modes/${m}`, { defaultBatchId: null });
    expect(clear.body.mode.preset.batchId).toBeNull();
    const clash = await send(owner, 'patch', `/api/admin/modes/${m}`, { name: 'PILATES' });
    expect([clash.status, clash.body.error.code]).toEqual([409, 'name_taken']);
    const archived = await send(owner, 'patch', `/api/admin/modes/${m}`, { active: false });
    expect(archived.body.mode).toMatchObject({ active: false, preset: null });
  });

  it('answers 404 mode_not_found for an unknown or malformed id', async () => {
    for (const bad of ['64b000000000000000000000', 'nope']) {
      const res = await send(owner, 'patch', `/api/admin/modes/${bad}`, { active: false });
      expect([res.status, res.body.error.code]).toEqual([404, 'mode_not_found']);
    }
  });
});

describe('plans', () => {
  const body = (over: object = {}) => ({
    clientId: randomUUID(),
    modeId: id(cat.gym),
    name: 'Gym 6 months',
    durationMonths: 6,
    feePaise: 700000,
    ...over,
  });

  it('creates, replays and rejects a duplicate name within the mode', async () => {
    const input = body();
    const a = await send(owner, 'post', '/api/admin/plans', input);
    expect(a.status).toBe(201);
    expect(a.body.plan).toMatchObject({ durationMonths: 6, feePaise: 700000, active: true });
    expect((await send(owner, 'post', '/api/admin/plans', input)).status).toBe(200);
    const dup = await send(owner, 'post', '/api/admin/plans', body({ name: 'gym 6 MONTHS' }));
    expect([dup.status, dup.body.error.code]).toEqual([409, 'name_taken']);
    const other = await send(owner, 'post', '/api/admin/plans', body({ modeId: id(cat.pilates) }));
    expect(other.status).toBe(201);
    const nomode = await send(
      owner,
      'post',
      '/api/admin/plans',
      body({ modeId: '64b000000000000000000000' }),
    );
    expect([nomode.status, nomode.body.error.code]).toEqual([404, 'mode_not_found']);
  });

  it('edits the fee and archives, and never deletes', async () => {
    const p = id(cat.plans.gym3);
    const edit = await send(owner, 'patch', `/api/admin/plans/${p}`, { feePaise: 450000 });
    expect(edit.body.plan.feePaise).toBe(450000);
    const off = await send(owner, 'patch', `/api/admin/plans/${p}`, { active: false });
    expect(off.body.plan.active).toBe(false);
    expect((await send(owner, 'delete', `/api/admin/plans/${p}`)).status).toBe(404);
    expect((await owner.get('/api/admin/catalog')).body.plans).toHaveLength(6);
    const missing = await send(owner, 'patch', '/api/admin/plans/64b000000000000000000000', {
      active: true,
    });
    expect([missing.status, missing.body.error.code]).toEqual([404, 'plan_not_found']);
  });

  it('refuses a bad duration or fee as a validation error', async () => {
    for (const over of [
      { durationMonths: 25 },
      { durationMonths: 0 },
      { feePaise: -1 },
      { feePaise: 10.5 },
    ]) {
      const res = await send(owner, 'post', '/api/admin/plans', body(over));
      expect([res.status, res.body.error.code]).toEqual([400, 'validation_error']);
    }
  });
});

describe('batches', () => {
  const body = (over: object = {}) => ({
    clientId: randomUUID(),
    modeId: id(cat.pilates),
    name: '6 PM',
    days: [3, 1, 5],
    startTime: '18:00',
    endTime: '19:00',
    trainerId: id(cat.neha),
    capacity: 12,
    ...over,
  });

  it('creates with sorted days, a trainer and an enrolment of zero', async () => {
    const res = await send(owner, 'post', '/api/admin/batches', body());
    expect(res.status).toBe(201);
    expect(res.body.batch).toMatchObject({
      days: [1, 3, 5],
      capacity: 12,
      enrolled: 0,
      trainer: { firstName: 'Neha' },
    });
  });

  it('rejects an end before the start, and a trainer who is not an active trainer', async () => {
    const t = await send(
      owner,
      'post',
      '/api/admin/batches',
      body({ startTime: '19:00', endTime: '18:30' }),
    );
    expect([t.status, t.body.error.code]).toEqual([400, 'time_invalid']);
    const same = await send(owner, 'post', '/api/admin/batches', body({ endTime: '18:00' }));
    expect([same.status, same.body.error.code]).toEqual([400, 'time_invalid']);
    for (const trainerId of [id(cat.gym), '64b000000000000000000000', 'x']) {
      const res = await send(owner, 'post', '/api/admin/batches', body({ trainerId }));
      expect([res.status, res.body.error.code]).toEqual([400, 'trainer_invalid']);
    }
    const staffUser = (await createUser('admin', { email: 'adm2@boss.test', phone: null })).id;
    const res = await send(owner, 'post', '/api/admin/batches', body({ trainerId: staffUser }));
    expect(res.body.error.code).toBe('trainer_invalid');
    const nomode = await send(
      owner,
      'post',
      '/api/admin/batches',
      body({ modeId: '64b000000000000000000000' }),
    );
    expect(nomode.body.error.code).toBe('mode_not_found');
  });

  it('edits the trainer, the times (against the stored ones) and capacity', async () => {
    const b = id(cat.batches.morning);
    const amit = await createTrainer('Amit');
    const ok = await send(owner, 'patch', `/api/admin/batches/${b}`, {
      trainerId: id(amit),
      capacity: 80,
    });
    expect(ok.body.batch).toMatchObject({ capacity: 80, trainer: { firstName: 'Amit' } });
    const bad = await send(owner, 'patch', `/api/admin/batches/${b}`, { endTime: '05:30' });
    expect([bad.status, bad.body.error.code]).toEqual([400, 'time_invalid']);
    const none = await send(owner, 'patch', `/api/admin/batches/${b}`, {
      trainerId: null,
      active: false,
    });
    expect(none.body.batch).toMatchObject({ trainer: null, active: false });
    const missing = await send(owner, 'patch', '/api/admin/batches/64b000000000000000000000', {
      active: true,
    });
    expect(missing.body.error.code).toBe('batch_not_found');
  });
});

describe('offers', () => {
  const body = (over: object = {}) => ({
    clientId: randomUUID(),
    name: 'Refer a friend',
    kind: 'flat',
    value: 20000,
    validFrom: '2026-12-01',
    validTo: '2026-12-31',
    planIds: [id(cat.plans.gym3)],
    ...over,
  });

  it('creates and edits an offer for all or some plans', async () => {
    const a = await send(owner, 'post', '/api/admin/offers', body());
    expect(a.status).toBe(201);
    expect(a.body.offer).toMatchObject({
      kind: 'flat',
      value: 20000,
      planIds: [id(cat.plans.gym3)],
    });
    const all = await send(owner, 'post', '/api/admin/offers', body({ planIds: undefined }));
    expect(all.body.offer.planIds).toEqual([]);
    const edit = await send(owner, 'patch', `/api/admin/offers/${a.body.offer.id}`, {
      kind: 'percent',
      value: 12,
      planIds: [],
      active: false,
    });
    expect(edit.body.offer).toMatchObject({
      kind: 'percent',
      value: 12,
      planIds: [],
      active: false,
    });
  });

  it('rejects reversed dates and unknown plans', async () => {
    const dates = await send(owner, 'post', '/api/admin/offers', body({ validFrom: '2027-01-01' }));
    expect([dates.status, dates.body.error.code]).toEqual([400, 'offer_dates_invalid']);
    const plans = await send(
      owner,
      'post',
      '/api/admin/offers',
      body({ planIds: ['64b000000000000000000000'] }),
    );
    expect([plans.status, plans.body.error.code]).toEqual([400, 'plan_invalid']);
    const o = id(cat.offers.newYear);
    const edit = await send(owner, 'patch', `/api/admin/offers/${o}`, { validTo: '2026-11-30' });
    expect(edit.body.error.code).toBe('offer_dates_invalid');
    const pct = await send(
      owner,
      'post',
      '/api/admin/offers',
      body({ kind: 'percent', value: 101 }),
    );
    expect(pct.body.error.code).toBe('validation_error');
    const gone = await send(owner, 'patch', '/api/admin/offers/64b000000000000000000000', {
      active: true,
    });
    expect(gone.body.error.code).toBe('offer_not_found');
  });
});

describe('catalog writes are owner only, with audit rows of ids (FIN-01)', () => {
  it('forbids admin, trainer and member on every write', async () => {
    const writes: [string, string, object][] = [
      ['post', '/api/admin/modes', { clientId: randomUUID(), name: 'X' }],
      ['patch', `/api/admin/modes/${id(cat.gym)}`, { active: false }],
      ['post', '/api/admin/plans', {}],
      ['patch', `/api/admin/plans/${id(cat.plans.gym3)}`, { active: false }],
      ['post', '/api/admin/batches', {}],
      ['patch', `/api/admin/batches/${id(cat.batches.morning)}`, { active: false }],
      ['post', '/api/admin/offers', {}],
      ['patch', `/api/admin/offers/${id(cat.offers.newYear)}`, { active: false }],
    ];
    for (const agent of [admin, trainer, member]) {
      for (const [method, url, b] of writes) {
        const res = await send(agent, method as 'post', url, b);
        expect(res.status, `${method} ${url}`).toBe(403);
      }
    }
    expect(await Mode.countDocuments({ active: false })).toBe(0);
  });

  it('writes one audit row per change, without names', async () => {
    await send(owner, 'post', '/api/admin/modes', { clientId: randomUUID(), name: 'Secretmode' });
    await send(owner, 'patch', `/api/admin/plans/${id(cat.plans.gym3)}`, {
      feePaise: 450000,
      name: 'Secretplan',
    });
    await send(owner, 'patch', `/api/admin/offers/${id(cat.offers.newYear)}`, { active: false });
    const rows = await AuditLog.find({}).lean();
    expect(rows.map((r) => r.action).sort()).toEqual([
      'mode.create',
      'offer.update',
      'plan.update',
    ]);
    const text = JSON.stringify(rows);
    expect(text).not.toContain('Secretmode');
    expect(text).not.toContain('Secretplan');
    expect(rows.find((r) => r.action === 'plan.update')!.after).toEqual({
      changed: ['name', 'feePaise'],
    });
  });
});
