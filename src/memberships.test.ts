import { randomUUID } from 'node:crypto';
import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { AuditLog } from './models/audit-log';
import { BusinessSettings } from './models/business-settings';
import { Membership } from './models/membership';
import { Payment } from './models/payment';
import { TrainerAssignment } from './models/trainer-assignment';
import { createUser, loginAs } from './test/auth-helpers';
import {
  FIN_NOW,
  FIN_TODAY,
  clearFinance,
  newMember,
  insertPayment,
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
const gym3 = () => id(cat.plans.gym3);

describe('selling a membership (FIN-04)', () => {
  it('computes the end date and price, snapshots the plan and takes the batch trainer', async () => {
    const m = await newMember('Aarav');
    const res = await sell(admin, {
      memberId: id(m),
      planId: gym3(),
      batchId: id(cat.batches.morning),
    });
    expect(res.status).toBe(201);
    expect(res.body.warnings).toEqual([]);
    expect(res.body.membership).toMatchObject({
      kind: 'new',
      source: 'sale',
      member: { id: id(m), firstName: 'Aarav' },
      plan: { name: 'Gym 3 months', modeName: 'Gym', durationMonths: 3 },
      startDate: FIN_TODAY,
      endDate: '2027-03-16',
      state: 'active',
      renewal: null,
      daysLeft: 89,
      batch: { id: id(cat.batches.morning), label: 'Morning floor 06:00–10:00' },
      trainer: { firstName: 'Rahul', role: 'trainer' },
      offer: null,
      feePaise: 400000,
      discountPaise: 0,
      pricePaise: 400000,
      paidPaise: 0,
      balancePaise: 400000,
      previousMembershipId: null,
      renewedById: null,
      soldOn: FIN_TODAY,
      voided: false,
    });
    expect(await TrainerAssignment.countDocuments({ membershipId: res.body.membership.id })).toBe(
      1,
    );
  });

  it('replays by clientId: 200, one row, one audit row', async () => {
    const m = await newMember();
    const body = { clientId: randomUUID(), memberId: id(m), planId: gym3(), startDate: FIN_TODAY };
    const a = await send(admin, 'post', '/api/admin/memberships', body);
    const b = await send(admin, 'post', '/api/admin/memberships', body);
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.body.membership.id).toBe(a.body.membership.id);
    expect(await Membership.countDocuments()).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'membership.create' })).toBe(1);
  });

  it('applies an offer to the price, and a flat offer is capped at the fee', async () => {
    const m = await newMember();
    const pct = await sell(admin, {
      memberId: id(m),
      planId: gym3(),
      offerId: id(cat.offers.newYear),
    });
    expect(pct.body.membership).toMatchObject({
      offer: { name: 'New Year 10%' },
      feePaise: 400000,
      discountPaise: 40000,
      pricePaise: 360000,
      balancePaise: 360000,
    });
    const k = await newMember();
    const flat = await sell(admin, {
      memberId: id(k),
      planId: id(cat.plans.gym12),
      offerId: id(cat.offers.flat500),
    });
    expect(flat.body.membership).toMatchObject({ discountPaise: 50000, pricePaise: 1150000 });
  });

  it('rejects an offer that is archived, out of its window, or for another plan', async () => {
    const m = await newMember();
    const bad = async (offerId: string, planId: string, over: object = {}) => {
      const res = await sell(admin, { memberId: id(m), planId, offerId, ...over });
      return [res.status, res.body.error.code];
    };
    expect(await bad(id(cat.offers.monsoon), gym3())).toEqual([400, 'offer_not_applicable']);
    expect(await bad(id(cat.offers.flat500), gym3())).toEqual([400, 'offer_not_applicable']);
    expect(await bad(id(cat.offers.newYear), gym3(), { soldOn: '2026-11-30' })).toEqual([
      400,
      'offer_not_applicable',
    ]);
    expect(await bad('64b000000000000000000000', gym3())).toEqual([404, 'offer_not_found']);
    expect(await Membership.countDocuments()).toBe(0);
  });

  it('keeps the mode consistent between plan and batch', async () => {
    const m = await newMember();
    const res = await sell(admin, {
      memberId: id(m),
      planId: gym3(),
      batchId: id(cat.batches.seven),
    });
    expect([res.status, res.body.error.code]).toEqual([400, 'mode_mismatch']);
  });

  it('knows the trainer: explicit, none, or invalid', async () => {
    const amit = await createTrainer('Amit');
    const a = await sell(admin, {
      memberId: id(await newMember()),
      planId: gym3(),
      batchId: id(cat.batches.morning),
      trainerId: id(amit),
    });
    expect(a.body.membership.trainer.firstName).toBe('Amit');
    const none = await sell(admin, {
      memberId: id(await newMember()),
      planId: gym3(),
      batchId: id(cat.batches.morning),
      trainerId: null,
    });
    expect(none.body.membership.trainer).toBeNull();
    expect(await TrainerAssignment.countDocuments({ membershipId: none.body.membership.id })).toBe(
      0,
    );
    const bad = await sell(admin, {
      memberId: id(await newMember()),
      planId: gym3(),
      trainerId: id(await newMember()),
    });
    expect([bad.status, bad.body.error.code]).toEqual([400, 'trainer_invalid']);
  });

  it('answers 404 for an unknown member, plan or a non-member', async () => {
    const m = await newMember();
    const codes = async (over: object) =>
      (await sell(admin, { memberId: id(m), planId: gym3(), ...over })).body.error.code;
    expect(await codes({ memberId: '64b000000000000000000000' })).toBe('member_not_found');
    expect(await codes({ memberId: id(cat.rahul) })).toBe('member_not_found'); // a trainer
    expect(await codes({ planId: '64b000000000000000000000' })).toBe('plan_not_found');
    expect(await codes({ batchId: '64b000000000000000000000' })).toBe('batch_not_found');
  });

  it('refuses an archived plan or batch', async () => {
    await send(owner, 'patch', `/api/admin/plans/${gym3()}`, { active: false });
    const m = await newMember();
    const plan = await sell(admin, { memberId: id(m), planId: gym3() });
    expect([plan.status, plan.body.error.code]).toEqual([409, 'plan_inactive']);
    await send(owner, 'patch', `/api/admin/batches/${id(cat.batches.morning)}`, { active: false });
    const batch = await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym1),
      batchId: id(cat.batches.morning),
    });
    expect([batch.status, batch.body.error.code]).toEqual([409, 'batch_inactive']);
  });
});

