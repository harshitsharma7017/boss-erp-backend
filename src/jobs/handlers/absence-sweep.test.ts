import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  AbsenceClientPayload,
  AbsenceMemberPayload,
  NotificationEventType,
} from '../../contract';
import { renderPushText } from '../../domain/notifications';
import { Absence } from '../../models/absence';
import { CheckIn } from '../../models/check-in';
import { Notification } from '../../models/notification';
import { User } from '../../models/user';
import { Notifier } from '../../services/notifier';
import { absentMember, clearAbsences } from '../../test/absence-helpers';
import { createUser } from '../../test/auth-helpers';
import { seedCheckIns, syncCheckInIndexes } from '../../test/checkin-helpers';
import { syncFinanceIndexes } from '../../test/finance-helpers';
import { closeTestDb, connectTestDb } from '../../test/helpers';
import { RecordingJobQueue } from '../../test/recording-queue';
import { recomputeStats } from '../../services/checkins/stats';
import { BUSINESS_JOBS } from '../business-jobs';
import { runAbsenceSweep } from './absence-sweep';

// 10:00 IST on 2026-12-18, injected: nothing depends on the real date or hour.
const NOW = new Date('2026-12-18T04:30:00Z');
let queue: RecordingJobQueue;
let deps: { notifier: Notifier; logger: { error: (e: unknown) => void } };
let errors: unknown[];
let trainerId: string;

const sweep = (now = NOW, opts?: { anyHour?: boolean }) => runAbsenceSweep(now, deps, opts);
const notes = (type: NotificationEventType) => Notification.find({ type }).sort({ _id: 1 }).lean();
/** A member who last visited on `lastVisit`: 10 Dec is 7 days away on the 18th. */
const away = async (name: string, lastVisit: string, trainer: string | null = trainerId) => {
  const m = await absentMember(name, {
    start: '2026-11-01',
    end: '2027-01-31',
    trainerId: trainer,
  });
  await seedCheckIns(m.id, [lastVisit]);
  return m;
};

beforeAll(async () => {
  await connectTestDb();
  await Absence.syncIndexes();
  await syncCheckInIndexes();
  await syncFinanceIndexes();
  trainerId = String((await createUser('trainer')).id);
});
afterAll(closeTestDb);
beforeEach(async () => {
  await clearAbsences();
  await User.updateOne({ _id: trainerId }, { status: 'active' });
  queue = new RecordingJobQueue();
  errors = [];
  deps = { notifier: new Notifier(queue), logger: { error: (e) => errors.push(e) } };
});

describe('one alert per absence (RB-33)', () => {
  it('is registered hourly at :05 from 09:00 to 20:00 IST', () => {
    expect(BUSINESS_JOBS['absence-sweep']!.cron).toEqual({
      pattern: '5 9-20 * * *',
      tz: 'Asia/Kolkata',
    });
  });

  it('tells the member and the active trainer once each, with a queued push for both', async () => {
    const a = await away('Kabir', '2026-12-14');
    const r = await sweep();
    expect(r).toEqual({ sent: 1, skipped: 0, failed: 0, outsideHours: false });
    const [toMember] = await notes('absence_member');
    const [toTrainer] = await notes('absence_client');
    expect(String(toMember!.userId)).toBe(a.id);
    expect(toMember!.payload).toEqual({ daysAway: 3, lastVisit: '2026-12-14' });
    expect(String(toTrainer!.userId)).toBe(trainerId);
    expect(toTrainer!.payload).toEqual({
      daysAway: 3,
      lastVisit: '2026-12-14',
      memberId: a.id,
      firstName: 'Kabir',
    });
    expect(queue.pushes.sort()).toEqual([String(toMember!._id), String(toTrainer!._id)].sort());
    const row = (await Absence.findOne({ memberId: a.id }).lean())!;
    expect(row).toMatchObject({
      anchorDate: '2026-12-15',
      alertStatus: 'sent',
      daysAwayAtAlert: 3,
    });
    expect(row.alertAt).toEqual(NOW);
    expect(row.notificationIds).toHaveLength(2);
  });

  it('a second sweep sends nothing', async () => {
    await away('Kabir', '2026-12-14');
    await sweep();
    const again = await sweep(new Date('2026-12-18T05:30:00Z'));
    expect(again).toEqual({ sent: 0, skipped: 0, failed: 0, outsideHours: false });
    expect(await Notification.countDocuments({})).toBe(2);
    expect(queue.pushes).toHaveLength(2);
    // The next day the same absence is still the same row: no new alert.
    await sweep(new Date('2026-12-19T04:30:00Z'));
    expect(await Notification.countDocuments({})).toBe(2);
    expect(await Absence.countDocuments({})).toBe(1);
  });

  it('with no trainer, or a suspended one, only the member is told', async () => {
    const none = await away('NoTrainer', '2026-12-14', null);
    await sweep();
    expect(await notes('absence_client')).toHaveLength(0);
    expect((await Absence.findOne({ memberId: none.id }))!.notificationIds).toHaveLength(1);
    await User.updateOne({ _id: trainerId }, { status: 'suspended' });
    await away('Suspended', '2026-12-14');
    await sweep();
    expect(await notes('absence_client')).toHaveLength(0);
    expect(await notes('absence_member')).toHaveLength(2);
  });

  it('sends nothing to staff-facing text with a phone, and logs no personal data', async () => {
    await away('Kabir', '2026-12-14');
    await sweep();
    const text = JSON.stringify(await Notification.find({}).lean());
    expect(text).not.toMatch(/@boss|\+91|[6-9]\d{9}/);
    expect(JSON.stringify(errors)).toBe('[]');
  });
});

