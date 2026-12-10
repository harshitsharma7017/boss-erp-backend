import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import type { RequestImpact } from './contract';
import { addDays, todayIst, weekStartOf } from './domain/roster-rules';
import { AuditLog } from './models/audit-log';
import { Notification } from './models/notification';
import { Request } from './models/request';
import { RosterEntry } from './models/roster-entry';
import { User } from './models/user';
import { assertNoPhone } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { RecordingJobQueue } from './test/recording-queue';
import { createTrainer, seedRosterBasics, send, trainerEmail } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
const queue = new RecordingJobQueue();
let now = new Date();
let app: Express;
let owner: Agent;
let admin: Agent;
let trainer: Agent; // "trainer"
let sana: Agent;
let trainerId: string;
let sanaId: string;

const TODAY = todayIst();
const DAY = addDays(TODAY, 3);

beforeAll(async () => {
  await connectTestDb();
  await AuditLog.createCollection();
  await createUser('owner');
  await createUser('admin');
  await createUser('member');
  trainerId = (await createUser('trainer')).id;
  sanaId = (await createTrainer('Sana')).id;
  app = createApp({ env: testEnv(), queue, clock: () => now });
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  sana = await loginAs(app, 'trainer', trainerEmail('Sana'));
});
afterAll(closeTestDb);
beforeEach(async () => {
  now = new Date();
  await seedRosterBasics();
  await Promise.all([Request.deleteMany({}), Notification.deleteMany({})]);
  queue.pushes.length = 0;
});

const setDay = (id: string, date: string, shiftCode: string) =>
  send(owner, 'put', '/api/roster/entries', { trainerId: id, date, shiftCode });
const create = (body: object, agent = trainer) => send(agent, 'post', '/api/requests', body);
const swap = (extra: object = {}) =>
  create({ type: 'swap', date: DAY, swapWithId: sanaId, reason: 'family event', ...extra });
const entryOf = async (id: string, date = DAY) => RosterEntry.findOne({ trainerId: id, date });
const clearNotifications = async () => {
  await Notification.deleteMany({});
  queue.pushes.length = 0;
};

describe('creating requests', () => {
  it('creates a pending swap and lists it for the trainer, partners exclude the caller', async () => {
    const res = await swap();
    expect(res.status).toBe(201);
    expect(res.body.request).toMatchObject({
      status: 'pending',
      type: 'swap',
      trainerName: 'trainer',
      swapWithName: 'Sana',
    });
    const mine = await trainer.get('/api/requests/mine');
    expect(mine.body.requests).toHaveLength(1);
    expect((await trainer.get('/api/requests/mine?status=approved')).body.requests).toHaveLength(0);
    const partners = await trainer.get('/api/requests/partners');
    expect(partners.body.trainers).toEqual([{ id: sanaId, firstName: 'Sana' }]);
    assertNoPhone([res.body, mine.body, partners.body]);
  });

  it('validates date range, partner and duplicates', async () => {
    const past = await swap({ date: addDays(TODAY, -1) });
    expect([past.status, past.body.error.code]).toEqual([400, 'date_in_past']);
    const far = await swap({ date: addDays(TODAY, 91) });
    expect(far.body.error.code).toBe('date_too_far');
    expect((await swap({ date: addDays(TODAY, 90) })).status).toBe(201);
    expect((await swap({ swapWithId: trainerId })).body.error.code).toBe('swap_with_self');
    expect((await swap({ swapWithId: 'nope' })).body.error.code).toBe('invalid_partner');
    const gone = await createTrainer('Gone');
    await User.updateOne({ _id: gone._id }, { status: 'suspended' });
    expect((await swap({ swapWithId: gone.id })).body.error.code).toBe('invalid_partner');
    expect((await swap({ reason: '' })).body.error.code).toBe('validation_error');

    expect((await swap()).status).toBe(201);
    const dup = await create({ type: 'day_off', date: DAY, reason: 'again' });
    expect([dup.status, dup.body.error.code]).toEqual([409, 'duplicate_pending_request']);
  });

  it('today is allowed as a request date', async () => {
    expect((await create({ type: 'day_off', date: TODAY, reason: 'sick' })).status).toBe(201);
  });

  it('cancel works for the owner of the request only, once, and is audited', async () => {
    const { id } = (await swap()).body.request;
    expect((await send(sana, 'post', `/api/requests/${id}/cancel`)).status).toBe(404);
    const res = await send(trainer, 'post', `/api/requests/${id}/cancel`);
    expect(res.body.request.status).toBe('cancelled');
    const again = await send(trainer, 'post', `/api/requests/${id}/cancel`);
    expect([again.status, again.body.error.code]).toEqual([409, 'request_not_pending']);
    expect(await AuditLog.countDocuments({ action: 'request.cancel', entityId: id })).toBe(1);
    // A cancelled request frees the day for a new one.
    expect((await swap()).status).toBe(201);
  });
});

