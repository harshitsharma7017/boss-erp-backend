import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { deskQrSchema } from './contract';
import { istInstant } from './domain/attendance';
import { makeDeskQr, makeQrPayload, makeStaffQr, verifyStaffQr } from './lib/qr';
import { Attendance } from './models/attendance';
import { ClubSettingsModel } from './models/club-settings';
import { createUser, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { seedRosterBasics, send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
const env = testEnv();
const s = env.SCAN_QR_SECRET;
const loc = env.SCAN_LOCATION_ID;
// 10:00 IST on 2026-12-18. The roster entry below is for that date, so nothing depends on the real day.
const DATE = '2026-12-18';
let now = istInstant(DATE, '10:00');
let app: ReturnType<typeof createApp>;
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let member: Agent;
let trainerId: string;

beforeAll(async () => {
  await connectTestDb();
  await ClubSettingsModel.syncIndexes();
  await createUser('owner');
  await createUser('admin');
  await createUser('member');
  trainerId = (await createUser('trainer')).id;
});
afterAll(closeTestDb);
beforeEach(async () => {
  now = istInstant(DATE, '10:00');
  app = createApp({ env, clock: () => now }); // fresh scan rate limit per test
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
  member = await loginAs(app, 'member');
  await seedRosterBasics();
  await Attendance.deleteMany({});
  await ClubSettingsModel.deleteMany({});
  await send(owner, 'put', '/api/roster/entries', {
    trainerId,
    date: DATE,
    shiftCode: 'CUSTOM',
    segments: [{ start: '10:00', end: '14:00' }],
  });
});

const mode = (m: 'static' | 'both' | 'rotating') =>
  ClubSettingsModel.updateOne({ key: 'default' }, { $set: { staffQrMode: m } }, { upsert: true });
const scan = (qr: string) => send(trainer, 'post', '/api/attendance/scan', { qr });
const wall = () => makeQrPayload(s, loc);
const rotating = (at = now) => makeStaffQr(s, loc, at).payload;

describe('GET /attendance/display-qr (RB-40)', () => {
  it('gives owner and admin a BOSS3 payload and SVG, never cached', async () => {
    for (const agent of [owner, admin]) {
      const res = await agent.get('/api/attendance/display-qr');
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = deskQrSchema.parse(res.body);
      expect(body.payload).toBe(rotating());
      expect(body.payload.startsWith('BOSS3.')).toBe(true);
      expect(body.svg).toContain('<svg');
      expect(body.refreshAfterSeconds).toBe(20);
      expect(body.expiresAt).toBe(
        new Date(Math.floor(now.getTime() / 30_000) * 30_000 + 60_000).toISOString(),
      );
      expect(verifyStaffQr(s, loc, body.payload, now)).toEqual({ ok: true });
    }
  });

  it('trainer and member get 403, anonymous gets 401; the static /qr stays owner only', async () => {
    expect((await trainer.get('/api/attendance/display-qr')).status).toBe(403);
    expect((await member.get('/api/attendance/display-qr')).status).toBe(403);
    expect((await request(app).get('/api/attendance/display-qr')).status).toBe(401);
    expect((await owner.get('/api/attendance/qr')).status).toBe(200);
    expect((await admin.get('/api/attendance/qr')).status).toBe(403);
  });

  it('the code rotates every 30 s', async () => {
    const a = (await owner.get('/api/attendance/display-qr')).body.payload;
    now = new Date(now.getTime() + 31_000);
    expect((await owner.get('/api/attendance/display-qr')).body.payload).not.toBe(a);
  });

  it('a scanned BOSS3 is accepted for 30 to 60 s and expired after; a forged one is invalid_qr', async () => {
    const code = rotating();
    expect((await scan(code)).status).toBe(200);
    await Attendance.deleteMany({});
    now = new Date(now.getTime() + 59_000);
    expect((await scan(code)).status).toBe(200);
    await Attendance.deleteMany({});
    now = new Date(now.getTime() + 2_000); // 61 s after the code was made
    const late = await scan(code);
    expect([late.status, late.body.error.code]).toEqual([400, 'qr_expired']);
    const forged = rotating().slice(0, -2) + 'xx';
    const bad = await scan(forged);
    expect([bad.status, bad.body.error.code]).toEqual([400, 'invalid_qr']);
    expect(await Attendance.countDocuments({})).toBe(0);
  });
});

describe('staff QR modes (RB-41)', () => {
  it('both (the default, no saved settings): BOSS1 and BOSS3 both record attendance', async () => {
    const first = await scan(wall());
    expect(first.status).toBe(200);
    expect(first.body.alreadyRecorded).toBe(false);
    const second = await scan(rotating());
    expect(second.status).toBe(200);
    expect(second.body.alreadyRecorded).toBe(true);
    await Attendance.deleteMany({});
    expect((await scan(rotating())).body.alreadyRecorded).toBe(false);
    expect(await Attendance.countDocuments({})).toBe(1);
  });

  it('rotating: BOSS3 works and BOSS1 gives static_qr_retired', async () => {
    await mode('rotating');
    const old = await scan(wall());
    expect([old.status, old.body.error.code]).toEqual([400, 'static_qr_retired']);
    expect(await Attendance.countDocuments({})).toBe(0);
    expect((await scan(rotating())).status).toBe(200);
  });

  it('static: BOSS1 works and BOSS3 gives invalid_qr, even an expired one', async () => {
    await mode('static');
    const r = await scan(rotating());
    expect([r.status, r.body.error.code]).toEqual([400, 'invalid_qr']);
    const old = await scan(rotating(new Date(now.getTime() - 600_000)));
    expect(old.body.error.code).toBe('invalid_qr');
    expect(await Attendance.countDocuments({})).toBe(0);
    expect((await scan(wall())).status).toBe(200);
  });

  it('switching the mode takes effect on the next scan, through the owner endpoint', async () => {
    expect((await scan(wall())).status).toBe(200);
    await Attendance.deleteMany({});
    expect(
      (await send(owner, 'patch', '/api/admin/club-settings', { staffQrMode: 'rotating' })).status,
    ).toBe(200);
    expect((await scan(wall())).body.error.code).toBe('static_qr_retired');
  });

  it('the desk code and a random string are invalid_qr in every mode', async () => {
    for (const m of ['static', 'both', 'rotating'] as const) {
      await mode(m);
      for (const qr of [makeDeskQr(s, loc, now).payload, 'BOSS3.x.y.z', 'hello']) {
        expect((await scan(qr)).body.error.code).toBe('invalid_qr');
      }
    }
  });
});
