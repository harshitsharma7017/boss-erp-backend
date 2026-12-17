import type { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationEventType } from '../../contract';
import { Membership } from '../../models/membership';
import { Notification } from '../../models/notification';
import { RenewalReminder } from '../../models/renewal-reminder';
import { User } from '../../models/user';
import { disabledMessageChannel, type MessageChannel } from '../../services/messaging/channel';
import { Notifier } from '../../services/notifier';
import {
  clearFinance,
  insertMembership,
  newMember,
  syncFinanceIndexes,
} from '../../test/finance-helpers';
import { closeTestDb, connectTestDb } from '../../test/helpers';
import { RecordingJobQueue } from '../../test/recording-queue';
import { runRenewalSweep, type RenewalSweepDeps } from './renewal-sweep';

// Every time here is an injected instant: no test reads the real clock.
const at = (iso: string) => new Date(iso);
const queue = new RecordingJobQueue();
const notifier = new Notifier(queue);
const deps = { notifier, channel: disabledMessageChannel };
const sweep = (iso: string, d: Partial<RenewalSweepDeps> = {}) =>
  runRenewalSweep(at(iso), { ...deps, ...d });

// 11:30 IST on Thursday 2026-12-17 and the same hour on the days around it.
const D13 = '2026-12-13T06:00:00Z';
const D14 = '2026-12-14T06:00:00Z';
const D16 = '2026-12-16T06:00:00Z';
const D17 = '2026-12-17T06:00:00Z';
const D20 = '2026-12-20T06:00:00Z';
const D21 = '2026-12-21T06:00:00Z';
const D22 = '2026-12-22T06:00:00Z';

beforeAll(async () => {
  await connectTestDb();
  await syncFinanceIndexes();
  await Notification.syncIndexes();
});
afterAll(closeTestDb);
beforeEach(async () => {
  queue.pushes.length = 0;
  await clearFinance();
  await Notification.deleteMany({});
});

const stagesOf = async (membershipId: Types.ObjectId | string) =>
  (await RenewalReminder.find({ membershipId }).sort({ stage: 1 }).lean()).map(
    (r) => `${r.stage}:${r.status}`,
  );

describe('renewal sweep hours (FIN-11)', () => {
  it('sends nothing at 08:59 IST, sends at 09:00, and again nothing at 21:00', async () => {
    const member = await newMember('Aarav');
    await insertMembership(member.id, '2026-12-24'); // d7 is due on 2026-12-17
    expect(await sweep('2026-12-17T03:29:59Z')).toMatchObject({ sent: 0, outsideHours: true });
    expect(await Notification.countDocuments()).toBe(0);
    expect(await RenewalReminder.countDocuments()).toBe(0);

    expect(await sweep('2026-12-17T03:30:00Z')).toMatchObject({ sent: 1, outsideHours: false });
    expect(await Notification.countDocuments()).toBe(1);
  });

  it('works at 20:59 IST and does nothing from 21:00 IST', async () => {
    const a = await newMember('Aarav');
    const b = await newMember('Bina');
    await insertMembership(a.id, '2026-12-24');
    await sweep('2026-12-17T15:29:59Z'); // 20:59:59
    expect(await Notification.countDocuments()).toBe(1);
    await insertMembership(b.id, '2026-12-24');
    expect(await sweep('2026-12-17T15:30:00Z')).toMatchObject({ sent: 0, outsideHours: true }); // 21:00
    expect(await Notification.countDocuments()).toBe(1);
  });

  it('runs at any hour only when asked (the one-off script)', async () => {
    const member = await newMember('Aarav');
    await insertMembership(member.id, '2026-12-24');
    const r = await runRenewalSweep(at('2026-12-17T19:00:00Z'), deps, { anyHour: true });
    expect(r).toMatchObject({ sent: 1, outsideHours: false });
  });
});