describe('owner decisions', () => {
  it('lists pending requests for the owner', async () => {
    await swap();
    const res = await owner.get('/api/requests?status=pending');
    expect(res.body.requests).toHaveLength(1);
    assertNoPhone(res.body);
  });

  it('R-08: approving a swap exchanges the days, updates hours and cover, audits and notifies', async () => {
    await setDay(trainerId, DAY, 'MORNING');
    await setDay(sanaId, DAY, 'SPLIT');
    await clearNotifications();
    const { id } = (await swap()).body.request;

    const preview = (await owner.get(`/api/requests/${id}/preview`)).body as RequestImpact;
    expect(preview.hours).toEqual([
      { trainerId, firstName: 'trainer', before: 360, after: 480 },
      { trainerId: sanaId, firstName: 'Sana', before: 480, after: 360 },
    ]);

    const res = await send(owner, 'post', `/api/requests/${id}/approve`, { note: 'ok' });
    expect(res.status).toBe(200);
    expect(res.body.request).toMatchObject({ status: 'approved', decisionNote: 'ok' });
    expect(res.body.impact).toEqual(preview); // the preview equals the approval impact
    expect((await entryOf(trainerId))!.shiftCode).toBe('SPLIT');
    expect((await entryOf(sanaId))!.shiftCode).toBe('MORNING');
    const w = res.body.week;
    expect(w.weekStart).toBe(weekStartOf(DAY));
    expect(w.trainers.find((t: { trainerId: string }) => t.trainerId === trainerId).minutes).toBe(
      480,
    );
    expect(w.entries.filter((e: { date: string }) => e.date === DAY)).toHaveLength(2);

    const audits = await AuditLog.find({ action: 'request.approve' });
    expect(audits).toHaveLength(1);
    expect((audits[0]!.after as { changes: unknown[] }).changes).toHaveLength(2);
    expect(await AuditLog.countDocuments({ action: 'roster.entry.update' })).toBeGreaterThanOrEqual(
      4,
    );

    const [mine] = await Notification.find({ userId: trainerId });
    expect(mine).toMatchObject({ type: 'request_approved', payload: { note: 'ok', date: DAY } });
    const [theirs] = await Notification.find({ userId: sanaId });
    expect(theirs).toMatchObject({
      type: 'shift_changed',
      payload: { cause: 'request', date: DAY, shiftCode: 'MORNING' },
    });
    expect(queue.pushes).toHaveLength(2);
  });

  it('a second approval is rejected with 409 and changes nothing', async () => {
    await setDay(trainerId, DAY, 'MORNING');
    await setDay(sanaId, DAY, 'EVENING');
    const { id } = (await swap()).body.request;
    expect((await send(owner, 'post', `/api/requests/${id}/approve`, {})).status).toBe(200);
    const again = await send(owner, 'post', `/api/requests/${id}/approve`, {});
    expect([again.status, again.body.error.code]).toEqual([409, 'request_not_pending']);
    expect((await entryOf(trainerId))!.shiftCode).toBe('EVENING');
    const [a, b] = await Promise.all([
      send(owner, 'post', `/api/requests/${id}/approve`, {}),
      send(owner, 'post', `/api/requests/${id}/approve`, {}),
    ]);
    expect([a.status, b.status]).toEqual([409, 409]);
  });

  it('parallel approvals apply exactly once', async () => {
    await setDay(trainerId, DAY, 'MORNING');
    await setDay(sanaId, DAY, 'EVENING');
    const { id } = (await swap()).body.request;
    const results = await Promise.all([
      send(owner, 'post', `/api/requests/${id}/approve`, {}),
      send(owner, 'post', `/api/requests/${id}/approve`, {}),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await entryOf(trainerId))!.shiftCode).toBe('EVENING');
    expect(await AuditLog.countDocuments({ action: 'request.approve' })).toBe(1);
  });

  it('a swap with no named partner needs the owner to pick one', async () => {
    await setDay(trainerId, DAY, 'MORNING');
    await setDay(sanaId, DAY, 'EVENING');
    const { id } = (await swap({ swapWithId: null })).body.request;
    const preview = await owner.get(`/api/requests/${id}/preview`);
    expect(preview.body.error.code).toBe('swap_partner_required');
    const none = await send(owner, 'post', `/api/requests/${id}/approve`, {});
    expect([none.status, none.body.error.code]).toEqual([400, 'swap_partner_required']);
    expect((await Request.findById(id))!.status).toBe('pending'); // the claim rolled back
    const bad = await send(owner, 'post', `/api/requests/${id}/approve`, { swapWithId: trainerId });
    expect(bad.body.error.code).toBe('swap_with_self');
    expect((await owner.get(`/api/requests/${id}/preview?swapWithId=${sanaId}`)).status).toBe(200);
    const ok = await send(owner, 'post', `/api/requests/${id}/approve`, { swapWithId: sanaId });
    expect(ok.status).toBe(200);
    expect(ok.body.request.swapWithName).toBe('Sana');
    expect((await entryOf(trainerId))!.shiftCode).toBe('EVENING');
  });

  it('a gap swaps as a gap', async () => {
    await setDay(trainerId, DAY, 'MORNING');
    const { id } = (await swap()).body.request;
    await send(owner, 'post', `/api/requests/${id}/approve`, {});
    expect(await entryOf(trainerId)).toBeNull();
    expect((await entryOf(sanaId))!.shiftCode).toBe('MORNING');
  });

  it('R-09: a day off makes the day Off; decline leaves the roster alone and tells the trainer', async () => {
    await setDay(trainerId, DAY, 'MORNING');
    const a = (await create({ type: 'day_off', date: DAY, reason: 'dentist' })).body.request;
    await clearNotifications();
    const declined = await send(owner, 'post', `/api/requests/${a.id}/decline`, {
      note: 'Short staffed',
    });
    expect(declined.body.request).toMatchObject({
      status: 'declined',
      decisionNote: 'Short staffed',
    });
    expect((await entryOf(trainerId))!.shiftCode).toBe('MORNING');
    const [n] = await Notification.find({ userId: trainerId });
    expect(n).toMatchObject({ type: 'request_declined', payload: { note: 'Short staffed' } });
    expect(await AuditLog.countDocuments({ action: 'request.decline' })).toBe(1);
    expect(queue.pushes).toHaveLength(1);
    const again = await send(owner, 'post', `/api/requests/${a.id}/decline`, {});
    expect(again.body.error.code).toBe('request_not_pending');

    const b = (await create({ type: 'day_off', date: DAY, reason: 'dentist again' })).body.request;
    const ok = await send(owner, 'post', `/api/requests/${b.id}/approve`, {});
    expect(ok.status).toBe(200);
    expect((await entryOf(trainerId))!.shiftCode).toBe('OFF');
    expect((await Request.findById(b.id))!.appliedChanges).toHaveLength(1);
  });

  it('refuses to approve a day that has passed, but allows declining it', async () => {
    const { id } = (await swap()).body.request;
    now = new Date(Date.now() + 5 * 86_400_000);
    const res = await send(owner, 'post', `/api/requests/${id}/approve`, {});
    expect([res.status, res.body.error.code]).toEqual([409, 'request_date_passed']);
    expect((await send(owner, 'post', `/api/requests/${id}/decline`, {})).status).toBe(200);
  });

  it('returns 404 for a missing request', async () => {
    const missing = '64b000000000000000000000';
    expect(
      (await send(owner, 'post', `/api/requests/${missing}/approve`, {})).body.error.code,
    ).toBe('request_not_found');
    expect((await owner.get('/api/requests/nope/preview')).status).toBe(404);
  });

  it('admin cannot decide or list requests', async () => {
    const { id } = (await swap()).body.request;
    expect((await admin.get('/api/requests')).status).toBe(403);
    expect((await send(admin, 'post', `/api/requests/${id}/approve`, {})).status).toBe(403);
  });
});