describe('hours (RB-34)', () => {
  const edges: [string, boolean][] = [
    ['2026-12-18T03:29:00Z', false], // 08:59 IST
    ['2026-12-18T03:30:00Z', true], // 09:00
    ['2026-12-18T15:29:00Z', true], // 20:59
    ['2026-12-18T15:30:00Z', false], // 21:00
    ['2026-12-17T20:00:00Z', false], // 01:30 IST
  ];
  for (const [iso, runs] of edges) {
    it(`${iso} ${runs ? 'sends' : 'does nothing'}`, async () => {
      await away('Kabir', '2026-12-14');
      const r = await sweep(new Date(iso));
      expect(r.outsideHours).toBe(!runs);
      expect(await Notification.countDocuments({ type: 'absence_member' })).toBe(runs ? 1 : 0);
      expect(await Absence.countDocuments({})).toBe(runs ? 1 : 0);
    });
  }

  it('--any-hour overrides the hours', async () => {
    await away('Kabir', '2026-12-14');
    const r = await sweep(new Date('2026-12-18T17:00:00Z'), { anyHour: true });
    expect(r).toMatchObject({ sent: 1, outsideHours: false });
  });
});

describe('late first sight (RB-35)', () => {
  it('first seen at 8 days away is skipped with no notification; 7 days is sent', async () => {
    const eight = await away('Late', '2026-12-09'); // 8 days on the 18th
    const seven = await away('Seven', '2026-12-10');
    const r = await sweep();
    expect(r).toMatchObject({ sent: 1, skipped: 1 });
    expect((await Absence.findOne({ memberId: eight.id }))!.alertStatus).toBe('skipped');
    expect((await Absence.findOne({ memberId: seven.id }))!.alertStatus).toBe('sent');
    expect((await notes('absence_member')).map((n) => String(n.userId))).toEqual([seven.id]);
    // A skipped absence is not retried on a later sweep.
    await sweep(new Date('2026-12-18T06:30:00Z'));
    expect(await Notification.countDocuments({ type: 'absence_member' })).toBe(1);
  });

  it('an absence that crosses 7 days after it was alerted is not alerted again', async () => {
    await away('Kabir', '2026-12-14');
    await sweep();
    for (const day of ['19', '20', '21', '22']) await sweep(new Date(`2026-12-${day}T04:30:00Z`));
    expect(await Notification.countDocuments({ type: 'absence_member' })).toBe(1);
  });
});

