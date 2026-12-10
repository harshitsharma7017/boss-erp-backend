import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { istInstant } from './domain/attendance';
import { todayIst } from './domain/roster-rules';
import { makeQrPayload } from './lib/qr';
import { Attendance } from './models/attendance';
import { assertNoPhone } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { createTrainer, seedRosterBasics, send, trainerEmail } from './test/roster-helpers';
import { Settings } from './models/settings';

type Agent = ReturnType<typeof request.agent>;
const env = testEnv();
const QR = makeQrPayload(env.SCAN_QR_SECRET, env.SCAN_LOCATION_ID);
const TODAY = todayIst();
let now = istInstant(TODAY, '10:00');
let app: Express;
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let member: Agent;
let trainerId: string;

beforeAll(async () => {
  await connectTestDb();
  await createUser('owner');
  await createUser('admin');
  await createUser('member');
  trainerId = (await createUser('trainer')).id;
});
afterAll(closeTestDb);
beforeEach(async () => {
  // A fresh app per test: the scan rate limit lives in the app.
  app = createApp({ env, clock: () => now });
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  member = await loginAs(app, 'member');
  await seedRosterBasics();
  await Attendance.deleteMany({});
});

const at = (time: string, extraMin = 0) =>
  (now = new Date(istInstant(TODAY, time).getTime() + extraMin * 60_000));
const setDay = (shiftCode: string, segments?: { start: string; end: string }[], id = trainerId) =>
  send(owner, 'put', '/api/roster/entries', { trainerId: id, date: TODAY, shiftCode, segments });
const scan = (qr = QR, agent = trainer) => send(agent, 'post', '/api/attendance/scan', { qr });

describe('POST /api/attendance/scan', () => {
  it('R-11: 10 minutes after start is late by 10', async () => {
    await setDay('CUSTOM', [{ start: '10:00', end: '14:00' }]);
    at('10:00', 10);
    const res = await scan();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      shiftCode: 'CUSTOM',
      alreadyRecorded: false,
      attendance: { segment: 0, status: 'late', lateMinutes: 10, start: '10:00', end: '14:00' },
    });
    assertNoPhone(res.body);
  });

  it('R-12: 5 minutes early and exactly at start are on time', async () => {
    await setDay('CUSTOM', [{ start: '10:00', end: '14:00' }]);
    at('10:00', -5);
    expect((await scan()).body.attendance).toMatchObject({ status: 'on_time', lateMinutes: 0 });
    await Attendance.deleteMany({});
    at('10:00');
    expect((await scan()).body.attendance.status).toBe('on_time');
  });

  it('uses the grace minutes from settings', async () => {
    await Settings.updateOne({ key: 'default' }, { graceMinutes: 10 });
    await setDay('CUSTOM', [{ start: '10:00', end: '14:00' }]);
    at('10:00', 10);
    expect((await scan()).body.attendance.status).toBe('on_time');
  });

  it('a second scan of the same segment is idempotent', async () => {
    await setDay('CUSTOM', [{ start: '10:00', end: '14:00' }]);
    at('10:00', 3);
    const first = await scan();
    at('10:00', 30);
    const second = await scan();
    expect(second.status).toBe(200);
    expect(second.body.alreadyRecorded).toBe(true);
    expect(second.body.attendance).toEqual(first.body.attendance);
    expect(await Attendance.countDocuments()).toBe(1);
  });

  it('split shifts record each segment separately', async () => {
    await setDay('SPLIT');
    at('06:00');
    expect((await scan()).body.attendance).toMatchObject({ segment: 0, status: 'on_time' });
    at('17:20');
    expect((await scan()).body.attendance).toMatchObject({
      segment: 1,
      status: 'late',
      lateMinutes: 20,
    });
    expect(await Attendance.countDocuments()).toBe(2);
  });

  it('rejects an invalid QR, no shift, an Off day and the wrong time', async () => {
    await setDay('MORNING');
    at('06:00');
    const bad = await scan('BOSS1.main.AAAAAAAAAAAAAAAAAAAAAA');
    expect([bad.status, bad.body.error.code]).toEqual([400, 'invalid_qr']);
    expect((await scan('BOSS1.other.' + QR.split('.')[2])).body.error.code).toBe('invalid_qr');
    expect((await scan('garbage')).body.error.code).toBe('invalid_qr');

    at('04:30');
    const early = await scan();
    expect([early.status, early.body.error.code]).toEqual([409, 'outside_scan_window']);
    at('12:00');
    expect((await scan()).body.error.code).toBe('outside_scan_window');

    await setDay('OFF');
    at('06:00');
    expect((await scan()).body.error.code).toBe('no_shift_today');
    const other = await createTrainer('Idle');
    const idle = await loginAs(app, 'trainer', trainerEmail('Idle'));
    expect((await scan(QR, idle)).body.error.code).toBe('no_shift_today');
    expect(other.id).toBeTruthy();
    expect(await Attendance.countDocuments()).toBe(0);
  });

  it('limits scans to 10 a minute per user', async () => {
    await setDay('MORNING');
    at('06:00');
    for (let i = 0; i < 10; i++) expect((await scan()).status).toBe(200);
    expect((await scan()).status).toBe(429);
  });
});

describe('GET /api/attendance/me, /attendance and /attendance/qr', () => {
  it('shows my segments: not_yet, then scanned, then missed once the segment has ended', async () => {
    await setDay('SPLIT');
    at('05:00');
    let me = (await trainer.get('/api/attendance/me')).body;
    expect(me.segments.map((s: { status: string }) => s.status)).toEqual(['not_yet', 'not_yet']);
    at('06:05');
    await scan();
    at('11:00');
    me = (await trainer.get('/api/attendance/me')).body;
    expect(me).toMatchObject({ date: TODAY, shiftCode: 'SPLIT' });
    expect(me.segments.map((s: { status: string }) => s.status)).toEqual(['late', 'not_yet']);
    at('22:00');
    me = (await trainer.get('/api/attendance/me')).body;
    expect(me.segments[1].status).toBe('missed');
  });

  it('the board is for owner and admin and lists every trainer', async () => {
    await setDay('MORNING');
    await createTrainer('Sana');
    at('06:00');
    await scan();
    for (const agent of [owner, admin]) {
      const res = await agent.get('/api/attendance');
      expect(res.status).toBe(200);
      expect(res.body.date).toBe(TODAY);
      const row = res.body.rows.find((r: { firstName: string }) => r.firstName === 'trainer');
      expect(row.segments[0]).toMatchObject({ status: 'on_time', start: '06:00' });
      const sana = res.body.rows.find((r: { firstName: string }) => r.firstName === 'Sana');
      expect(sana).toMatchObject({ shiftCode: null, segments: [] });
      assertNoPhone(res.body);
    }
    expect((await owner.get('/api/attendance?date=nope')).status).toBe(400);
    expect((await trainer.get('/api/attendance')).status).toBe(403);
    expect((await member.get('/api/attendance')).status).toBe(403);
  });

  it('only the owner gets the QR, and it verifies', async () => {
    const res = await owner.get('/api/attendance/qr');
    expect(res.status).toBe(200);
    expect(res.body.payload).toBe(QR);
    expect(res.body.svg).toContain('<svg');
    expect((await admin.get('/api/attendance/qr')).status).toBe(403);
    expect((await trainer.get('/api/attendance/qr')).status).toBe(403);
  });
});
