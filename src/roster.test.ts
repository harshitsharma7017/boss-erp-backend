import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import type { RosterWeek } from './contract';
import { currentWeekStart, weekDates } from './domain/roster-rules';
import { AuditLog } from './models/audit-log';
import { RosterEntry } from './models/roster-entry';
import { User } from './models/user';
import { assertNoPhone } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { createTrainer, seedRosterBasics, send } from './test/roster-helpers';

const WEEK = currentWeekStart();
const DATES = weekDates(WEEK);
const [MON, TUE, , , , , SUN] = DATES as [string, string, string, string, string, string, string];

let app: Express;
let owner: Awaited<ReturnType<typeof loginAs>>;
let tid: string; // the main trainer user ("trainer")

beforeAll(async () => {
  await connectTestDb();
  await AuditLog.createCollection();
  await createUser('owner');
  await createUser('admin');
  tid = (await createUser('trainer')).id;
  app = createApp({ env: testEnv() });
  owner = await loginAs(app, 'owner');
});
afterAll(closeTestDb);
beforeEach(seedRosterBasics);

const put = (body: object) => send(owner, 'put', '/api/roster/entries', body);
const setDay = (trainerId: string, date: string, shiftCode: string, extra: object = {}) =>
  put({ trainerId, date, shiftCode, ...extra });
const week = async (): Promise<RosterWeek> => (await owner.get(`/api/roster?week=${WEEK}`)).body;
const minutesOf = (w: RosterWeek, id: string) =>
  w.trainers.find((t) => t.trainerId === id)!.minutes;
const cell = (w: RosterWeek, date: string, block: string) =>
  w.cover.find((c) => c.date === date && c.block === block)!;
const flagTypes = (w: RosterWeek, id: string) =>
  w.flags.filter((f) => 'trainerId' in f && f.trainerId === id).map((f) => f.type);