describe('dates and backdating (FIN-04)', () => {
  const sale = async (over: object) =>
    sell(admin, { memberId: id(await newMember()), planId: id(cat.plans.gym1), ...over });

  it('allows a sale back 30 days but not 31, and never in the future', async () => {
    expect((await sale({ soldOn: '2026-11-17', startDate: '2026-11-17' })).status).toBe(201);
    for (const over of [
      { soldOn: '2026-11-16' },
      { soldOn: '2026-12-18' },
      { startDate: '2026-11-16' },
      { startDate: '2027-12-19' },
    ]) {
      const res = await sale(over);
      expect([res.status, res.body.error.code], JSON.stringify(over)).toEqual([
        400,
        'sale_date_invalid',
      ]);
    }
  });

  it('allows a future start (a queued sale) up to a year ahead', async () => {
    const res = await sale({ startDate: '2027-12-17' });
    expect(res.status).toBe(201);
    expect(res.body.membership).toMatchObject({ state: 'upcoming', endDate: '2028-01-16' });
  });

  it('clamps an end date to the month end', async () => {
    const res = await sale({ startDate: '2026-12-31' });
    expect(res.body.membership.endDate).toBe('2027-01-30');
    const ok = await sale({ startDate: '2026-12-31', soldOn: '2026-12-17' });
    expect(ok.status).toBe(201);
  });
});