describe('one reminder per stage (FIN-11)', () => {
  it('a rerun sends nothing twice and the push is queued once', async () => {
    const member = await newMember('Aarav');
    const m = await insertMembership(member.id, '2026-12-24');
    expect(await sweep(D17)).toMatchObject({ sent: 1, skipped: 0, failed: 0 });
    expect(await sweep('2026-12-17T10:00:00Z')).toMatchObject({ sent: 0, skipped: 0 });
    const items = await Notification.find({ type: 'renewal_reminder' });
    expect(items).toHaveLength(1);
    expect(String(items[0]!.userId)).toBe(member.id);
    expect(queue.pushes).toEqual([items[0]!.id]);
    expect(await stagesOf(m._id)).toEqual(['d7:sent']);
    const row = (await RenewalReminder.findOne({ membershipId: m._id }))!;
    expect(row.notificationId?.toString()).toBe(items[0]!.id);
    expect(row.at).toEqual(at(D17));
  });

  it('the notification carries the plan name and end date and no amounts or contact data', async () => {
    const member = await newMember('Aarav', { phone: '+919000000099' });
    const m = await insertMembership(member.id, '2026-12-24');
    await sweep(D17);
    const [n] = await Notification.find({});
    expect(n!.payload).toEqual({
      membershipId: String(m._id),
      stage: 'd7',
      endDate: '2026-12-24',
      planName: 'Gym 3 months',
    });
    expect(JSON.stringify(n!.payload)).not.toMatch(/Paise|price|fee|balance|phone|9000000099/i);
  });

  it('sends d7, d3, d0 and overdue on their own days and nothing in between', async () => {
    const member = await newMember('Aarav');
    const m = await insertMembership(member.id, '2026-12-20');
    const sent = async (iso: string) => (await sweep(iso)).sent;
    expect(await sent('2026-12-12T06:00:00Z')).toBe(0); // 8 days before
    expect(await sent(D13)).toBe(1); // d7
    expect(await sent(D14)).toBe(0);
    expect(await sent(D16)).toBe(0);
    expect(await sent(D17)).toBe(1); // d3
    expect(await sent('2026-12-19T06:00:00Z')).toBe(0);
    expect(await sent(D20)).toBe(1); // d0
    expect(await sent(D21)).toBe(1); // overdue
    expect(await sent(D22)).toBe(0);
    expect(await sent('2026-12-28T06:00:00Z')).toBe(0);
    const stages = (await Notification.find({}).sort({ createdAt: 1 })).map(
      (n) => (n.payload as { stage: string }).stage,
    );
    expect(stages).toEqual(['d7', 'd3', 'd0', 'overdue']);
    expect(await stagesOf(m._id)).toEqual(['d0:sent', 'd3:sent', 'd7:sent', 'overdue:sent']);
  });

  it('changes stage at the IST midnight, not the UTC one', async () => {
    const member = await newMember('Aarav');
    await insertMembership(member.id, '2026-12-20'); // d3 is due on IST 2026-12-17
    await sweep(D13); // d7
    // 20:59 IST on the 16th: still the 16th in India, so d3 is not due.
    expect(await sweep('2026-12-16T15:29:00Z')).toMatchObject({ sent: 0 });
    // 09:00 IST on the 17th.
    expect(await sweep('2026-12-17T03:30:00Z')).toMatchObject({ sent: 1 });
    const stages = (await Notification.find({}).sort({ createdAt: 1 })).map(
      (n) => (n.payload as { stage: string }).stage,
    );
    expect(stages).toEqual(['d7', 'd3']);
  });

  it('works across a month end (d3 on 31 December)', async () => {
    const member = await newMember('Aarav');
    await insertMembership(member.id, '2027-01-03');
    await sweep('2026-12-27T06:00:00Z'); // d7
    expect(await sweep('2026-12-30T06:00:00Z')).toMatchObject({ sent: 0 });
    expect(await sweep('2026-12-31T06:00:00Z')).toMatchObject({ sent: 1 }); // d3
    expect(await sweep('2027-01-03T06:00:00Z')).toMatchObject({ sent: 1 }); // d0
    expect(await sweep('2027-01-04T06:00:00Z')).toMatchObject({ sent: 1 }); // overdue
    expect(await Notification.countDocuments()).toBe(4);
  });
});

