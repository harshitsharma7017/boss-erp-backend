import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { absencesSchema } from './contract';
import { Absence } from './models/absence';
import { AuditLog } from './models/audit-log';
import { CheckIn } from './models/check-in';
import { Membership } from './models/membership';
import { User } from './models/user';
import { recomputeStats } from './services/checkins/stats';
import { assertNoPersonalData, assertNoPhone } from './test/assert-no-phone';
import { absentMember, clearAbsences } from './test/absence-helpers';
import { createUser, loginAs } from './test/auth-helpers';
import { seedCheckIns, syncCheckInIndexes } from './test/checkin-helpers';
import { insertMembership, syncFinanceIndexes } from './test/finance-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
// 10:00 IST on Friday 2026-12-18; every test sets its own instant, so none depends on the real date.
let now = new Date('2026-12-18T04:30:00Z');
const app = createApp({ env: testEnv(), clock: () => now });
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let member: Agent;
let trainerId: string;

const list = async (agent: Agent = admin) =>
  absencesSchema.parse((await agent.get('/api/admin/absences')).body);

beforeAll(async () => {
  await connectTestDb();
  await Absence.syncIndexes();
  await syncCheckInIndexes();
  await syncFinanceIndexes();
  await createUser('owner');
  await createUser('admin');
  trainerId = String((await createUser('trainer')).id);
  await createUser('member');
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  member = await loginAs(app, 'member');
});
afterAll(closeTestDb);
beforeEach(async () => {
  now = new Date('2026-12-18T04:30:00Z');
  await clearAbsences();
  await AuditLog.deleteMany({});
});

describe('who is away (RB-30)', () => {
  it('last visit D, today D+3 is not away; D+4 is 3 days away', async () => {
    const a = await absentMember('Kabir', { start: '2026-11-01', end: '2027-01-31' });
    await seedCheckIns(a.id, ['2026-12-14']);
    now = new Date('2026-12-17T04:30:00Z'); // D+3
    expect((await list()).away).toEqual([]);
    now = new Date('2026-12-18T04:30:00Z'); // D+4
    const out = await list();
    expect(out.today).toBe('2026-12-18');
    expect(out.away).toHaveLength(1);
    expect(out.away[0]).toMatchObject({
      member: { id: a.id, firstName: 'Kabir' },
      lastVisit: '2026-12-14',
      since: '2026-11-01',
      daysAway: 3,
      alert: { status: 'pending', at: null, toTrainer: false },
      contacted: null,
    });
  });

  it('IST edges: 18:29Z and 18:31Z on the same UTC day are different days', async () => {
    const a = await absentMember('Kabir', { start: '2026-11-01', end: '2027-01-31' });
    await seedCheckIns(a.id, ['2026-12-14']);
    now = new Date('2026-12-17T18:29:00Z'); // 23:59 IST on the 17th: D+3
    expect((await list()).away).toHaveLength(0);
    now = new Date('2026-12-17T18:31:00Z'); // 00:01 IST on the 18th: D+4
    expect((await list()).away).toHaveLength(1);
  });

  it('a voided check-in is not a visit', async () => {
    const a = await absentMember('Kabir', { start: '2026-11-01', end: '2027-01-31' });
    await seedCheckIns(a.id, ['2026-12-10', '2026-12-16']);
    now = new Date('2026-12-18T04:30:00Z');
    expect((await list()).away).toHaveLength(0);
    await CheckIn.updateOne({ memberId: a.id, date: '2026-12-16' }, { voidedAt: now });
    await recomputeStats(a.id);
    const out = await list();
    expect(out.away[0]).toMatchObject({ lastVisit: '2026-12-10', daysAway: 7 });
  });

  it('lists the most days away first', async () => {
    const a = await absentMember('Few', { start: '2026-11-01', end: '2027-01-31' });
    const b = await absentMember('Many', { start: '2026-11-01', end: '2027-01-31' });
    await seedCheckIns(a.id, ['2026-12-14']);
    await seedCheckIns(b.id, ['2026-12-01']);
    expect((await list()).away.map((r) => [r.member.firstName, r.daysAway])).toEqual([
      ['Many', 16],
      ['Few', 3],
    ]);
  });

  it('names the trainer on the active membership', async () => {
    const a = await absentMember('Kabir', { start: '2026-11-01', end: '2027-01-31', trainerId });
    await seedCheckIns(a.id, ['2026-12-10']);
    expect((await list()).away[0]!.trainer).toEqual({
      id: trainerId,
      firstName: 'trainer',
      role: 'trainer',
    });
  });
});