describe('overlap and the renewal chain (FIN-04)', () => {
  it('rejects an overlapping membership, and a voided one does not block', async () => {
    const m = await newMember();
    const first = await sell(admin, { memberId: id(m), planId: gym3() });
    const dup = await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym1),
      startDate: '2027-03-16',
    });
    expect([dup.status, dup.body.error.code]).toEqual([409, 'membership_overlap']);
    await send(owner, 'post', `/api/admin/memberships/${first.body.membership.id}/void`, {
      reason: 'wrong plan',
    });
    const again = await sell(admin, { memberId: id(m), planId: id(cat.plans.gym1) });
    expect(again.status).toBe(201);
    expect(again.body.membership.kind).toBe('new'); // the voided one does not count
  });

  it('infers a renewal, links it to the previous one and shows renewedById', async () => {
    const m = await newMember();
    const first = await sell(admin, { memberId: id(m), planId: gym3() });
    const second = await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym12),
      startDate: '2027-03-17',
      soldOn: FIN_TODAY,
    });
    expect(second.status).toBe(201);
    expect(second.body.membership).toMatchObject({
      kind: 'renewal',
      previousMembershipId: first.body.membership.id,
      state: 'upcoming',
    });
    const [fresh] = await Membership.find({ _id: first.body.membership.id }).lean();
    expect(fresh!.previousMembershipId).toBeNull();
    const seen = await send(admin, 'patch', `/api/admin/memberships/${first.body.membership.id}`, {
      note: 'check',
    });
    expect(seen.body.membership.renewedById).toBe(second.body.membership.id);
  });

  it('allows one live renewal per membership', async () => {
    const m = await newMember();
    const first = await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym1),
      startDate: '2026-11-20',
    });
    const prev = first.body.membership.id;
    const one = await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym1),
      startDate: '2026-12-20',
      previousMembershipId: prev,
    });
    expect(one.status).toBe(201);
    const two = await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym1),
      startDate: '2027-02-20',
      previousMembershipId: prev,
    });
    expect([two.status, two.body.error.code]).toEqual([409, 'already_renewed']);
  });

  it('refuses a previous membership of another member, a later one, or none-by-null', async () => {
    const [a, b] = [await newMember(), await newMember()];
    const first = await sell(admin, { memberId: id(a), planId: id(cat.plans.gym1) });
    const other = await sell(admin, {
      memberId: id(b),
      planId: id(cat.plans.gym1),
      startDate: '2027-02-01',
      previousMembershipId: first.body.membership.id,
    });
    expect([other.status, other.body.error.code]).toEqual([400, 'previous_invalid']);
    const asNew = await sell(admin, {
      memberId: id(a),
      planId: id(cat.plans.gym1),
      startDate: '2027-02-01',
      previousMembershipId: null,
    });
    expect(asNew.body.membership).toMatchObject({ kind: 'new', previousMembershipId: null });
  });

  it('one of two parallel renewals of the same membership wins', async () => {
    const m = await newMember();
    const first = await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym1),
      startDate: '2026-11-20',
    });
    const body = (startDate: string) => ({
      clientId: randomUUID(),
      memberId: id(m),
      planId: id(cat.plans.gym1),
      startDate,
      previousMembershipId: first.body.membership.id,
    });
    const out = await Promise.all([
      send(admin, 'post', '/api/admin/memberships', body('2026-12-20')),
      send(owner, 'post', '/api/admin/memberships', body('2027-03-01')),
    ]);
    expect(out.map((r) => r.status).sort()).toEqual([201, 409]);
  });
});

describe('batch capacity (FIN-04)', () => {
  it('blocks the sale when the batch is full, until the owner raises capacity', async () => {
    const sellSeven = async () =>
      sell(admin, {
        memberId: id(await newMember()),
        planId: id(cat.plans.pil1),
        batchId: id(cat.batches.seven),
      });
    expect((await sellSeven()).status).toBe(201);
    expect((await sellSeven()).status).toBe(201);
    const full = await sellSeven();
    expect([full.status, full.body.error.code]).toEqual([409, 'batch_full']);
    const catalog = (await admin.get('/api/admin/catalog')).body;
    expect(
      catalog.batches.find((b: { id: string }) => b.id === id(cat.batches.seven)).enrolled,
    ).toBe(2);
    await send(owner, 'patch', `/api/admin/batches/${id(cat.batches.seven)}`, { capacity: 3 });
    expect((await sellSeven()).status).toBe(201);
  });

  it('does not count ended or voided memberships', async () => {
    const old = await sell(admin, {
      memberId: id(await newMember()),
      planId: id(cat.plans.pil1),
      batchId: id(cat.batches.seven),
      startDate: '2026-11-18',
      soldOn: '2026-11-18',
    });
    expect(old.body.membership.state).toBe('active');
    await Membership.updateOne(
      { _id: old.body.membership.id },
      { $set: { endDate: '2026-12-01' } },
    );
    const live = await sell(admin, {
      memberId: id(await newMember()),
      planId: id(cat.plans.pil1),
      batchId: id(cat.batches.seven),
    });
    const voided = await sell(admin, {
      memberId: id(await newMember()),
      planId: id(cat.plans.pil1),
      batchId: id(cat.batches.seven),
    });
    await send(owner, 'post', `/api/admin/memberships/${voided.body.membership.id}/void`, {
      reason: 'oops',
    });
    expect(live.status).toBe(201);
    const next = await sell(admin, {
      memberId: id(await newMember()),
      planId: id(cat.plans.pil1),
      batchId: id(cat.batches.seven),
    });
    expect(next.status).toBe(201);
  });
});