describe('a late sweep (FIN-11)', () => {
  it('sends only the latest due stage and records the earlier ones as skipped', async () => {
    const member = await newMember('Aarav');
    const m = await insertMembership(member.id, '2026-12-20');
    // Nothing ran for a week (downtime): d7 and d3 are due and d0 is today.
    const r = await sweep(D20);
    expect(r).toMatchObject({ sent: 1, skipped: 2 });
    expect(await Notification.countDocuments()).toBe(1);
    expect(queue.pushes).toHaveLength(1);
    expect((await Notification.findOne())!.payload).toMatchObject({ stage: 'd0' });
    expect(await stagesOf(m._id)).toEqual(['d0:sent', 'd3:skipped', 'd7:skipped']);
    // The skipped stages never come back.
    expect(await sweep('2026-12-20T10:00:00Z')).toMatchObject({ sent: 0, skipped: 0 });
  });

  it('after d7 was sent, a sweep two days after d3 sends d3 only (not d3 and d0)', async () => {
    const member = await newMember('Aarav');
    await insertMembership(member.id, '2026-12-20');
    await sweep(D13);
    expect(await sweep('2026-12-19T06:00:00Z')).toMatchObject({ sent: 1, skipped: 0 });
    expect((await Notification.find({}).sort({ createdAt: -1 }))[0]!.payload).toMatchObject({
      stage: 'd3',
    });
  });

  it('sends the overdue reminder up to 7 days late and never after', async () => {
    const a = await newMember('Aarav');
    const b = await newMember('Bina');
    await insertMembership(a.id, '2026-12-09'); // overdue stage 12-10, 7 days late on 12-17
    await insertMembership(b.id, '2026-12-08'); // 8 days late: left alone
    const r = await sweep(D17);
    expect(r).toMatchObject({ sent: 1 });
    expect(await Notification.countDocuments({ userId: a.id })).toBe(1);
    expect(await Notification.countDocuments({ userId: b.id })).toBe(0);
    expect(await RenewalReminder.countDocuments({ memberId: b.id })).toBe(0);
  });
});

describe('who is skipped (FIN-11)', () => {
  it('a member who renewed between stages gets no further reminder', async () => {
    const member = await newMember('Aarav');
    const m1 = await insertMembership(member.id, '2026-12-20');
    await sweep(D13); // d7
    await insertMembership(member.id, '2027-03-19', {
      kind: 'renewal',
      previousMembershipId: m1._id,
      startDate: '2026-12-21',
      soldOn: '2026-12-14',
    });
    expect(await sweep(D17)).toMatchObject({ sent: 0, skipped: 0 });
    expect(await sweep(D20)).toMatchObject({ sent: 0 });
    expect(await Notification.countDocuments()).toBe(1);
    expect(await stagesOf(m1._id)).toEqual(['d7:sent']);
  });

  it('if the renewal is voided, the next stage of the old membership resumes', async () => {
    const member = await newMember('Aarav');
    const m1 = await insertMembership(member.id, '2026-12-20');
    await sweep(D13);
    const renewal = await insertMembership(member.id, '2027-03-19', {
      kind: 'renewal',
      previousMembershipId: m1._id,
      startDate: '2026-12-21',
    });
    expect(await sweep(D17)).toMatchObject({ sent: 0 });
    await Membership.updateOne({ _id: renewal._id }, { voidedAt: at(D17), voidReason: 'mistake' });
    expect(await sweep('2026-12-17T10:00:00Z')).toMatchObject({ sent: 1 }); // d3
  });

  it('a voided membership gets nothing, and nothing is recorded', async () => {
    const member = await newMember('Aarav');
    const m = await insertMembership(member.id, '2026-12-24', {
      voidedAt: at(D16),
      voidReason: 'entered twice',
    });
    expect(await sweep(D17)).toMatchObject({ sent: 0, skipped: 0 });
    expect(await RenewalReminder.countDocuments({ membershipId: m._id })).toBe(0);
    expect(await Notification.countDocuments()).toBe(0);
  });

  it('a suspended member is skipped, once, and a later stage reaches them after reactivation', async () => {
    const member = await newMember('Aarav', { status: 'suspended' });
    const m = await insertMembership(member.id, '2026-12-20');
    expect(await sweep(D13)).toMatchObject({ sent: 0, skipped: 1 });
    expect(await Notification.countDocuments()).toBe(0);
    expect(await stagesOf(m._id)).toEqual(['d7:skipped']);
    expect(await sweep('2026-12-13T10:00:00Z')).toMatchObject({ sent: 0, skipped: 0 });
    // Reactivated before d3: the stage that was skipped is not sent late, d3 is.
    await User.updateOne({ _id: member._id }, { status: 'active' });
    expect(await sweep(D17)).toMatchObject({ sent: 1 });
    expect((await Notification.findOne())!.payload).toMatchObject({ stage: 'd3' });
    const [skipped] = await RenewalReminder.find({ stage: 'd7' });
    expect(skipped).toMatchObject({ status: 'skipped', notificationId: null, message: null });
  });

  it('only the latest membership of a member is reminded', async () => {
    const member = await newMember('Aarav');
    // An older membership ended 2 days ago and was never linked; a later one runs on.
    await insertMembership(member.id, '2026-12-15');
    await insertMembership(member.id, '2027-03-15');
    expect(await sweep(D17)).toMatchObject({ sent: 0, skipped: 0 });
    expect(await Notification.countDocuments()).toBe(0);
  });

  it('does nothing when no membership is near its end', async () => {
    const member = await newMember('Aarav');
    await insertMembership(member.id, '2027-03-15');
    expect(await sweep(D17)).toEqual({ sent: 0, skipped: 0, failed: 0, outsideHours: false });
  });
});