describe('GET /api/roster', () => {
  it('defaults to the current week, lists active trainers sorted, 14 cover cells', async () => {
    await createTrainer('Zed');
    await createTrainer('Abe');
    const res = await owner.get('/api/roster');
    expect(res.status).toBe(200);
    expect(res.body.weekStart).toBe(WEEK);
    expect(res.body.dates).toEqual(DATES);
    expect(res.body.cover).toHaveLength(14);
    const names = res.body.trainers.map((t: { firstName: string }) => t.firstName);
    expect(names).toEqual([...names].sort());
    expect(names).toEqual(expect.arrayContaining(['Abe', 'Zed', 'trainer']));
    assertNoPhone(res.body);
  });

  it('includes a suspended trainer only when they have entries that week', async () => {
    const gone = await createTrainer('Gone');
    await User.updateOne({ _id: gone._id }, { status: 'suspended' });
    let names = (await week()).trainers.map((t) => t.firstName);
    expect(names).not.toContain('Gone');
    await setDay(gone.id, MON, 'OFF');
    const w = await week();
    names = w.trainers.map((t) => t.firstName);
    expect(names).toContain('Gone');
    expect(w.trainers.find((t) => t.firstName === 'Gone')!.active).toBe(false);
  });

  it('rejects a week that is not a Monday', async () => {
    const res = await owner.get(`/api/roster?week=${TUE}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_week');
    expect((await owner.get('/api/roster?week=nope')).body.error.code).toBe('invalid_week');
  });
});

describe('PUT /api/roster/entries', () => {
  it('R-02: Tuesday OFF to MORNING adds 360 min and one on the floor', async () => {
    await setDay(tid, TUE, 'OFF');
    const before = await week();
    const res = await setDay(tid, TUE, 'MORNING');
    expect(res.status).toBe(200);
    const after = res.body.week as RosterWeek;
    expect(minutesOf(after, tid) - minutesOf(before, tid)).toBe(360);
    expect(cell(after, TUE, 'MORNING').onFloor - cell(before, TUE, 'MORNING').onFloor).toBe(1);
    expect(res.body.entry).toMatchObject({ date: TUE, shiftCode: 'MORNING' });
  });

  it('R-03: shows a SHORT_COVER flag when under the requirement', async () => {
    for (const name of ['A1', 'A2']) await setDay((await createTrainer(name)).id, TUE, 'MORNING');
    const w = await week();
    expect(cell(w, TUE, 'MORNING')).toMatchObject({ required: 3, onFloor: 2, short: true });
    expect(w.flags).toContainEqual({
      type: 'SHORT_COVER',
      date: TUE,
      block: 'MORNING',
      required: 3,
      onFloor: 2,
    });
  });

  it('R-04: 2 of 2 on Sunday is fine; raising the Sunday rule to 3 makes it short', async () => {
    for (const name of ['A1', 'A2']) await setDay((await createTrainer(name)).id, SUN, 'MORNING');
    expect(cell(await week(), SUN, 'MORNING')).toMatchObject({ required: 2, short: false });
    const settings = (await owner.get('/api/settings')).body;
    const res = await send(owner, 'put', '/api/settings', {
      blocks: settings.settings.blocks,
      graceMinutes: 0,
      coverRules: settings.coverRules.map((r: { dayType: string }) =>
        r.dayType === 'SUNDAY' ? { ...r, requiredCount: 3 } : r,
      ),
    });
    expect(res.status).toBe(200);
    expect(cell(await week(), SUN, 'MORNING')).toMatchObject({ required: 3, short: true });
  });

  it('R-06: custom half-hour times move a trainer from 48 h (no flag) to 48.5 h (flag)', async () => {
    const days = DATES.slice(0, 6);
    for (const d of days)
      await setDay(tid, d, 'CUSTOM', { segments: [{ start: '06:00', end: '14:00' }] });
    let w = await week();
    expect(minutesOf(w, tid)).toBe(2880);
    expect(flagTypes(w, tid)).not.toContain('OVER_48');
    expect(w.trainers.find((t) => t.trainerId === tid)!.nearLimit).toBe(true);
    const res = await setDay(tid, DATES[5]!, 'CUSTOM', {
      segments: [{ start: '06:00', end: '14:30' }],
    });
    w = res.body.week;
    expect(minutesOf(w, tid)).toBe(2910);
    expect(w.flags).toContainEqual({ type: 'OVER_48', trainerId: tid, minutes: 2910 });
    expect(w.trainers.find((t) => t.trainerId === tid)!.nearLimit).toBe(false);
  });

  it('R-07: NO_WEEKLY_OFF appears without an Off day and clears when one is added; a gap is not Off', async () => {
    for (const d of DATES.slice(0, 6)) await setDay(tid, d, 'MORNING');
    let w = await week();
    expect(flagTypes(w, tid)).toEqual(expect.arrayContaining(['NO_WEEKLY_OFF', 'GAP']));
    w = (await setDay(tid, SUN, 'MORNING')).body.week;
    expect(flagTypes(w, tid)).toEqual(['NO_WEEKLY_OFF']);
    w = (await setDay(tid, SUN, 'OFF')).body.week;
    expect(flagTypes(w, tid)).toEqual([]);
  });

  it('a CUSTOM entry has no shift type and snapshots its own segments', async () => {
    const res = await setDay(tid, MON, 'CUSTOM', {
      segments: [{ start: '07:00', end: '09:30' }],
      note: 'cover for Neha',
    });
    expect(res.body.entry).toMatchObject({
      shiftCode: 'CUSTOM',
      note: 'cover for Neha',
      segments: [{ start: '07:00', end: '09:30' }],
    });
    expect((await RosterEntry.findOne({ date: MON }).lean())!.shiftTypeId).toBeNull();
  });

  it('validates the request and the trainer', async () => {
    expect((await setDay(tid, MON, 'CUSTOM')).status).toBe(400);
    expect((await setDay(tid, MON, 'MORNING', { segments: [] })).status).toBe(400);
    expect((await setDay(tid, MON, 'OFF', { note: 'x'.repeat(141) })).status).toBe(400);
    expect((await setDay(tid, 'not-a-date', 'OFF')).status).toBe(400);
    expect((await setDay('nope', MON, 'OFF')).body.error.code).toBe('trainer_not_found');
    const member = await createUser('member', { phone: null });
    const notTrainer = await setDay(member.id, MON, 'OFF');
    expect(notTrainer.status).toBe(404);
    expect(notTrainer.body.error.code).toBe('trainer_not_found');
    expect(await AuditLog.countDocuments({ action: 'roster.entry.update' })).toBe(0);
  });

  it('R-14: sequential writes end on the second, with two audit entries', async () => {
    await setDay(tid, MON, 'MORNING');
    await setDay(tid, MON, 'EVENING');
    const entries = await RosterEntry.find({ date: MON });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.shiftCode).toBe('EVENING');
    const logs = await AuditLog.find({ action: 'roster.entry.update' }).sort({ at: 1 }).lean();
    expect(logs).toHaveLength(2);
    expect(logs[0]!.before).toBeNull();
    expect(logs[1]!.before).toMatchObject({ shiftCode: 'MORNING' });
    expect(logs[1]!.after).toMatchObject({ shiftCode: 'EVENING' });
  });

  it('R-14: parallel writes both succeed, leave one document and two audit entries', async () => {
    const [a, b] = await Promise.all([setDay(tid, MON, 'MORNING'), setDay(tid, MON, 'EVENING')]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await RosterEntry.countDocuments({ date: MON })).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'roster.entry.update' })).toBe(2);
  });
});

describe('DELETE /api/roster/entries/:trainerId/:date', () => {
  it('resets the day to unassigned and audits it', async () => {
    await setDay(tid, MON, 'MORNING');
    const res = await send(owner, 'delete', `/api/roster/entries/${tid}/${MON}`);
    expect(res.status).toBe(200);
    expect(res.body.week.entries.some((e: { date: string }) => e.date === MON)).toBe(false);
    expect(res.body.week.flags).toContainEqual({ type: 'GAP', trainerId: tid, date: MON });
    const log = await AuditLog.findOne({ action: 'roster.entry.delete' }).lean();
    expect(log!.before).toMatchObject({ shiftCode: 'MORNING', date: MON });
    // Deleting again changes nothing and writes no audit entry.
    expect((await send(owner, 'delete', `/api/roster/entries/${tid}/${MON}`)).status).toBe(200);
    expect(await AuditLog.countDocuments({ action: 'roster.entry.delete' })).toBe(1);
  });
});

describe('GET /api/roster/me', () => {
  it('returns only the caller, 7 days and total minutes, with no flags', async () => {
    const other = await createTrainer('Other');
    await setDay(tid, MON, 'MORNING');
    await setDay(tid, TUE, 'SPLIT');
    await setDay(other.id, MON, 'EVENING');
    const trainer = await loginAs(app, 'trainer');
    const res = await trainer.get(`/api/roster/me?week=${WEEK}`);
    expect(res.status).toBe(200);
    expect(res.body.days).toHaveLength(7);
    expect(res.body.minutes).toBe(360 + 480);
    expect(res.body.days[0]).toMatchObject({ date: MON, shiftCode: 'MORNING' });
    expect(res.body.days[2]).toMatchObject({ shiftCode: null, segments: [] });
    expect(res.body).not.toHaveProperty('flags');
    assertNoPhone(res.body);
  });
});

describe('access control (R-10)', () => {
  const entry = () => ({ trainerId: tid, date: MON, shiftCode: 'OFF' });

  it('trainer: 403 on roster and owner writes, 200 on /roster/me', async () => {
    const trainer = await loginAs(app, 'trainer');
    expect((await trainer.get('/api/roster')).status).toBe(403);
    expect((await send(trainer, 'put', '/api/roster/entries', entry())).status).toBe(403);
    expect((await send(trainer, 'delete', `/api/roster/entries/${tid}/${MON}`)).status).toBe(403);
    expect((await trainer.get('/api/roster/me')).status).toBe(200);
  });

  it('admin: reads the roster, cannot write', async () => {
    const admin = await loginAs(app, 'admin');
    expect((await admin.get('/api/roster')).status).toBe(200);
    expect((await send(admin, 'put', '/api/roster/entries', entry())).status).toBe(403);
    expect((await send(admin, 'delete', `/api/roster/entries/${tid}/${MON}`)).status).toBe(403);
    expect((await admin.get('/api/roster/me')).status).toBe(403);
  });

  it('unauthenticated gets 401 and a missing CSRF token gets 403', async () => {
    expect((await request(app).get('/api/roster')).status).toBe(401);
    expect((await request(app).get('/api/roster/me')).status).toBe(401);
    const res = await owner.put('/api/roster/entries').send(entry());
    expect(res.status).toBe(403);
    expect(await RosterEntry.countDocuments()).toBe(0);
  });
});