describe('trainer over the limit (ANA-02)', () => {
  it('warns when a sale puts a trainer over the limit, but still sells', async () => {
    await BusinessSettings.create({ trainerClientLimit: 1 });
    const sellMorning = async () =>
      sell(admin, {
        memberId: id(await newMember()),
        planId: gym3(),
        batchId: id(cat.batches.morning),
      });
    const first = await sellMorning();
    expect(first.body.warnings).toEqual([]);
    const second = await sellMorning();
    expect([second.status, second.body.warnings]).toEqual([201, ['trainer_over_limit']]);
  });
});

describe('existing memberships (FIN-09)', () => {
  const migrated = (over: object = {}) => ({
    planId: id(cat.plans.gym3),
    source: 'migrated',
    startDate: '2026-10-01',
    soldOn: '2026-10-01',
    priorPaidPaise: 150000,
    ...over,
  });

  it('is owner only', async () => {
    const m = await newMember();
    const denied = await sell(admin, { memberId: id(m), ...migrated() });
    expect([denied.status, denied.body.error.code]).toEqual([403, 'owner_only']);
    const ok = await sell(owner, { memberId: id(m), ...migrated() });
    expect(ok.status).toBe(201);
    expect(ok.body.membership).toMatchObject({
      source: 'migrated',
      priorPaidPaise: 150000,
      paidPaise: 0,
      pricePaise: 400000,
      balancePaise: 250000,
      endDate: '2026-12-31',
      soldOn: '2026-10-01',
    });
  });

  it('may begin any time in the past, but not more than the price already paid', async () => {
    const m = await newMember();
    const old = await sell(owner, {
      memberId: id(m),
      ...migrated({ startDate: '2024-01-15', soldOn: '2024-01-15', planId: id(cat.plans.gym1) }),
    });
    expect(old.body.membership).toMatchObject({ endDate: '2024-02-14', state: 'expired' });
    const over = await sell(owner, {
      memberId: id(await newMember()),
      ...migrated({ priorPaidPaise: 400001 }),
    });
    expect([over.status, over.body.error.code]).toEqual([400, 'prior_paid_invalid']);
    const sale = await sell(owner, {
      memberId: id(await newMember()),
      planId: gym3(),
      priorPaidPaise: 5,
    });
    expect(sale.body.error.code).toBe('validation_error');
  });
});