describe('a new absence is a new alert (RB-36)', () => {
  it('after a check-in and 3 more missed days the member is alerted again', async () => {
    const a = await away('Kabir', '2026-12-14');
    await sweep();
    expect(await Notification.countDocuments({ type: 'absence_member' })).toBe(1);
    // He comes back on the 19th, then misses the 20th, 21st and 22nd.
    await CheckIn.create({
      memberId: a.id,
      date: '2026-12-19',
      at: new Date('2026-12-19T03:30:00Z'),
    });
    await recomputeStats(a.id);
    expect((await sweep(new Date('2026-12-22T04:30:00Z'))).sent).toBe(0); // 2 days missed: 20, 21
    const r = await sweep(new Date('2026-12-23T04:30:00Z')); // 20, 21, 22
    expect(r.sent).toBe(1);
    const rows = await Absence.find({ memberId: a.id }).sort({ anchorDate: 1 }).lean();
    expect(rows.map((x) => [x.anchorDate, x.alertStatus])).toEqual([
      ['2026-12-15', 'sent'],
      ['2026-12-20', 'sent'],
    ]);
    expect(await Notification.countDocuments({ type: 'absence_member' })).toBe(2);
  });
});

describe('concurrency and contact rows (RB-37)', () => {
  it('two concurrent sweeps give one notification each', async () => {
    await away('Kabir', '2026-12-14');
    await away('Meera', '2026-12-13');
    const [a, b] = await Promise.all([sweep(), sweep()]);
    expect(a.sent + b.sent).toBe(2);
    expect(await Notification.countDocuments({ type: 'absence_member' })).toBe(2);
    expect(await Notification.countDocuments({ type: 'absence_client' })).toBe(2);
    expect(queue.pushes).toHaveLength(4);
    expect(await Absence.countDocuments({})).toBe(2);
  });

  it('a contact row made before the sweep does not block the alert, and keeps the contact', async () => {
    const m = await away('Kabir', '2026-12-14');
    await Absence.create({
      memberId: m.id,
      anchorDate: '2026-12-15',
      contactedAt: new Date('2026-12-18T03:00:00Z'),
      contactedBy: trainerId,
    });
    const r = await sweep();
    expect(r.sent).toBe(1);
    const row = (await Absence.findOne({ memberId: m.id }).lean())!;
    expect(row.alertStatus).toBe('sent');
    expect(row.contactedAt).toEqual(new Date('2026-12-18T03:00:00Z'));
    expect(await Absence.countDocuments({})).toBe(1);
  });

  it('one failing member does not stop the rest', async () => {
    const good = await away('Kabir', '2026-12-14');
    await away('Meera', '2026-12-13'); // 5 days away: listed first, so its notify fails
    const original = deps.notifier.notify.bind(deps.notifier);
    let calls = 0;
    deps.notifier.notify = ((...args: Parameters<typeof original>) =>
      ++calls === 1 ? Promise.reject(new Error('boom')) : original(...args)) as never;
    const r = await sweep();
    expect(r).toMatchObject({ sent: 1, failed: 1 });
    expect(errors).toHaveLength(1);
    expect(String((await notes('absence_member'))[0]!.userId)).toBe(good.id);
  });

  it('a crash after the claim loses that one alert and never sends it twice', async () => {
    const m = await away('Kabir', '2026-12-14');
    await Absence.create({
      memberId: m.id,
      anchorDate: '2026-12-15',
      alertStatus: 'claimed',
      alertAt: NOW,
    });
    const r = await sweep();
    expect(r).toEqual({ sent: 0, skipped: 0, failed: 0, outsideHours: false });
    expect(await Notification.countDocuments({})).toBe(0);
  });
});

describe('push text', () => {
  it('reads "We missed you" for the member and names only the first name for the trainer', () => {
    const member: AbsenceMemberPayload = { daysAway: 4, lastVisit: '2026-12-13' };
    expect(renderPushText('absence_member', member)).toEqual({
      title: 'We missed you',
      body: '4 days since your last visit. See you today?',
      url: '/member/home',
      tag: 'absence-member',
    });
    const client: AbsenceClientPayload = { ...member, memberId: 'm1', firstName: 'Kabir' };
    expect(renderPushText('absence_client', client)).toEqual({
      title: 'Client away',
      body: 'Kabir has not checked in for 4 days',
      url: '/trainer',
      tag: 'absence-m1',
    });
  });
});
