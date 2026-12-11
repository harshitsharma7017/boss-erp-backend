import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { AuditLog } from './models/audit-log';
import { Block } from './models/block';
import { BuddyMatch } from './models/buddy-match';
import { Notification } from './models/notification';
import { Report } from './models/report';
import { assertNoPersonalData } from './test/assert-no-phone';
import {
  clearBuddy,
  createMember,
  matchUp,
  memberAgent,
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

type Agent = Awaited<ReturnType<typeof memberAgent>>;
const report = (agent: Agent, targetId: string, extra: object = {}) =>
  send(agent, 'post', '/api/reports', {
    targetType: 'member',
    targetId,
    reason: 'harassment',
    context: 'match',
    ...extra,
  });

describe('reports (B-09)', () => {
  it('files a report, blocks by default and severs the pair without telling the target', async () => {
    const a = await seedProfile('Aarav');
    const k = await seedProfile('Kabir');
    const match = await matchUp(a, k);
    const aa = await memberAgent(app, 'Aarav');
    const res = await report(aa, k.id, { note: 'Kept messaging after I said no' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ reportId: expect.any(String), blocked: true });
    assertNoPersonalData(res.body);
    const doc = (await Report.findById(res.body.reportId))!;
    expect(doc).toMatchObject({ status: 'open', reason: 'harassment', context: 'match' });
    expect(String(doc.reporterId)).toBe(a.id);
    expect(await Block.countDocuments({ blockerId: a._id, blockedId: k._id })).toBe(1);
    expect((await BuddyMatch.findById(match._id))!.status).not.toBe('active');
    expect(await Notification.countDocuments({ userId: k._id })).toBe(0);
    expect(await AuditLog.countDocuments({ action: 'report.create' })).toBe(1);
  });

  it('alsoBlock false files only the report', async () => {
    const a = await seedProfile('Aarav');
    const k = await seedProfile('Kabir');
    const aa = await memberAgent(app, 'Aarav');
    const res = await report(aa, k.id, { alsoBlock: false, reason: 'spam' });
    expect(res.body.blocked).toBe(false);
    expect(await Block.countDocuments()).toBe(0);
    expect(String((await Report.findOne())!.reporterId)).toBe(a.id);
  });

  it('a second open report on the same member returns the same id; a block can still follow', async () => {
    await seedProfile('Aarav');
    const k = await seedProfile('Kabir');
    const aa = await memberAgent(app, 'Aarav');
    const first = await report(aa, k.id, { alsoBlock: false });
    const again = await report(aa, k.id, { alsoBlock: true });
    expect([again.status, again.body.reportId, again.body.blocked]).toEqual([
      200,
      first.body.reportId,
      true,
    ]);
    expect(await Report.countDocuments()).toBe(1);
    expect(await Block.countDocuments()).toBe(1);
  });

  it('rejects contact details in the note, self reports, unknown targets and bad bodies', async () => {
    const a = await seedProfile('Aarav');
    const k = await seedProfile('Kabir');
    const aa = await memberAgent(app, 'Aarav');
    expect((await report(aa, k.id, { note: 'call me 9876543210' })).body.error.code).toBe(
      'note_contact_info',
    );
    expect((await report(aa, a.id)).body.error.code).toBe('report_self');
    expect((await report(aa, '64b000000000000000000000')).body.error.code).toBe('user_not_found');
    expect((await report(aa, k.id, { reason: 'nope' })).status).toBe(400);
    expect((await report(aa, k.id, { note: 'x'.repeat(281) })).status).toBe(400);
    expect(await Report.countDocuments()).toBe(0);
  });

  it('S-03 allows 5 reports an hour', async () => {
    await seedProfile('Aarav');
    const aa = await memberAgent(app, 'Aarav');
    for (let i = 0; i < 5; i++) {
      const m = await createMember(`Other${i}`);
      expect((await report(aa, m.id)).status).toBe(201);
    }
    const extra = await createMember('Extra');
    const res = await report(aa, extra.id);
    expect([res.status, res.body.error.code]).toEqual([429, 'rate_limited']);
    clock.advance(3_600_001);
    expect((await report(aa, extra.id)).status).toBe(201);
  });
});