describe('editing a membership', () => {
  it('reassigns the trainer and keeps the history (ANA-01)', async () => {
    const m = await newMember();
    const amit = await createTrainer('Amit');
    const sold = await sell(admin, {
      memberId: id(m),
      planId: gym3(),
      batchId: id(cat.batches.morning),
    });
    const mid = sold.body.membership.id;
    const res = await send(admin, 'patch', `/api/admin/memberships/${mid}`, {
      trainerId: id(amit),
    });
    expect(res.status).toBe(200);
    expect(res.body.membership.trainer.firstName).toBe('Amit');
    const rows = await TrainerAssignment.find({ membershipId: mid }).sort({ _id: 1 }).lean();
    expect(rows.map((r) => [String(r.trainerId), r.from, r.to, r.reason])).toEqual([
      [id(cat.rahul), FIN_TODAY, FIN_TODAY, 'membership_start'],
      [id(amit), FIN_TODAY, null, 'reassigned'],
    ]);
    const cleared = await send(admin, 'patch', `/api/admin/memberships/${mid}`, {
      trainerId: null,
    });
    expect(cleared.body.membership.trainer).toBeNull();
    expect((await TrainerAssignment.find({ membershipId: mid, to: null }).lean()).length).toBe(0);
  });

  it('changes batch with a new label, within the mode, and respects capacity', async () => {
    const m = await newMember();
    const sold = await sell(admin, {
      memberId: id(m),
      planId: gym3(),
      batchId: id(cat.batches.morning),
    });
    const mid = sold.body.membership.id;
    const moved = await send(admin, 'patch', `/api/admin/memberships/${mid}`, {
      batchId: id(cat.batches.evening),
    });
    expect(moved.body.membership.batch).toEqual({
      id: id(cat.batches.evening),
      label: 'Evening floor 17:00–21:00',
    });
    expect(moved.body.membership.trainer.firstName).toBe('Rahul'); // the trainer stays until changed
    const wrong = await send(admin, 'patch', `/api/admin/memberships/${mid}`, {
      batchId: id(cat.batches.seven),
    });
    expect(wrong.body.error.code).toBe('mode_mismatch');
    const none = await send(admin, 'patch', `/api/admin/memberships/${mid}`, { batchId: null });
    expect(none.body.membership.batch).toBeNull();
    await Batch_setCapacity(cat, 1);
    await sell(admin, {
      memberId: id(await newMember()),
      planId: gym3(),
      batchId: id(cat.batches.morning),
    });
    const full = await send(admin, 'patch', `/api/admin/memberships/${mid}`, {
      batchId: id(cat.batches.morning),
    });
    expect([full.status, full.body.error.code]).toEqual([409, 'batch_full']);
  });

  it('moves the start date and end date, but not into another membership, and not once paid', async () => {
    const m = await newMember();
    const a = await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym1),
      startDate: '2027-01-10',
    });
    const b = await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym1),
      startDate: '2027-03-10',
    });
    const move = await send(admin, 'patch', `/api/admin/memberships/${a.body.membership.id}`, {
      startDate: '2027-01-20',
    });
    expect(move.body.membership).toMatchObject({ startDate: '2027-01-20', endDate: '2027-02-19' });
    const clash = await send(admin, 'patch', `/api/admin/memberships/${b.body.membership.id}`, {
      startDate: '2027-02-10',
    });
    expect([clash.status, clash.body.error.code]).toEqual([409, 'membership_overlap']);
    const started = await sell(admin, {
      memberId: id(await newMember()),
      planId: id(cat.plans.gym1),
      startDate: '2026-12-10',
      soldOn: '2026-12-10',
    });
    await insertPayment(started.body.membership.id, started.body.membership.member.id, {
      receivedOn: '2026-12-10',
    });
    const locked = await send(
      admin,
      'patch',
      `/api/admin/memberships/${started.body.membership.id}`,
      { startDate: '2026-12-12' },
    );
    expect([locked.status, locked.body.error.code]).toEqual([400, 'start_locked']);
    // A future start with payments may still move.
    await insertPayment(a.body.membership.id, a.body.membership.member.id, { amountPaise: 50000 });
    expect(
      (
        await send(admin, 'patch', `/api/admin/memberships/${a.body.membership.id}`, {
          startDate: '2027-01-21',
        })
      ).status,
    ).toBe(200);
  });

  it('writes no audit row when nothing changes, and only field names when something does', async () => {
    const m = await newMember();
    const sold = await sell(admin, { memberId: id(m), planId: gym3(), note: 'secret-note' });
    const mid = sold.body.membership.id;
    await AuditLog.deleteMany({});
    await send(admin, 'patch', `/api/admin/memberships/${mid}`, { note: 'secret-note' });
    expect(await AuditLog.countDocuments()).toBe(0);
    await send(admin, 'patch', `/api/admin/memberships/${mid}`, { note: 'secret-note-2' });
    const rows = await AuditLog.find({}).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'membership.update', after: { changed: ['note'] } });
    expect(JSON.stringify(rows)).not.toContain('secret-note');
  });

  it('answers 404 and 409 for a missing or void membership', async () => {
    const missing = await send(admin, 'patch', '/api/admin/memberships/64b000000000000000000000', {
      note: 'x',
    });
    expect([missing.status, missing.body.error.code]).toEqual([404, 'membership_not_found']);
    const sold = await sell(admin, { memberId: id(await newMember()), planId: gym3() });
    await send(owner, 'post', `/api/admin/memberships/${sold.body.membership.id}/void`, {
      reason: 'oops',
    });
    const res = await send(admin, 'patch', `/api/admin/memberships/${sold.body.membership.id}`, {
      note: 'x',
    });
    expect([res.status, res.body.error.code]).toEqual([409, 'membership_void']);
  });
});

