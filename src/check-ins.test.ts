import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { addDays } from './domain/roster-rules';
import { makeDeskQr, makeQrPayload } from './lib/qr';
import { CheckIn } from './models/check-in';
import { CheckInStats } from './models/check-in-stats';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import { seedCheckIns, syncCheckInIndexes } from './test/checkin-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
const env = testEnv();
// 2026-12-14 23:59 IST is 18:29 UTC.
let now = new Date('2026-12-14T18:29:00Z');
let app: Express;
let member: Agent;
let memberId: string;

const desk = (at = now) => makeDeskQr(env.SCAN_QR_SECRET, env.SCAN_LOCATION_ID, at).payload;
const checkIn = (qr = desk(), agent = member) => send(agent, 'post', '/api/check-ins', { qr });

beforeAll(async () => {
  await connectTestDb();
  await syncCheckInIndexes();
  await createUser('owner');
  await createUser('admin');
  await createUser('trainer');
  memberId = (await createUser('member')).id;
});
afterAll(closeTestDb);
beforeEach(async () => {
  now = new Date('2026-12-14T18:29:00Z');
  app = createApp({ env, clock: () => now }); // fresh rate limit per test
  member = await loginAs(app, 'member');
  await CheckIn.deleteMany({});
  await CheckInStats.deleteMany({});
});

describe('POST /api/check-ins (C-01)', () => {
  it('checks the member in once per IST day; a second scan is "already"', async () => {
    const first = await checkIn();
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      checkIn: { date: '2026-12-14', at: now.toISOString() },
      alreadyCheckedIn: false,
      streak: { state: 'active', current: 1, best: 1, checkedInToday: true, restDaysLeft: 2 },
    });
    assertNoPersonalData(first.body);
    now = new Date(now.getTime() + 20_000);
    const again = await checkIn();
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({
      alreadyCheckedIn: true,
      checkIn: { at: first.body.checkIn.at },
    });
    expect(await CheckIn.countDocuments()).toBe(1);
  });

  it('C-03: 23:59 and 00:01 IST are two days and extend the streak', async () => {
    await checkIn();
    now = new Date('2026-12-14T18:31:00Z');
    const next = await checkIn();
    expect(next.status).toBe(201);
    expect(next.body.checkIn.date).toBe('2026-12-15');
    expect(next.body.streak.current).toBe(2);
  });

  it('joins an earlier run within two rest days', async () => {
    await seedCheckIns(memberId, ['2026-12-10', '2026-12-11']);
    expect((await checkIn()).body.streak).toMatchObject({ current: 3, best: 3 });
  });
});

describe('desk code errors (C-02)', () => {
  it('rejects expired, forged and trainer codes with their own codes', async () => {
    const old = desk(new Date(now.getTime() - 60_000));
    expect((await checkIn(old)).body.error.code).toBe('qr_expired');
    const forged = desk().slice(0, -1) + (desk().endsWith('A') ? 'B' : 'A');
    expect((await checkIn(forged)).body.error.code).toBe('invalid_qr');
    const trainerQr = makeQrPayload(env.SCAN_QR_SECRET, env.SCAN_LOCATION_ID);
    const trainer = await checkIn(trainerQr);
    expect([trainer.status, trainer.body.error.code]).toEqual([400, 'use_desk_qr']);
    expect(await CheckIn.countDocuments()).toBe(0);
  });

  it('the trainer scan does not take a desk code', async () => {
    const trainer = await loginAs(app, 'trainer');
    const res = await send(trainer, 'post', '/api/attendance/scan', { qr: desk() });
    expect([res.status, res.body.error.code]).toEqual([400, 'invalid_qr']);
  });

  it('C-07: the 11th scan in a minute gets 429', async () => {
    for (let i = 0; i < 10; i++) expect((await checkIn('nope')).status).toBe(400);
    const res = await checkIn();
    expect([res.status, res.body.error.code]).toEqual([429, 'rate_limited']);
  });
});

describe('GET /api/check-ins/me', () => {
  it('returns own dates in the window and the streak', async () => {
    await seedCheckIns(memberId, ['2026-10-01', '2026-12-12', '2026-12-13']);
    await CheckIn.create({ memberId, date: '2026-12-11', at: now, voidedAt: now });
    const res = await member.get('/api/check-ins/me?days=35');
    expect(res.body).toEqual({
      today: '2026-12-14',
      dates: ['2026-12-12', '2026-12-13'],
      streak: expect.objectContaining({ state: 'active', current: 2, restDaysLeft: 2 }),
    });
    expect((await member.get('/api/check-ins/me?days=3')).status).toBe(400);
  });

  it('serves the 12-week profile heatmap: days=84 reaches 84 days back, no further', async () => {
    await seedCheckIns(memberId, ['2026-09-22', '2026-09-21', '2026-12-14']);
    const res = await member.get('/api/check-ins/me?days=84');
    expect(res.status).toBe(200);
    expect(res.body.dates).toEqual(['2026-09-22', '2026-12-14']);
    expect((await member.get('/api/check-ins/me?days=91')).status).toBe(400);
  });

  it('decays on read: at risk, then ended', async () => {
    await seedCheckIns(memberId, [addDays('2026-12-14', -3)]);
    expect((await member.get('/api/check-ins/me')).body.streak.state).toBe('at_risk');
    now = new Date('2026-12-15T10:00:00Z');
    expect((await member.get('/api/check-ins/me')).body.streak).toMatchObject({
      state: 'ended',
      current: 0,
      best: 1,
    });
  });
});

describe('GET /api/check-ins/display-qr', () => {
  it('gives owner and admin a fresh code that members can use, never cached', async () => {
    const admin = await loginAs(app, 'admin');
    const res = await admin.get('/api/check-ins/display-qr');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.svg).toContain('<svg');
    expect(res.body.refreshAfterSeconds).toBe(20);
    expect(Date.parse(res.body.expiresAt)).toBeGreaterThan(now.getTime());
    expect((await checkIn(res.body.payload)).status).toBe(201);
    expect((await member.get('/api/check-ins/display-qr')).status).toBe(403);
  });
});