describe('cover start (RB-31)', () => {
  it('a member with no visit counts from the start of cover', async () => {
    await absentMember('New', { start: '2026-12-15', end: '2027-03-14' });
    now = new Date('2026-12-17T04:30:00Z');
    expect((await list()).away).toEqual([]); // the 15th and 16th missed: 2 days
    now = new Date('2026-12-18T04:30:00Z'); // the 15th, 16th and 17th: 3 days
    const out = await list();
    expect(out.away[0]).toMatchObject({ lastVisit: null, since: '2026-12-15', daysAway: 3 });
  });

  it('a seamless renewal keeps the earlier start; a renewal after a gap restarts it', async () => {
    const a = await absentMember('Seamless', { start: '2026-09-01', end: '2026-11-30' });
    const seamless = a.membership;
    await insertMembership(a.id, '2027-02-28', {
      startDate: '2026-12-01',
      clientId: 'renewal-1',
      previousMembershipId: seamless._id,
      kind: 'renewal',
    });
    const b = await absentMember('Gap', { start: '2026-09-01', end: '2026-11-20' });
    await insertMembership(b.id, '2027-02-28', {
      startDate: '2026-12-01',
      clientId: 'renewal-2',
      previousMembershipId: b.membership._id,
      kind: 'renewal',
    });
    await seedCheckIns(a.id, ['2026-11-20']);
    await seedCheckIns(b.id, ['2026-11-10']);
    const rows = Object.fromEntries((await list()).away.map((r) => [r.member.firstName, r]));
    expect(rows.Seamless).toMatchObject({
      since: '2026-09-01',
      lastVisit: '2026-11-20',
      daysAway: 27,
    });
    // Gap: cover restarts on 1 Dec, so the 10 Nov visit is before it and the count is from 1 Dec.
    expect(rows.Gap).toMatchObject({ since: '2026-12-01', daysAway: 17 });
  });
});

describe('who is never listed (RB-32)', () => {
  it('expired, upcoming, voided and missing memberships, suspended users and non-members', async () => {
    await absentMember('Expired', { start: '2026-08-01', end: '2026-11-30' });
    await absentMember('Upcoming', { start: '2026-12-19', end: '2027-03-18' });
    const voided = await absentMember('Voided', { start: '2026-11-01', end: '2027-01-31' });
    await Membership.updateOne({ _id: voided.membership._id }, { voidedAt: now });
    await createUser('member', { email: 'abs-none@boss.test', firstName: 'Nobody', phone: null });
    await absentMember('Suspended', {
      start: '2026-11-01',
      end: '2027-01-31',
      status: 'suspended',
    });
    const staff = await absentMember('Staff', { start: '2026-11-01', end: '2027-01-31' });
    await User.updateOne({ _id: staff.id }, { role: 'trainer' });
    const good = await absentMember('Good', { start: '2026-11-01', end: '2027-01-31' });
    const out = await list();
    expect(out.away.map((r) => r.member.id)).toEqual([good.id]);
  });
});