describe('voiding a membership (FIN-06)', () => {
  it('is owner only, needs a reason, and keeps the row', async () => {
    const sold = await sell(admin, {
      memberId: id(await newMember()),
      planId: gym3(),
      batchId: id(cat.batches.morning),
    });
    const mid = sold.body.membership.id;
    for (const agent of [admin, trainer, memberAgent]) {
      expect(
        (await send(agent, 'post', `/api/admin/memberships/${mid}/void`, { reason: 'x' })).status,
      ).toBe(403);
    }
    expect(
      (await send(owner, 'post', `/api/admin/memberships/${mid}/void`, {})).body.error.code,
    ).toBe('validation_error');
    const res = await send(owner, 'post', `/api/admin/memberships/${mid}/void`, {
      reason: 'Entered twice',
    });
    expect(res.status).toBe(200);
    expect(res.body.membership).toMatchObject({
      voided: true,
      state: 'void',
      voidReason: 'Entered twice',
      renewal: null,
    });
    expect(await Membership.countDocuments()).toBe(1);
    const row = await TrainerAssignment.findOne({ membershipId: mid }).lean();
    expect(row).toMatchObject({ to: FIN_TODAY, reason: 'membership_void' });
    const again = await send(owner, 'post', `/api/admin/memberships/${mid}/void`, {
      reason: 'again',
    });
    expect([again.status, again.body.error.code]).toEqual([409, 'already_void']);
    const audit = await AuditLog.findOne({ action: 'membership.void' }).lean();
    expect(JSON.stringify(audit)).not.toContain('Entered twice');
  });

  it('is blocked while live payments exist, and while a live renewal follows', async () => {
    const m = await newMember();
    const first = await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym1),
      startDate: '2026-11-20',
    });
    const second = await sell(admin, {
      memberId: id(m),
      planId: id(cat.plans.gym1),
      startDate: '2026-12-20',
    });
    const fid = first.body.membership.id;
    const renewed = await send(owner, 'post', `/api/admin/memberships/${fid}/void`, {
      reason: 'x',
    });
    expect([renewed.status, renewed.body.error.code]).toEqual([409, 'has_renewal']);
    await insertPayment(second.body.membership.id, second.body.membership.member.id);
    const paid = await send(
      owner,
      'post',
      `/api/admin/memberships/${second.body.membership.id}/void`,
      { reason: 'x' },
    );
    expect([paid.status, paid.body.error.code]).toEqual([409, 'has_payments']);
    await Payment.updateMany({}, { $set: { voidedAt: new Date() } });
    expect(
      (
        await send(owner, 'post', `/api/admin/memberships/${second.body.membership.id}/void`, {
          reason: 'x',
        })
      ).status,
    ).toBe(200);
  });
});

describe('plan edits never change a sold membership (FIN-01)', () => {
  it('keeps the snapshot after a fee, name and archive edit', async () => {
    const m = await newMember();
    const sold = await sell(admin, { memberId: id(m), planId: gym3() });
    await send(owner, 'patch', `/api/admin/plans/${gym3()}`, {
      feePaise: 999900,
      name: 'Gym renamed',
      active: false,
    });
    const row = await Membership.findById(sold.body.membership.id).lean();
    expect(row!.plan).toMatchObject({ name: 'Gym 3 months', feePaise: 400000 });
    expect(row!.pricePaise).toBe(400000);
    const patched = await send(
      admin,
      'patch',
      `/api/admin/memberships/${sold.body.membership.id}`,
      { note: 'x' },
    );
    expect(patched.body.membership).toMatchObject({
      plan: { name: 'Gym 3 months' },
      feePaise: 400000,
    });
  });
});

describe('access and audit (X-01)', () => {
  it('lets owner and admin sell and edit; trainers and members get 403', async () => {
    const body = {
      clientId: randomUUID(),
      memberId: id(await newMember()),
      planId: gym3(),
      startDate: FIN_TODAY,
    };
    for (const agent of [trainer, memberAgent]) {
      expect((await send(agent, 'post', '/api/admin/memberships', body)).status).toBe(403);
    }
    expect((await send(owner, 'post', '/api/admin/memberships', body)).status).toBe(201);
  });

  it('audits ids and the price only', async () => {
    const m = await newMember('Privatename');
    const sold = await sell(admin, { memberId: id(m), planId: gym3(), note: 'private-note' });
    const row = await AuditLog.findOne({ action: 'membership.create' }).lean();
    expect(row).toMatchObject({
      entityId: expect.anything(),
      after: { memberId: id(m), planId: gym3(), pricePaise: 400000 },
    });
    expect(JSON.stringify(row)).not.toMatch(/Privatename|private-note|@/);
    expect(sold.status).toBe(201);
  });
});

async function Batch_setCapacity(c: SeededCatalog, capacity: number) {
  const { Batch } = await import('./models/batch');
  await Batch.updateOne({ _id: c.batches.morning._id }, { $set: { capacity } });
}
