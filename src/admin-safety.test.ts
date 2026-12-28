import { TEST_GYM_ID } from './test/gym-scope';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { AuditLog } from './models/audit-log';
import { BuddyMatch } from './models/buddy-match';
import { BuddyProfile } from './models/buddy-profile';
import { Report } from './models/report';
import { User } from './models/user';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import {
  clearBuddy,
  matchUp,
  memberAgent,
  optIn,
  seedProfile,
  syncBuddyIndexes,
  testClock,
} from './test/buddy-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { RecordingJobQueue } from './test/recording-queue';
import { send } from './test/roster-helpers';

const START = new Date('2026-12-11T10:00:00Z');
const clock = testClock(START);
const queue = new RecordingJobQueue();
const app = createApp({ env: testEnv(), clock, queue });

beforeAll(async () => {
  await connectTestDb();
  await syncBuddyIndexes();
});
afterAll(closeTestDb);
beforeEach(async () => {
  clock.set(START);
  queue.pushes.length = 0;
  await clearBuddy();
});

async function setup() {
  const a = await seedProfile('Aarav', { bio: 'Push pull legs' });
  const k = await seedProfile('Kabir');
  const admin = await createUser('admin');
  const adminAgent = await loginAs(app, 'admin');
  const report = async (reporter: typeof k, target: typeof a, extra: object = {}) =>
    Report.create({
      reporterId: reporter._id,
      targetType: 'member',
      targetId: target._id,
      reason: 'harassment',
      context: 'match',
      note: 'rude',
      createdAt: new Date(clock().getTime() + 1),
      ...extra,
    });
  return { a, k, admin, adminAgent, report };
}

describe('moderation queue (B-09)', () => {
  it('lists open member reports oldest first with public names only', async () => {
    const { a, k, adminAgent, report } = await setup();
    const r1 = await report(k, a);
    const third = await seedProfile('Rohan');
    const r2 = await report(third, a);
    // A feed report stays out of the member filter.
    await Report.collection.insertOne({
      gymId: new Types.ObjectId(TEST_GYM_ID), // raw insert: no gym plugin
      reporterId: k._id,
      targetType: 'post',
      targetId: a._id,
      reason: 'spam',
      status: 'open',
      createdAt: new Date(),
    });
    const res = await adminAgent.get('/api/admin/reports?status=open&type=member');
    expect(res.status).toBe(200);
    expect(res.body.reports.map((r: { id: string }) => r.id)).toEqual([r1.id, r2.id]);
    expect(res.body.reports[0]).toMatchObject({
      target: { id: a.id, firstName: 'Aarav', role: 'member' },
      reporter: { firstName: 'Kabir' },
      reason: 'harassment',
      context: 'match',
      note: 'rude',
      openReportsOnTarget: 2,
      targetProfile: { usualSlot: '18:30', bio: 'Push pull legs' },
    });
    assertNoPersonalData(res.body);
    const count = await adminAgent.get('/api/admin/reports/open-count');
    expect(count.body).toEqual({ count: 3 });
    expect((await adminAgent.get('/api/admin/reports?status=bogus')).status).toBe(400);
  });

  it('pages with a cursor', async () => {
    const { a, k, adminAgent, report } = await setup();
    for (let i = 0; i < 51; i++) {
      const rep = await seedProfile(`Rep${i}`);
      await report(rep, a);
    }
    await report(k, a);
    const first = await adminAgent.get('/api/admin/reports');
    expect(first.body.reports).toHaveLength(50);
    expect(first.body.nextCursor).toBeTruthy();
    const second = await adminAgent.get(`/api/admin/reports?cursor=${first.body.nextCursor}`);
    expect(second.body.reports).toHaveLength(2);
    expect(second.body.nextCursor).toBeNull();
  });

  it('dismiss closes the report once and audits it', async () => {
    const { a, k, adminAgent, report } = await setup();
    const r = await report(k, a);
    const res = await send(adminAgent, 'post', `/api/admin/reports/${r.id}/dismiss`, {
      note: 'Not a violation',
    });
    expect(res.status).toBe(200);
    expect(res.body.report).toMatchObject({
      status: 'dismissed',
      reviewNote: 'Not a violation',
      reviewedBy: { firstName: expect.any(String) },
    });
    expect(
      (await send(adminAgent, 'post', `/api/admin/reports/${r.id}/dismiss`, {})).body.error.code,
    ).toBe('report_not_open');
    expect(
      (await send(adminAgent, 'post', '/api/admin/reports/64b000000000000000000000/dismiss', {}))
        .body.error.code,
    ).toBe('report_not_found');
    expect(await AuditLog.countDocuments({ action: 'report.dismiss' })).toBe(1);
    const dismissed = await adminAgent.get('/api/admin/reports?status=dismissed');
    expect(dismissed.body.reports).toHaveLength(1);
    expect(await Report.countDocuments({ status: 'open' })).toBe(0);
  });

  it('action with restrictBuddy removes the member from Gym Buddy and blocks opt-in', async () => {
    const { a, k, adminAgent, report } = await setup();
    const match = await matchUp(a, k);
    const r = await report(k, a);
    const res = await send(adminAgent, 'post', `/api/admin/reports/${r.id}/action`, {
      note: 'Warned',
      restrictBuddy: true,
    });
    expect(res.body.report).toMatchObject({ status: 'actioned', action: 'buddy_restricted' });
    expect(await BuddyProfile.countDocuments({ memberId: a._id })).toBe(0);
    expect((await BuddyMatch.findById(match._id))!.status).toBe('ended');
    expect((await User.findById(a._id))!.buddyRestrictedAt).toBeTruthy();
    expect(await AuditLog.countDocuments({ action: 'report.action' })).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'buddy.restrict' })).toBe(1);
    const aa = await memberAgent(app, 'Aarav');
    const opt = await optIn(aa);
    expect([opt.status, opt.body.error.code, opt.body.error.reason]).toEqual([
      403,
      'buddy_not_eligible',
      'restricted',
    ]);
  });

  it('action without restrictBuddy only records the decision', async () => {
    const { a, k, adminAgent, report } = await setup();
    const r = await report(k, a);
    const res = await send(adminAgent, 'post', `/api/admin/reports/${r.id}/action`, {});
    expect(res.body.report).toMatchObject({ status: 'actioned', action: 'none' });
    expect(await BuddyProfile.countDocuments({ memberId: a._id })).toBe(1);
  });

  it('restrict and unrestrict work without a report', async () => {
    const { a, adminAgent } = await setup();
    expect((await send(adminAgent, 'post', `/api/admin/buddy/${a.id}/restrict`)).status).toBe(204);
    expect((await User.findById(a._id))!.buddyRestrictedAt).toBeTruthy();
    expect(await BuddyProfile.countDocuments({ memberId: a._id })).toBe(0);
    expect((await send(adminAgent, 'post', `/api/admin/buddy/${a.id}/unrestrict`)).status).toBe(
      204,
    );
    expect((await User.findById(a._id))!.buddyRestrictedAt).toBeNull();
    const aa = await memberAgent(app, 'Aarav');
    expect((await optIn(aa)).status).toBe(201);
    expect(await AuditLog.countDocuments({ action: 'buddy.unrestrict' })).toBe(1);
    const admin = (await User.findOne({ role: 'admin' }))!;
    const bad = await send(adminAgent, 'post', `/api/admin/buddy/${admin.id}/restrict`);
    expect([bad.status, bad.body.error.code]).toEqual([400, 'not_a_member']);
    expect((await send(adminAgent, 'post', '/api/admin/buddy/nope/restrict')).status).toBe(404);
  });
});