describe('concurrent sweeps (FIN-11)', () => {
  it('six sweeps at once send one reminder per stage', async () => {
    const members = await Promise.all([newMember('A1'), newMember('A2'), newMember('A3')]);
    for (const mem of members) await insertMembership(mem.id, '2026-12-24');
    const results = await Promise.all(Array.from({ length: 6 }, () => sweep(D17)));
    expect(results.reduce((n, r) => n + r.sent, 0)).toBe(3);
    expect(await Notification.countDocuments()).toBe(3);
    expect(await RenewalReminder.countDocuments({ status: 'sent' })).toBe(3);
    expect(new Set(queue.pushes).size).toBe(queue.pushes.length);
    expect(queue.pushes).toHaveLength(3);
  });

  it('concurrent late sweeps do not double-skip either', async () => {
    const member = await newMember('Aarav');
    const m = await insertMembership(member.id, '2026-12-20');
    const results = await Promise.all(Array.from({ length: 5 }, () => sweep(D20)));
    expect(results.reduce((n, r) => n + r.sent, 0)).toBe(1);
    expect(results.reduce((n, r) => n + r.skipped, 0)).toBe(2);
    expect(await stagesOf(m._id)).toEqual(['d0:sent', 'd3:skipped', 'd7:skipped']);
  });
});

describe('the message channel (FIN-12)', () => {
  const live = (send: MessageChannel['send']): MessageChannel => ({
    name: 'whatsapp',
    enabled: () => true,
    send,
  });
  const run = async (channel: MessageChannel) => {
    const member = await newMember('Aarav');
    const m = await insertMembership(member.id, '2026-12-24');
    await sweep(D17, { channel });
    return (await RenewalReminder.findOne({ membershipId: m._id }))!;
  };

  it('records not_configured when no provider exists, and makes no outbound call', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const send = vi.spyOn(disabledMessageChannel, 'send');
    const row = await run(disabledMessageChannel);
    expect(row).toMatchObject({ status: 'sent', message: 'not_configured' });
    expect(send).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('records sent only when the channel confirms it', async () => {
    const send = vi.fn<MessageChannel['send']>(async () => ({ status: 'sent' }));
    const row = await run(live(send));
    expect(row.message).toBe('sent');
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0]).toMatchObject({ type: 'renewal_reminder' });
  });

  it('records failed when the channel fails or throws, and not_configured when it skips', async () => {
    expect((await run(live(async () => ({ status: 'failed', error: 'x' })))).message).toBe(
      'failed',
    );
    await clearFinance();
    expect(
      (
        await run(
          live(async () => {
            throw new Error('network');
          }),
        )
      ).message,
    ).toBe('failed');
    await clearFinance();
    expect((await run(live(async () => ({ status: 'skipped' })))).message).toBe('not_configured');
  });

  it('a failing channel does not stop the in-app reminder', async () => {
    const row = await run(live(async () => ({ status: 'failed' })));
    expect(row.status).toBe('sent');
    expect(await Notification.countDocuments()).toBe(1);
  });
});

describe('failures are isolated (FIN-11)', () => {
  it('one member failing does not stop the others, and the failed claim is never shown as sent', async () => {
    const bad = await newMember('Bad');
    const good = await newMember('Good');
    const mBad = await insertMembership(bad.id, '2026-12-24');
    await insertMembership(good.id, '2026-12-24');
    const errors: unknown[] = [];
    class Flaky extends Notifier {
      override async notify(
        ids: string[],
        type: NotificationEventType,
        payload: object,
      ): Promise<string[]> {
        if (ids[0] === bad.id) throw new Error('boom');
        return super.notify(ids, type, payload);
      }
    }
    const r = await sweep(D17, {
      notifier: new Flaky(queue),
      logger: { error: (e: unknown) => void errors.push(e) },
    });
    expect(r).toMatchObject({ sent: 1, failed: 1 });
    expect(await Notification.countDocuments({ userId: good.id })).toBe(1);
    expect(await stagesOf(mBad._id)).toEqual(['d7:claimed']);
    // At most once: the next sweep does not retry the claimed stage.
    expect(await sweep('2026-12-17T10:00:00Z')).toMatchObject({ sent: 0, failed: 0 });
    // Logged with ids only.
    expect(JSON.stringify(errors)).not.toMatch(/Bad|Good|phone/);
  });
});