describe('GET /admin/absences (RB-38)', () => {
  it('lists the members who came back in the last 7 days, newest first', async () => {
    const a = await absentMember('Back', { start: '2026-11-01', end: '2027-01-31', trainerId });
    await seedCheckIns(a.id, ['2026-12-05', '2026-12-17']);
    await Absence.create({
      memberId: a.id,
      anchorDate: '2026-12-06',
      trainerId,
      alertStatus: 'sent',
      alertAt: new Date('2026-12-09T04:00:00Z'),
    });
    const old = await absentMember('Old', { start: '2026-11-01', end: '2027-01-31' });
    await seedCheckIns(old.id, ['2026-11-20', '2026-12-05', '2026-12-17']);
    await Absence.create({ memberId: old.id, anchorDate: '2026-11-21', alertStatus: 'sent' });
    const out = await list();
    expect(out.away).toEqual([]);
    expect(out.back).toEqual([
      {
        member: { id: a.id, firstName: 'Back' },
        trainer: { id: trainerId, firstName: 'trainer', role: 'trainer' },
        backOn: '2026-12-17',
        daysAway: 11,
      },
    ]);
  });

  it('shows an alert as sent with its time and whether the trainer was told', async () => {
    const a = await absentMember('Kabir', { start: '2026-11-01', end: '2027-01-31', trainerId });
    await seedCheckIns(a.id, ['2026-12-14']);
    await Absence.create({
      memberId: a.id,
      anchorDate: '2026-12-15',
      alertStatus: 'sent',
      alertAt: new Date('2026-12-18T04:05:00Z'),
      notificationIds: [trainerId, a.id],
    });
    expect((await list()).away[0]!.alert).toEqual({
      status: 'sent',
      at: '2026-12-18T04:05:00.000Z',
      toTrainer: true,
    });
  });

  it('is owner and admin only; trainer and member get 403; no phone or email anywhere', async () => {
    const a = await absentMember('Kabir', { start: '2026-11-01', end: '2027-01-31', trainerId });
    await seedCheckIns(a.id, ['2026-12-10']);
    for (const agent of [trainer, member]) {
      expect((await agent.get('/api/admin/absences')).status).toBe(403);
      expect(
        (await send(agent, 'put', `/api/admin/absences/${a.id}/contacted`, { contacted: true }))
          .status,
      ).toBe(403);
    }
    for (const agent of [owner, admin]) {
      const res = await agent.get('/api/admin/absences');
      expect(res.status).toBe(200);
      assertNoPhone(res.body);
      assertNoPersonalData(res.body);
    }
    expect(
      (await send(owner, 'put', `/api/admin/absences/${a.id}/contacted`, { contacted: true }))
        .status,
    ).toBe(200);
    assertNoPhone((await admin.get('/api/admin/absences')).body);
  });
});

describe('PUT /admin/absences/:memberId/contacted (RB-39)', () => {
  it('toggles, shows who and when, and audits ids and a boolean only', async () => {
    const a = await absentMember('Kabir', { start: '2026-11-01', end: '2027-01-31' });
    await seedCheckIns(a.id, ['2026-12-10']);
    const on = await send(admin, 'put', `/api/admin/absences/${a.id}/contacted`, {
      contacted: true,
    });
    expect(on.status).toBe(200);
    expect(on.body.row.contacted).toEqual({ at: now.toISOString(), by: { firstName: 'admin' } });
    expect((await list()).away[0]!.contacted).not.toBeNull();
    const off = await send(owner, 'put', `/api/admin/absences/${a.id}/contacted`, {
      contacted: false,
    });
    expect(off.body.row.contacted).toBeNull();
    expect(await Absence.countDocuments({})).toBe(1);
    const rows = await AuditLog.find({ action: 'absence.contact' }).lean();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      entity: 'absence',
      after: { memberId: a.id, contacted: true },
    });
    expect(Object.keys(rows[0]!.after as object).sort()).toEqual(['contacted', 'memberId']);
    expect(JSON.stringify(rows)).not.toContain('Kabir');
  });

  it('a member who is not away gives 409, an unknown id or a non-member gives 404', async () => {
    const a = await absentMember('Kabir', { start: '2026-11-01', end: '2027-01-31' });
    await seedCheckIns(a.id, ['2026-12-17']);
    const notAway = await send(admin, 'put', `/api/admin/absences/${a.id}/contacted`, {
      contacted: true,
    });
    expect([notAway.status, notAway.body.error.code]).toEqual([409, 'not_away']);
    const ghost = await send(
      admin,
      'put',
      '/api/admin/absences/64b000000000000000000000/contacted',
      { contacted: true },
    );
    expect([ghost.status, ghost.body.error.code]).toEqual([404, 'member_not_found']);
    const staff = await send(admin, 'put', `/api/admin/absences/${trainerId}/contacted`, {
      contacted: true,
    });
    expect(staff.status).toBe(404);
    expect(
      (await send(admin, 'put', '/api/admin/absences/not-an-id/contacted', { contacted: true }))
        .status,
    ).toBe(404);
    expect(await Absence.countDocuments({})).toBe(0);
    expect(await AuditLog.countDocuments({ action: 'absence.contact' })).toBe(0);
    expect((await send(admin, 'put', `/api/admin/absences/${a.id}/contacted`, {})).status).toBe(
      400,
    );
  });
});
